// SPDX-License-Identifier: GPL-3.0-or-later
/// User entry points for one market. Takes STRK or xSTRK, and pays out PT, YT, LP or xSTRK, so
/// users never hold SY. Holds nothing between calls; anything left over at the end of a call
/// goes to the receiver, SY as xSTRK.
///
/// YT trades are flash swaps through the market's callback, as in Pendle:
/// - buy YT: the market pays SY for PT that does not exist yet; in the callback the router
///   mints PT + YT from that SY plus the user's, keeps the YT for the user and repays the PT
/// - sell YT: the market sends PT first; in the callback the router redeems PT + YT for SY and
///   repays the SY cost
#[starknet::contract]
pub mod Router {
    use contracts::interfaces::{
        IERC20Dispatcher, IERC20DispatcherTrait, IMarketDispatcher, IMarketDispatcherTrait,
        IMarketSwapCallback, IRouter, ISYDispatcher, ISYDispatcherTrait, IYTDispatcher,
        IYTDispatcherTrait,
    };
    use contracts::math::ONE;
    use starknet::storage::{StoragePointerReadAccess, StoragePointerWriteAccess};
    use starknet::{ContractAddress, get_caller_address, get_contract_address};

    const BUY_YT: felt252 = 'buy_yt';
    const SELL_YT: felt252 = 'sell_yt';

    #[storage]
    struct Storage {
        market: ContractAddress,
        sy: ContractAddress,
        pt: ContractAddress,
        yt: ContractAddress,
        xstrk: ContractAddress,
        /// Set while a flash swap is open, so only that callback is accepted.
        in_swap: bool,
    }

    #[constructor]
    fn constructor(ref self: ContractState, market: ContractAddress) {
        let m = IMarketDispatcher { contract_address: market };
        let sy = m.sy();
        self.market.write(market);
        self.sy.write(sy);
        self.pt.write(m.pt());
        self.yt.write(m.yt());
        self.xstrk.write(ISYDispatcher { contract_address: sy }.yield_token());
    }

    #[abi(embed_v0)]
    impl RouterImpl of IRouter<ContractState> {
        fn buy_pt(
            ref self: ContractState,
            receiver: ContractAddress,
            token_in: ContractAddress,
            amount_in: u256,
            pt_out: u256,
        ) -> u256 {
            assert(pt_out > 0, 'Router: zero amount');
            let sy_amount = self._deposit(token_in, amount_in);
            let market = self.market.read();
            approve(self.sy.read(), market, sy_amount);
            // Reverts with 'Market: slippage' if `pt_out` costs more than the deposit.
            IMarketDispatcher { contract_address: market }
                .swap_sy_for_exact_pt(receiver, pt_out, sy_amount, array![].span());
            self._refund(receiver);
            pt_out
        }

        fn sell_pt(
            ref self: ContractState, receiver: ContractAddress, pt_in: u256, min_xstrk_out: u256,
        ) -> u256 {
            assert(pt_in > 0, 'Router: zero amount');
            let pt = self.pt.read();
            let market = self.market.read();
            pull(pt, get_caller_address(), pt_in);
            approve(pt, market, pt_in);
            let sy_out = IMarketDispatcher { contract_address: market }
                .swap_exact_pt_for_sy(get_contract_address(), pt_in, 0, array![].span());
            let out = self._unwrap(receiver, sy_out);
            assert(out >= min_xstrk_out, 'Router: slippage');
            out
        }

        fn buy_yt(
            ref self: ContractState,
            receiver: ContractAddress,
            token_in: ContractAddress,
            amount_in: u256,
            yt_out: u256,
        ) -> u256 {
            assert(yt_out > 0, 'Router: zero amount');
            self._deposit(token_in, amount_in);
            let yt = IERC20Dispatcher { contract_address: self.yt.read() };
            let before = yt.balance_of(receiver);

            let mut data: Array<felt252> = array![BUY_YT];
            receiver.serialize(ref data);
            self.in_swap.write(true);
            IMarketDispatcher { contract_address: self.market.read() }
                .swap_exact_pt_for_sy(get_contract_address(), yt_out, 0, data.span());
            self.in_swap.write(false);

            self._refund(receiver);
            yt.balance_of(receiver) - before
        }

        fn sell_yt(
            ref self: ContractState, receiver: ContractAddress, yt_in: u256, min_xstrk_out: u256,
        ) -> u256 {
            assert(yt_in > 0, 'Router: zero amount');
            pull(self.yt.read(), get_caller_address(), yt_in);

            // PT costs less than 1 STRK of SY, so yt_in SY is a safe ceiling for the cost.
            self.in_swap.write(true);
            IMarketDispatcher { contract_address: self.market.read() }
                .swap_sy_for_exact_pt(get_contract_address(), yt_in, yt_in, array![SELL_YT].span());
            self.in_swap.write(false);

            let left = IERC20Dispatcher { contract_address: self.sy.read() }
                .balance_of(get_contract_address());
            let out = self._unwrap(receiver, left);
            assert(out >= min_xstrk_out, 'Router: slippage');
            out
        }

        fn add_liquidity(
            ref self: ContractState,
            receiver: ContractAddress,
            token_in: ContractAddress,
            amount_in: u256,
            min_lp_out: u256,
        ) -> u256 {
            let sy_amount = self._deposit(token_in, amount_in);
            let market_address = self.market.read();
            let market = IMarketDispatcher { contract_address: market_address };
            let state = market.read_state();
            assert(state.total_lp > 0, 'Router: pool is empty');

            // Split so that SY and new PT match the pool's ratio of PT to SY value.
            let yt_address = self.yt.read();
            let yt = IYTDispatcher { contract_address: yt_address };
            let index = yt.py_index_current();
            let total_asset = state.total_sy * index / ONE;
            let split = sy_amount * state.total_pt / (state.total_pt + total_asset);
            let sy = self.sy.read();
            let pt = self.pt.read();
            approve(sy, yt_address, split);
            let pt_amount = yt.mint_py(get_contract_address(), receiver, split);

            approve(sy, market_address, sy_amount - split);
            approve(pt, market_address, pt_amount);
            let (lp, _, _) = market.add_liquidity(receiver, sy_amount - split, pt_amount, min_lp_out);
            self._refund(receiver);
            lp
        }

        fn remove_liquidity(
            ref self: ContractState,
            receiver: ContractAddress,
            lp_in: u256,
            min_xstrk_out: u256,
            min_pt_out: u256,
        ) -> (u256, u256) {
            let market = self.market.read();
            pull(market, get_caller_address(), lp_in);
            let (sy_out, pt_out) = IMarketDispatcher { contract_address: market }
                .remove_liquidity(get_contract_address(), lp_in, 0, 0);
            let xstrk_out = self._unwrap(receiver, sy_out);
            send(self.pt.read(), receiver, pt_out);
            assert(xstrk_out >= min_xstrk_out && pt_out >= min_pt_out, 'Router: slippage');
            (xstrk_out, pt_out)
        }

        fn market(self: @ContractState) -> ContractAddress {
            self.market.read()
        }
    }

    #[abi(embed_v0)]
    impl SwapCallbackImpl of IMarketSwapCallback<ContractState> {
        fn swap_callback(
            ref self: ContractState,
            pt_in: u256,
            pt_out: u256,
            sy_in: u256,
            sy_out: u256,
            data: Span<felt252>,
        ) {
            let market = self.market.read();
            assert(get_caller_address() == market, 'Router: caller is not market');
            assert(self.in_swap.read(), 'Router: no swap open');
            let me = get_contract_address();
            let mut rest = data;
            let action: felt252 = Serde::deserialize(ref rest).unwrap();

            if action == BUY_YT {
                // The market paid `sy_out` SY and wants `pt_in` PT back.
                let receiver: ContractAddress = Serde::deserialize(ref rest).unwrap();
                let sy = self.sy.read();
                let yt_address = self.yt.read();
                let yt = IYTDispatcher { contract_address: yt_address };
                let index = yt.py_index_current();
                // SY that mints at least pt_in PT and YT.
                let need = (pt_in * ONE + index - 1) / index;
                let have = IERC20Dispatcher { contract_address: sy }.balance_of(me);
                assert(need <= have, 'Router: not enough SY');
                approve(sy, yt_address, need);
                yt.mint_py(me, receiver, need);
                approve(self.pt.read(), market, pt_in);
            } else {
                assert(action == SELL_YT, 'Router: unknown action');
                // The market sent `pt_out` PT and wants `sy_in` SY back.
                let got = IYTDispatcher { contract_address: self.yt.read() }.redeem_py(me, pt_out);
                assert(got >= sy_in, 'Router: YT worth too little');
                approve(self.sy.read(), market, sy_in);
            }
        }
    }

    #[generate_trait]
    impl InternalImpl of InternalTrait {
        /// Pulls STRK or xSTRK from the caller and wraps it into SY held by the router.
        fn _deposit(ref self: ContractState, token_in: ContractAddress, amount_in: u256) -> u256 {
            assert(amount_in > 0, 'Router: zero amount');
            pull(token_in, get_caller_address(), amount_in);
            let sy = self.sy.read();
            approve(token_in, sy, amount_in);
            ISYDispatcher { contract_address: sy }
                .deposit(get_contract_address(), token_in, amount_in, 0)
        }

        /// Burns the router's SY and sends xSTRK to `receiver`.
        fn _unwrap(ref self: ContractState, receiver: ContractAddress, amount: u256) -> u256 {
            if amount == 0 {
                return 0;
            }
            ISYDispatcher { contract_address: self.sy.read() }
                .redeem(receiver, amount, self.xstrk.read(), 0)
        }

        /// Sends what is left: SY as xSTRK, and PT.
        fn _refund(ref self: ContractState, receiver: ContractAddress) {
            let me = get_contract_address();
            let left_sy = IERC20Dispatcher { contract_address: self.sy.read() }.balance_of(me);
            self._unwrap(receiver, left_sy);
            let pt = self.pt.read();
            let left_pt = IERC20Dispatcher { contract_address: pt }.balance_of(me);
            send(pt, receiver, left_pt);
        }
    }

    fn approve(token: ContractAddress, spender: ContractAddress, amount: u256) {
        if amount > 0 {
            let ok = IERC20Dispatcher { contract_address: token }.approve(spender, amount);
            assert(ok, 'Router: approve failed');
        }
    }

    fn send(token: ContractAddress, to: ContractAddress, amount: u256) {
        if amount > 0 {
            let ok = IERC20Dispatcher { contract_address: token }.transfer(to, amount);
            assert(ok, 'Router: transfer failed');
        }
    }

    fn pull(token: ContractAddress, from: ContractAddress, amount: u256) {
        if amount > 0 {
            let ok = IERC20Dispatcher { contract_address: token }
                .transfer_from(from, get_contract_address(), amount);
            assert(ok, 'Router: transfer failed');
        }
    }
}
