/// Yield token and splitter for one SY and one maturity. Holds the SY, mints PT and YT,
/// and tracks interest owed to YT holders. Follows Pendle V2's YieldToken accounting:
/// - index = max(SY exchange rate, stored index), so it never goes down
/// - mint: PT = YT = SY amount x index
/// - redeem: SY = PY amount / index (PT is worth 1 STRK of SY)
/// - YT interest per index move: balance x (current - prev) / (prev x current), paid in SY
/// - after expiry, YT interest stops at the first index seen after expiry, and later
///   yield on unredeemed PT goes to the treasury
#[starknet::contract]
pub mod YT {
    use contracts::interfaces::{
        IERC20Dispatcher, IERC20DispatcherTrait, IPTDispatcher, IPTDispatcherTrait, ISYDispatcher,
        ISYDispatcherTrait, IYT,
    };
    use contracts::math::{asset_to_sy, interest_from_index, mul_down, sy_to_asset};
    use core::num::traits::Zero;
    use openzeppelin_access::ownable::OwnableComponent;
    use openzeppelin_token::erc20::{DefaultConfig, ERC20Component};
    use starknet::storage::{
        Map, StorageMapReadAccess, StorageMapWriteAccess, StoragePointerReadAccess,
        StoragePointerWriteAccess,
    };
    use starknet::syscalls::deploy_syscall;
    use starknet::{
        ClassHash, ContractAddress, SyscallResultTrait, get_block_timestamp, get_caller_address,
        get_contract_address,
    };

    /// Highest fee on YT interest the owner can set: 20%.
    const MAX_INTEREST_FEE_RATE: u256 = 200000000000000000;

    component!(path: ERC20Component, storage: erc20, event: ERC20Event);
    component!(path: OwnableComponent, storage: ownable, event: OwnableEvent);

    #[abi(embed_v0)]
    impl ERC20MixinImpl = ERC20Component::ERC20MixinImpl<ContractState>;
    impl ERC20InternalImpl = ERC20Component::InternalImpl<ContractState>;
    #[abi(embed_v0)]
    impl OwnableTwoStepMixinImpl = OwnableComponent::OwnableTwoStepMixinImpl<ContractState>;
    impl OwnableInternalImpl = OwnableComponent::InternalImpl<ContractState>;

    #[derive(Copy, Drop, Serde, starknet::Store)]
    struct UserInterest {
        index: u256,
        accrued: u256,
    }

    #[storage]
    struct Storage {
        #[substorage(v0)]
        erc20: ERC20Component::Storage,
        #[substorage(v0)]
        ownable: OwnableComponent::Storage,
        sy: ContractAddress,
        pt: ContractAddress,
        expiry: u64,
        py_index_stored: u256,
        first_py_index: u256,
        treasury_interest: u256,
        user_interest: Map<ContractAddress, UserInterest>,
        treasury: ContractAddress,
        interest_fee_rate: u256,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        #[flat]
        ERC20Event: ERC20Component::Event,
        #[flat]
        OwnableEvent: OwnableComponent::Event,
        Mint: Mint,
        Redeem: Redeem,
        InterestRedeemed: InterestRedeemed,
        TreasuryInterestRedeemed: TreasuryInterestRedeemed,
        NewInterestIndex: NewInterestIndex,
        TreasurySet: TreasurySet,
        InterestFeeRateSet: InterestFeeRateSet,
    }

    #[derive(Drop, starknet::Event)]
    pub struct Mint {
        #[key]
        pub caller: ContractAddress,
        pub receiver_pt: ContractAddress,
        pub receiver_yt: ContractAddress,
        pub amount_sy: u256,
        pub amount_py: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct Redeem {
        #[key]
        pub caller: ContractAddress,
        pub receiver: ContractAddress,
        pub amount_py: u256,
        pub amount_sy: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct InterestRedeemed {
        #[key]
        pub user: ContractAddress,
        pub amount_sy: u256,
        pub fee_sy: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct TreasuryInterestRedeemed {
        pub treasury: ContractAddress,
        pub amount_sy: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct NewInterestIndex {
        pub index: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct TreasurySet {
        pub treasury: ContractAddress,
    }

    #[derive(Drop, starknet::Event)]
    pub struct InterestFeeRateSet {
        pub rate: u256,
    }

    /// Settles interest for both sides before any YT balance change (transfer, mint, burn).
    impl ERC20HooksImpl of ERC20Component::ERC20HooksTrait<ContractState> {
        fn before_update(
            ref self: ERC20Component::ComponentState<ContractState>,
            from: ContractAddress,
            recipient: ContractAddress,
            amount: u256,
        ) {
            let mut contract = self.get_contract_mut();
            contract._update_interest_for_two(from, recipient);
        }

        fn after_update(
            ref self: ERC20Component::ComponentState<ContractState>,
            from: ContractAddress,
            recipient: ContractAddress,
            amount: u256,
        ) {}
    }

    #[constructor]
    fn constructor(
        ref self: ContractState,
        name: ByteArray,
        symbol: ByteArray,
        pt_name: ByteArray,
        pt_symbol: ByteArray,
        pt_class_hash: ClassHash,
        sy: ContractAddress,
        expiry: u64,
        treasury: ContractAddress,
        interest_fee_rate: u256,
        owner: ContractAddress,
    ) {
        assert(!sy.is_zero(), 'YT: zero SY');
        assert(expiry > get_block_timestamp(), 'YT: expiry in past');
        assert(!treasury.is_zero(), 'YT: zero treasury');
        assert(interest_fee_rate <= MAX_INTEREST_FEE_RATE, 'YT: fee too high');

        self.erc20.initializer(name, symbol);
        self.ownable.initializer(owner);
        self.sy.write(sy);
        self.expiry.write(expiry);
        self.treasury.write(treasury);
        self.interest_fee_rate.write(interest_fee_rate);

        let mut calldata: Array<felt252> = array![];
        pt_name.serialize(ref calldata);
        pt_symbol.serialize(ref calldata);
        sy.serialize(ref calldata);
        get_contract_address().serialize(ref calldata);
        expiry.serialize(ref calldata);
        let (pt, _) = deploy_syscall(pt_class_hash, 0, calldata.span(), false).unwrap_syscall();
        self.pt.write(pt);

        self._py_index_current();
    }

    #[abi(embed_v0)]
    impl YTImpl of IYT<ContractState> {
        fn mint_py(
            ref self: ContractState,
            receiver_pt: ContractAddress,
            receiver_yt: ContractAddress,
            amount_sy: u256,
        ) -> u256 {
            assert(!self._is_expired(), 'YT: expired');
            assert(amount_sy > 0, 'YT: zero amount');
            let caller = get_caller_address();
            let paid = IERC20Dispatcher { contract_address: self.sy.read() }
                .transfer_from(caller, get_contract_address(), amount_sy);
            assert(paid, 'YT: transfer failed');

            let index = self._py_index_current();
            let amount_py = sy_to_asset(index, amount_sy);
            assert(amount_py > 0, 'YT: zero output');

            IPTDispatcher { contract_address: self.pt.read() }.mint_by_yt(receiver_pt, amount_py);
            self.erc20.mint(receiver_yt, amount_py);
            self.emit(Mint { caller, receiver_pt, receiver_yt, amount_sy, amount_py });
            amount_py
        }

        fn redeem_py(ref self: ContractState, receiver: ContractAddress, amount_py: u256) -> u256 {
            assert(amount_py > 0, 'YT: zero amount');
            let caller = get_caller_address();
            let expired = self._is_expired();
            if expired {
                self._set_post_expiry_data();
            }

            IPTDispatcher { contract_address: self.pt.read() }.burn_by_yt(caller, amount_py);
            if !expired {
                // The burn settles the caller's interest first, through the hook.
                self.erc20.burn(caller, amount_py);
            }

            let index = self._py_index_current();
            let amount_sy = asset_to_sy(index, amount_py);
            if expired {
                let at_first_index = asset_to_sy(self.first_py_index.read(), amount_py);
                self
                    .treasury_interest
                    .write(self.treasury_interest.read() + (at_first_index - amount_sy));
            }
            assert(amount_sy > 0, 'YT: zero output');

            let sent = IERC20Dispatcher { contract_address: self.sy.read() }
                .transfer(receiver, amount_sy);
            assert(sent, 'YT: transfer failed');
            self.emit(Redeem { caller, receiver, amount_py, amount_sy });
            amount_sy
        }

        fn redeem_due_interest(ref self: ContractState, user: ContractAddress) -> u256 {
            assert(!user.is_zero(), 'YT: zero user');
            self._update_interest(user);

            let info = self.user_interest.read(user);
            let gross = info.accrued;
            if gross == 0 {
                return 0;
            }
            self.user_interest.write(user, UserInterest { index: info.index, accrued: 0 });

            let fee = mul_down(gross, self.interest_fee_rate.read());
            let net = gross - fee;
            let sy = IERC20Dispatcher { contract_address: self.sy.read() };
            if fee > 0 {
                assert(sy.transfer(self.treasury.read(), fee), 'YT: transfer failed');
            }
            if net > 0 {
                assert(sy.transfer(user, net), 'YT: transfer failed');
            }
            self.emit(InterestRedeemed { user, amount_sy: net, fee_sy: fee });
            net
        }

        fn redeem_treasury_interest(ref self: ContractState) -> u256 {
            assert(self._is_expired(), 'YT: not expired');
            self._set_post_expiry_data();
            let amount = self.treasury_interest.read();
            if amount == 0 {
                return 0;
            }
            self.treasury_interest.write(0);

            let treasury = self.treasury.read();
            let sent = IERC20Dispatcher { contract_address: self.sy.read() }
                .transfer(treasury, amount);
            assert(sent, 'YT: transfer failed');
            self.emit(TreasuryInterestRedeemed { treasury, amount_sy: amount });
            amount
        }

        fn py_index_current(ref self: ContractState) -> u256 {
            if self._is_expired() {
                self._set_post_expiry_data();
            }
            self._py_index_current()
        }

        fn py_index_stored(self: @ContractState) -> u256 {
            self.py_index_stored.read()
        }

        fn first_py_index(self: @ContractState) -> u256 {
            self.first_py_index.read()
        }

        fn user_interest(self: @ContractState, user: ContractAddress) -> (u256, u256) {
            let info = self.user_interest.read(user);
            (info.index, info.accrued)
        }

        fn claimable_interest(self: @ContractState, user: ContractAddress) -> u256 {
            let info = self.user_interest.read(user);
            let mut gross = info.accrued;
            if info.index != 0 {
                let index = self._interest_index_view();
                if index > info.index {
                    let principal = self.erc20.ERC20_balances.read(user);
                    gross = gross + interest_from_index(principal, info.index, index);
                }
            }
            gross - mul_down(gross, self.interest_fee_rate.read())
        }

        fn treasury_interest(self: @ContractState) -> u256 {
            self.treasury_interest.read()
        }

        fn sy(self: @ContractState) -> ContractAddress {
            self.sy.read()
        }

        fn pt(self: @ContractState) -> ContractAddress {
            self.pt.read()
        }

        fn expiry(self: @ContractState) -> u64 {
            self.expiry.read()
        }

        fn is_expired(self: @ContractState) -> bool {
            self._is_expired()
        }

        fn treasury(self: @ContractState) -> ContractAddress {
            self.treasury.read()
        }

        fn interest_fee_rate(self: @ContractState) -> u256 {
            self.interest_fee_rate.read()
        }

        fn set_treasury(ref self: ContractState, treasury: ContractAddress) {
            self.ownable.assert_only_owner();
            assert(!treasury.is_zero(), 'YT: zero treasury');
            self.treasury.write(treasury);
            self.emit(TreasurySet { treasury });
        }

        fn set_interest_fee_rate(ref self: ContractState, rate: u256) {
            self.ownable.assert_only_owner();
            assert(rate <= MAX_INTEREST_FEE_RATE, 'YT: fee too high');
            self.interest_fee_rate.write(rate);
            self.emit(InterestFeeRateSet { rate });
        }
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        fn _is_expired(self: @ContractState) -> bool {
            get_block_timestamp() >= self.expiry.read()
        }

        /// max(SY exchange rate, stored index). Stores the result.
        fn _py_index_current(ref self: ContractState) -> u256 {
            let rate = ISYDispatcher { contract_address: self.sy.read() }.exchange_rate();
            let stored = self.py_index_stored.read();
            let index = if rate > stored {
                rate
            } else {
                stored
            };
            assert(index > 0, 'YT: zero index');
            if index != stored {
                self.py_index_stored.write(index);
                self.emit(NewInterestIndex { index });
            }
            index
        }

        /// Records the first index seen after expiry. YT interest stops there.
        fn _set_post_expiry_data(ref self: ContractState) {
            if self.first_py_index.read() == 0 {
                let index = self._py_index_current();
                self.first_py_index.write(index);
            }
        }

        fn _interest_index(ref self: ContractState) -> u256 {
            if self._is_expired() {
                self._set_post_expiry_data();
                self.first_py_index.read()
            } else {
                self._py_index_current()
            }
        }

        /// What _interest_index would return now, without writing.
        fn _interest_index_view(self: @ContractState) -> u256 {
            let first = self.first_py_index.read();
            if first != 0 {
                return first;
            }
            let rate = ISYDispatcher { contract_address: self.sy.read() }.exchange_rate();
            let stored = self.py_index_stored.read();
            if rate > stored {
                rate
            } else {
                stored
            }
        }

        fn _update_interest(ref self: ContractState, user: ContractAddress) {
            let index = self._interest_index();
            self._distribute_interest(user, index);
        }

        fn _update_interest_for_two(
            ref self: ContractState, a: ContractAddress, b: ContractAddress,
        ) {
            let index = self._interest_index();
            self._distribute_interest(a, index);
            if b != a {
                self._distribute_interest(b, index);
            }
        }

        /// Settles `user`'s interest up to `index` using their YT balance before the change.
        fn _distribute_interest(ref self: ContractState, user: ContractAddress, index: u256) {
            if user.is_zero() || user == get_contract_address() {
                return;
            }
            let info = self.user_interest.read(user);
            if info.index == index {
                return;
            }
            if info.index == 0 {
                self.user_interest.write(user, UserInterest { index, accrued: 0 });
                return;
            }
            let principal = self.erc20.ERC20_balances.read(user);
            let interest = interest_from_index(principal, info.index, index);
            self.user_interest.write(user, UserInterest { index, accrued: info.accrued + interest });
        }
    }
}
