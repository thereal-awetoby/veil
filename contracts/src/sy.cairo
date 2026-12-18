/// SY wraps an ERC-4626 yield token (Endur xSTRK) 1:1.
/// exchange_rate() is the STRK value of 1 SY, read from the vault.
/// The owner sets the supply cap. The guardian can only lower it, which stops new deposits;
/// redeeming always works. Ownership moves in two steps: the new owner has to accept it.
#[starknet::contract]
pub mod SY {
    use contracts::interfaces::{
        IERC20Dispatcher, IERC20DispatcherTrait, IERC4626Dispatcher, IERC4626DispatcherTrait, ISY,
    };
    use contracts::math::ONE;
    use core::num::traits::Zero;
    use openzeppelin_access::ownable::OwnableComponent;
    use openzeppelin_token::erc20::{DefaultConfig, ERC20Component, ERC20HooksEmptyImpl};
    use starknet::storage::{StoragePointerReadAccess, StoragePointerWriteAccess};
    use starknet::{ContractAddress, get_caller_address, get_contract_address};

    component!(path: ERC20Component, storage: erc20, event: ERC20Event);
    component!(path: OwnableComponent, storage: ownable, event: OwnableEvent);

    #[abi(embed_v0)]
    impl ERC20MixinImpl = ERC20Component::ERC20MixinImpl<ContractState>;
    impl ERC20InternalImpl = ERC20Component::InternalImpl<ContractState>;
    #[abi(embed_v0)]
    impl OwnableTwoStepMixinImpl = OwnableComponent::OwnableTwoStepMixinImpl<ContractState>;
    impl OwnableInternalImpl = OwnableComponent::InternalImpl<ContractState>;

    #[storage]
    struct Storage {
        #[substorage(v0)]
        erc20: ERC20Component::Storage,
        #[substorage(v0)]
        ownable: OwnableComponent::Storage,
        yield_token: ContractAddress,
        asset: ContractAddress,
        supply_cap: u256,
        guardian: ContractAddress,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        #[flat]
        ERC20Event: ERC20Component::Event,
        #[flat]
        OwnableEvent: OwnableComponent::Event,
        Deposit: Deposit,
        Redeem: Redeem,
        SupplyCapSet: SupplyCapSet,
        GuardianSet: GuardianSet,
    }

    #[derive(Drop, starknet::Event)]
    pub struct Deposit {
        #[key]
        pub caller: ContractAddress,
        #[key]
        pub receiver: ContractAddress,
        pub token_in: ContractAddress,
        pub amount_in: u256,
        pub shares_out: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct Redeem {
        #[key]
        pub caller: ContractAddress,
        #[key]
        pub receiver: ContractAddress,
        pub token_out: ContractAddress,
        pub shares_in: u256,
        pub amount_out: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct SupplyCapSet {
        pub supply_cap: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct GuardianSet {
        pub guardian: ContractAddress,
    }

    #[constructor]
    fn constructor(
        ref self: ContractState,
        name: ByteArray,
        symbol: ByteArray,
        yield_token: ContractAddress,
        owner: ContractAddress,
        supply_cap: u256,
    ) {
        assert(!yield_token.is_zero(), 'SY: zero yield token');
        self.erc20.initializer(name, symbol);
        self.ownable.initializer(owner);
        self.yield_token.write(yield_token);
        self.asset.write(IERC4626Dispatcher { contract_address: yield_token }.asset());
        self.supply_cap.write(supply_cap);
    }

    #[abi(embed_v0)]
    impl SYImpl of ISY<ContractState> {
        fn deposit(
            ref self: ContractState,
            receiver: ContractAddress,
            token_in: ContractAddress,
            amount_in: u256,
            min_shares_out: u256,
        ) -> u256 {
            assert(amount_in > 0, 'SY: zero amount');
            let yield_token = self.yield_token.read();
            let asset = self.asset.read();
            assert(token_in == yield_token || token_in == asset, 'SY: invalid token in');

            let caller = get_caller_address();
            let this = get_contract_address();
            let paid = IERC20Dispatcher { contract_address: token_in }
                .transfer_from(caller, this, amount_in);
            assert(paid, 'SY: transfer failed');

            let shares = if token_in == yield_token {
                amount_in
            } else {
                // STRK in: stake it through the vault and hold the xSTRK it mints.
                IERC20Dispatcher { contract_address: asset }.approve(yield_token, amount_in);
                IERC4626Dispatcher { contract_address: yield_token }.deposit(amount_in, this)
            };
            assert(shares > 0, 'SY: zero shares');
            assert(shares >= min_shares_out, 'SY: slippage');
            let supply = self.erc20.ERC20_total_supply.read();
            assert(supply + shares <= self.supply_cap.read(), 'SY: cap exceeded');

            self.erc20.mint(receiver, shares);
            self.emit(Deposit { caller, receiver, token_in, amount_in, shares_out: shares });
            shares
        }

        fn redeem(
            ref self: ContractState,
            receiver: ContractAddress,
            shares: u256,
            token_out: ContractAddress,
            min_token_out: u256,
        ) -> u256 {
            assert(shares > 0, 'SY: zero amount');
            // Only xSTRK out: unstaking to STRK goes through Endur's withdrawal queue.
            assert(token_out == self.yield_token.read(), 'SY: invalid token out');
            let caller = get_caller_address();
            self.erc20.burn(caller, shares);

            let amount_out = shares;
            assert(amount_out >= min_token_out, 'SY: slippage');
            let sent = IERC20Dispatcher { contract_address: token_out }
                .transfer(receiver, amount_out);
            assert(sent, 'SY: transfer failed');
            self.emit(Redeem { caller, receiver, token_out, shares_in: shares, amount_out });
            amount_out
        }

        fn exchange_rate(self: @ContractState) -> u256 {
            IERC4626Dispatcher { contract_address: self.yield_token.read() }.convert_to_assets(ONE)
        }

        fn preview_deposit(self: @ContractState, token_in: ContractAddress, amount_in: u256) -> u256 {
            let yield_token = self.yield_token.read();
            if token_in == yield_token {
                return amount_in;
            }
            assert(token_in == self.asset.read(), 'SY: invalid token in');
            IERC4626Dispatcher { contract_address: yield_token }.preview_deposit(amount_in)
        }

        fn preview_redeem(self: @ContractState, token_out: ContractAddress, shares: u256) -> u256 {
            assert(token_out == self.yield_token.read(), 'SY: invalid token out');
            shares
        }

        fn yield_token(self: @ContractState) -> ContractAddress {
            self.yield_token.read()
        }

        fn asset(self: @ContractState) -> ContractAddress {
            self.asset.read()
        }

        fn supply_cap(self: @ContractState) -> u256 {
            self.supply_cap.read()
        }

        fn set_supply_cap(ref self: ContractState, supply_cap: u256) {
            if !self._caller_is_owner() {
                self._assert_guardian();
                assert(supply_cap <= self.supply_cap.read(), 'SY: only owner raises cap');
            }
            self.supply_cap.write(supply_cap);
            self.emit(SupplyCapSet { supply_cap });
        }

        fn guardian(self: @ContractState) -> ContractAddress {
            self.guardian.read()
        }

        fn set_guardian(ref self: ContractState, guardian: ContractAddress) {
            self.ownable.assert_only_owner();
            self.guardian.write(guardian);
            self.emit(GuardianSet { guardian });
        }
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        fn _caller_is_owner(self: @ContractState) -> bool {
            get_caller_address() == self.ownable.Ownable_owner.read()
        }

        fn _assert_guardian(self: @ContractState) {
            let guardian = self.guardian.read();
            let caller = get_caller_address();
            assert(!guardian.is_zero() && caller == guardian, 'SY: not owner or guardian');
        }
    }
}
