// SPDX-License-Identifier: GPL-3.0-or-later
/// PT/SY pool for one maturity, following Pendle V2's market: the curve and fees are in
/// `market_math`. The contract is also the LP token. Swap fees are paid in SY; a share goes to
/// the treasury and the rest stays with LPs. Trading closes at expiry; withdrawals stay open.
/// The owner can pause swaps and new liquidity, for example while a bug is looked into, and so
/// can the guardian, which cannot unpause or change anything else. Removing liquidity is never
/// paused. Ownership moves in two steps: the new owner has to accept it.
///
/// Tokens move by pull: the market sends its side first, calls the caller back if `data` is
/// not empty (for flash swaps), then pulls the caller's side with transfer_from.
#[starknet::contract]
pub mod Market {
    use contracts::interfaces::{
        IERC20Dispatcher, IERC20DispatcherTrait, IMarket, IMarketSwapCallbackDispatcher,
        IMarketSwapCallbackDispatcherTrait, IPTDispatcher, IPTDispatcherTrait, ISYDispatcher,
        ISYDispatcherTrait, IYTDispatcher, IYTDispatcherTrait,
    };
    use contracts::market_math::{
        MarketState, add_liquidity_amounts, apply_trade, calc_trade, initial_ln_implied_rate, neg,
        pos, pre_compute, to_u256,
    };
    use contracts::math::ONE;
    use core::num::traits::Zero;
    use openzeppelin_access::ownable::OwnableComponent;
    use openzeppelin_token::erc20::{DefaultConfig, ERC20Component, ERC20HooksEmptyImpl};
    use starknet::storage::{StoragePointerReadAccess, StoragePointerWriteAccess};
    use starknet::{ContractAddress, get_block_timestamp, get_caller_address, get_contract_address};

    /// Highest fee rate root: 5% a year.
    const MAX_LN_FEE_RATE_ROOT: u256 = 50000000000000000;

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
        sy: ContractAddress,
        pt: ContractAddress,
        yt: ContractAddress,
        expiry: u64,
        total_pt: u256,
        total_sy: u256,
        last_ln_implied_rate: u256,
        scalar_root: u256,
        initial_anchor: u256,
        ln_fee_rate_root: u256,
        reserve_fee_percent: u256,
        treasury: ContractAddress,
        entered: bool,
        paused: bool,
        guardian: ContractAddress,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        #[flat]
        ERC20Event: ERC20Component::Event,
        #[flat]
        OwnableEvent: OwnableComponent::Event,
        AddLiquidity: AddLiquidity,
        RemoveLiquidity: RemoveLiquidity,
        Swap: Swap,
        ImpliedRateUpdated: ImpliedRateUpdated,
        TreasurySet: TreasurySet,
        PausedSet: PausedSet,
        GuardianSet: GuardianSet,
    }

    #[derive(Drop, starknet::Event)]
    pub struct AddLiquidity {
        #[key]
        pub receiver: ContractAddress,
        pub lp: u256,
        pub sy_used: u256,
        pub pt_used: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct RemoveLiquidity {
        #[key]
        pub receiver: ContractAddress,
        pub lp: u256,
        pub sy_out: u256,
        pub pt_out: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct Swap {
        #[key]
        pub caller: ContractAddress,
        pub receiver: ContractAddress,
        pub pt_in: u256,
        pub pt_out: u256,
        pub sy_in: u256,
        pub sy_out: u256,
        pub sy_fee: u256,
        pub sy_to_reserve: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct ImpliedRateUpdated {
        pub ln_implied_rate: u256,
    }

    #[derive(Drop, starknet::Event)]
    pub struct TreasurySet {
        pub treasury: ContractAddress,
    }

    #[derive(Drop, starknet::Event)]
    pub struct PausedSet {
        pub paused: bool,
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
        pt: ContractAddress,
        scalar_root: u256,
        initial_anchor: u256,
        ln_fee_rate_root: u256,
        reserve_fee_percent: u256,
        treasury: ContractAddress,
        owner: ContractAddress,
    ) {
        assert(!pt.is_zero(), 'Market: zero PT');
        assert(scalar_root > 0, 'Market: zero scalar root');
        assert(initial_anchor >= ONE, 'Market: anchor below one');
        assert(ln_fee_rate_root <= MAX_LN_FEE_RATE_ROOT, 'Market: fee too high');
        assert(reserve_fee_percent <= 100, 'Market: reserve over 100');
        assert(!treasury.is_zero(), 'Market: zero treasury');

        let pt_token = IPTDispatcher { contract_address: pt };
        let expiry = pt_token.expiry();
        assert(expiry > get_block_timestamp(), 'Market: expired');

        self.erc20.initializer(name, symbol);
        self.ownable.initializer(owner);
        self.pt.write(pt);
        self.sy.write(pt_token.sy());
        self.yt.write(pt_token.yt());
        self.expiry.write(expiry);
        self.scalar_root.write(scalar_root);
        self.initial_anchor.write(initial_anchor);
        self.ln_fee_rate_root.write(ln_fee_rate_root);
        self.reserve_fee_percent.write(reserve_fee_percent);
        self.treasury.write(treasury);
    }

    #[abi(embed_v0)]
    impl MarketImpl of IMarket<ContractState> {
        fn add_liquidity(
            ref self: ContractState,
            receiver: ContractAddress,
            sy_desired: u256,
            pt_desired: u256,
            min_lp_out: u256,
        ) -> (u256, u256, u256) {
            self._enter();
            self._assert_not_paused();
            let now = get_block_timestamp();
            assert(now < self.expiry.read(), 'Market: expired');
            let index = self._index_current();
            let state = self._state();
            let (lp_reserve, lp_out, sy_used, pt_used) = add_liquidity_amounts(
                state, sy_desired, pt_desired,
            );
            assert(lp_out >= min_lp_out, 'Market: slippage');

            let mut next = state;
            next.total_sy = state.total_sy + sy_used;
            next.total_pt = state.total_pt + pt_used;
            if lp_reserve > 0 {
                // The first deposit sets the rate. Its minimum LP is locked forever.
                let anchor = self.initial_anchor.read();
                next.last_ln_implied_rate = initial_ln_implied_rate(next, index, anchor, now);
                let dead_felt: felt252 = 1;
                let dead: ContractAddress = dead_felt.try_into().unwrap();
                self.erc20.mint(dead, lp_reserve);
            }
            self._write(next);

            let caller = get_caller_address();
            pull(self.sy.read(), caller, sy_used);
            pull(self.pt.read(), caller, pt_used);
            self.erc20.mint(receiver, lp_out);
            self.emit(AddLiquidity { receiver, lp: lp_out, sy_used, pt_used });
            self._exit();
            (lp_out, sy_used, pt_used)
        }

        fn remove_liquidity(
            ref self: ContractState,
            receiver: ContractAddress,
            lp_in: u256,
            min_sy_out: u256,
            min_pt_out: u256,
        ) -> (u256, u256) {
            self._enter();
            assert(lp_in > 0, 'Market: zero amount');
            let state = self._state();
            let sy_out = lp_in * state.total_sy / state.total_lp;
            let pt_out = lp_in * state.total_pt / state.total_lp;
            assert(sy_out > 0 || pt_out > 0, 'Market: zero output');
            assert(sy_out >= min_sy_out && pt_out >= min_pt_out, 'Market: slippage');

            self.erc20.burn(get_caller_address(), lp_in);
            self.total_sy.write(state.total_sy - sy_out);
            self.total_pt.write(state.total_pt - pt_out);
            send(self.sy.read(), receiver, sy_out);
            send(self.pt.read(), receiver, pt_out);
            self.emit(RemoveLiquidity { receiver, lp: lp_in, sy_out, pt_out });
            self._exit();
            (sy_out, pt_out)
        }

        fn swap_exact_pt_for_sy(
            ref self: ContractState,
            receiver: ContractAddress,
            exact_pt_in: u256,
            min_sy_out: u256,
            data: Span<felt252>,
        ) -> u256 {
            self._enter();
            self._assert_not_paused();
            assert(exact_pt_in > 0, 'Market: zero amount');
            let index = self._index_current();
            let state = self._state();
            let comp = pre_compute(state, index, get_block_timestamp());
            let net_pt = neg(exact_pt_in);
            let trade = calc_trade(state, comp, index, net_pt);
            let sy_out = to_u256(trade.net_sy_to_account);
            assert(sy_out >= min_sy_out, 'Market: slippage');
            let next = apply_trade(
                state, comp, index, net_pt, trade.net_sy_to_account, trade.net_sy_to_reserve,
            );
            self._write(next);

            let sy = self.sy.read();
            send(sy, receiver, sy_out);
            send(sy, self.treasury.read(), trade.net_sy_to_reserve);
            let caller = get_caller_address();
            if data.len() > 0 {
                IMarketSwapCallbackDispatcher { contract_address: caller }
                    .swap_callback(exact_pt_in, 0, 0, sy_out, data);
            }
            pull(self.pt.read(), caller, exact_pt_in);
            self
                .emit(
                    Swap {
                        caller,
                        receiver,
                        pt_in: exact_pt_in,
                        pt_out: 0,
                        sy_in: 0,
                        sy_out,
                        sy_fee: trade.net_sy_fee,
                        sy_to_reserve: trade.net_sy_to_reserve,
                    },
                );
            self._exit();
            sy_out
        }

        fn swap_sy_for_exact_pt(
            ref self: ContractState,
            receiver: ContractAddress,
            exact_pt_out: u256,
            max_sy_in: u256,
            data: Span<felt252>,
        ) -> u256 {
            self._enter();
            self._assert_not_paused();
            assert(exact_pt_out > 0, 'Market: zero amount');
            let index = self._index_current();
            let state = self._state();
            let comp = pre_compute(state, index, get_block_timestamp());
            let net_pt = pos(exact_pt_out);
            let trade = calc_trade(state, comp, index, net_pt);
            assert(trade.net_sy_to_account.neg, 'Market: zero cost');
            let cost = trade.net_sy_to_account.mag;
            assert(cost <= max_sy_in, 'Market: slippage');
            let next = apply_trade(
                state, comp, index, net_pt, trade.net_sy_to_account, trade.net_sy_to_reserve,
            );
            self._write(next);

            let sy = self.sy.read();
            send(self.pt.read(), receiver, exact_pt_out);
            send(sy, self.treasury.read(), trade.net_sy_to_reserve);
            let caller = get_caller_address();
            if data.len() > 0 {
                IMarketSwapCallbackDispatcher { contract_address: caller }
                    .swap_callback(0, exact_pt_out, cost, 0, data);
            }
            pull(sy, caller, cost);
            self
                .emit(
                    Swap {
                        caller,
                        receiver,
                        pt_in: 0,
                        pt_out: exact_pt_out,
                        sy_in: cost,
                        sy_out: 0,
                        sy_fee: trade.net_sy_fee,
                        sy_to_reserve: trade.net_sy_to_reserve,
                    },
                );
            self._exit();
            cost
        }

        fn read_state(self: @ContractState) -> MarketState {
            self._state()
        }

        fn preview_sell_pt(self: @ContractState, exact_pt_in: u256) -> u256 {
            let index = self._index_view();
            let state = self._state();
            let comp = pre_compute(state, index, get_block_timestamp());
            to_u256(calc_trade(state, comp, index, neg(exact_pt_in)).net_sy_to_account)
        }

        fn preview_buy_pt(self: @ContractState, exact_pt_out: u256) -> u256 {
            let index = self._index_view();
            let state = self._state();
            let comp = pre_compute(state, index, get_block_timestamp());
            calc_trade(state, comp, index, pos(exact_pt_out)).net_sy_to_account.mag
        }

        fn sy(self: @ContractState) -> ContractAddress {
            self.sy.read()
        }

        fn pt(self: @ContractState) -> ContractAddress {
            self.pt.read()
        }

        fn yt(self: @ContractState) -> ContractAddress {
            self.yt.read()
        }

        fn expiry(self: @ContractState) -> u64 {
            self.expiry.read()
        }

        fn is_expired(self: @ContractState) -> bool {
            get_block_timestamp() >= self.expiry.read()
        }

        fn initial_anchor(self: @ContractState) -> u256 {
            self.initial_anchor.read()
        }

        fn treasury(self: @ContractState) -> ContractAddress {
            self.treasury.read()
        }

        fn set_treasury(ref self: ContractState, treasury: ContractAddress) {
            self.ownable.assert_only_owner();
            assert(!treasury.is_zero(), 'Market: zero treasury');
            self.treasury.write(treasury);
            self.emit(TreasurySet { treasury });
        }

        fn is_paused(self: @ContractState) -> bool {
            self.paused.read()
        }

        fn set_paused(ref self: ContractState, paused: bool) {
            if !self._caller_is_owner() {
                self._assert_guardian();
                assert(paused, 'Market: only owner unpauses');
            }
            self.paused.write(paused);
            self.emit(PausedSet { paused });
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

    fn send(token: ContractAddress, to: ContractAddress, amount: u256) {
        if amount > 0 {
            let ok = IERC20Dispatcher { contract_address: token }.transfer(to, amount);
            assert(ok, 'Market: transfer failed');
        }
    }

    fn pull(token: ContractAddress, from: ContractAddress, amount: u256) {
        if amount > 0 {
            let ok = IERC20Dispatcher { contract_address: token }
                .transfer_from(from, get_contract_address(), amount);
            assert(ok, 'Market: transfer failed');
        }
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        fn _enter(ref self: ContractState) {
            assert(!self.entered.read(), 'Market: reentrant call');
            self.entered.write(true);
        }

        fn _exit(ref self: ContractState) {
            self.entered.write(false);
        }

        fn _assert_not_paused(self: @ContractState) {
            assert(!self.paused.read(), 'Market: paused');
        }

        fn _caller_is_owner(self: @ContractState) -> bool {
            get_caller_address() == self.ownable.Ownable_owner.read()
        }

        fn _assert_guardian(self: @ContractState) {
            let guardian = self.guardian.read();
            let caller = get_caller_address();
            assert(!guardian.is_zero() && caller == guardian, 'Market: not owner or guardian');
        }

        fn _state(self: @ContractState) -> MarketState {
            MarketState {
                total_pt: self.total_pt.read(),
                total_sy: self.total_sy.read(),
                total_lp: self.erc20.ERC20_total_supply.read(),
                last_ln_implied_rate: self.last_ln_implied_rate.read(),
                scalar_root: self.scalar_root.read(),
                ln_fee_rate_root: self.ln_fee_rate_root.read(),
                reserve_fee_percent: self.reserve_fee_percent.read(),
                expiry: self.expiry.read(),
            }
        }

        fn _write(ref self: ContractState, state: MarketState) {
            self.total_pt.write(state.total_pt);
            self.total_sy.write(state.total_sy);
            if state.last_ln_implied_rate != self.last_ln_implied_rate.read() {
                self.last_ln_implied_rate.write(state.last_ln_implied_rate);
                self.emit(ImpliedRateUpdated { ln_implied_rate: state.last_ln_implied_rate });
            }
        }

        /// The PY index the YT contract mints and redeems at. Updates the YT's stored index.
        fn _index_current(ref self: ContractState) -> u256 {
            IYTDispatcher { contract_address: self.yt.read() }.py_index_current()
        }

        /// Same index without writing: max(SY rate, stored index).
        fn _index_view(self: @ContractState) -> u256 {
            let rate = ISYDispatcher { contract_address: self.sy.read() }.exchange_rate();
            let stored = IYTDispatcher { contract_address: self.yt.read() }.py_index_stored();
            if rate > stored {
                rate
            } else {
                stored
            }
        }
    }
}
