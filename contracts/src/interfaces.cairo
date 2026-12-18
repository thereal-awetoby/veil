use starknet::ContractAddress;

#[starknet::interface]
pub trait IERC20<TState> {
    fn total_supply(self: @TState) -> u256;
    fn balance_of(self: @TState, account: ContractAddress) -> u256;
    fn allowance(self: @TState, owner: ContractAddress, spender: ContractAddress) -> u256;
    fn transfer(ref self: TState, recipient: ContractAddress, amount: u256) -> bool;
    fn transfer_from(
        ref self: TState, sender: ContractAddress, recipient: ContractAddress, amount: u256,
    ) -> bool;
    fn approve(ref self: TState, spender: ContractAddress, amount: u256) -> bool;
}

/// The part of ERC-4626 that SY uses. Endur's xSTRK is an ERC-4626 vault.
#[starknet::interface]
pub trait IERC4626<TState> {
    fn asset(self: @TState) -> ContractAddress;
    fn convert_to_assets(self: @TState, shares: u256) -> u256;
    fn preview_deposit(self: @TState, assets: u256) -> u256;
    fn deposit(ref self: TState, assets: u256, receiver: ContractAddress) -> u256;
}

#[starknet::interface]
pub trait ISY<TState> {
    /// Takes xSTRK (1:1) or STRK (staked through the vault) and mints SY.
    fn deposit(
        ref self: TState,
        receiver: ContractAddress,
        token_in: ContractAddress,
        amount_in: u256,
        min_shares_out: u256,
    ) -> u256;
    /// Burns the caller's SY and returns xSTRK 1:1.
    fn redeem(
        ref self: TState,
        receiver: ContractAddress,
        shares: u256,
        token_out: ContractAddress,
        min_token_out: u256,
    ) -> u256;
    /// STRK value of 1 SY, 18 decimals.
    fn exchange_rate(self: @TState) -> u256;
    fn preview_deposit(self: @TState, token_in: ContractAddress, amount_in: u256) -> u256;
    fn preview_redeem(self: @TState, token_out: ContractAddress, shares: u256) -> u256;
    fn yield_token(self: @TState) -> ContractAddress;
    fn asset(self: @TState) -> ContractAddress;
    fn supply_cap(self: @TState) -> u256;
    /// The owner can set any cap. The guardian can only lower it.
    fn set_supply_cap(ref self: TState, supply_cap: u256);
    /// Can lower the supply cap but not raise it. Zero when there is none.
    fn guardian(self: @TState) -> ContractAddress;
    /// Owner only. Zero removes the guardian.
    fn set_guardian(ref self: TState, guardian: ContractAddress);
}

#[starknet::interface]
pub trait IPT<TState> {
    fn sy(self: @TState) -> ContractAddress;
    fn yt(self: @TState) -> ContractAddress;
    fn expiry(self: @TState) -> u64;
    fn is_expired(self: @TState) -> bool;
    fn mint_by_yt(ref self: TState, to: ContractAddress, amount: u256);
    fn burn_by_yt(ref self: TState, from: ContractAddress, amount: u256);
}

#[starknet::interface]
pub trait IYT<TState> {
    /// Pulls SY from the caller and mints equal PT and YT: SY amount x index.
    fn mint_py(
        ref self: TState,
        receiver_pt: ContractAddress,
        receiver_yt: ContractAddress,
        amount_sy: u256,
    ) -> u256;
    /// Before expiry burns PT and YT from the caller; after expiry burns PT only.
    /// Pays SY worth `amount_py` STRK at the current index.
    fn redeem_py(ref self: TState, receiver: ContractAddress, amount_py: u256) -> u256;
    /// Pays the user's accrued YT interest in SY, minus the fee. Anyone can call it.
    fn redeem_due_interest(ref self: TState, user: ContractAddress) -> u256;
    /// After expiry, sends yield earned on unredeemed PT to the treasury.
    fn redeem_treasury_interest(ref self: TState) -> u256;
    fn py_index_current(ref self: TState) -> u256;
    fn py_index_stored(self: @TState) -> u256;
    fn first_py_index(self: @TState) -> u256;
    /// (index, accrued SY) as last settled.
    fn user_interest(self: @TState, user: ContractAddress) -> (u256, u256);
    /// SY the user would receive from redeem_due_interest now, after the fee.
    fn claimable_interest(self: @TState, user: ContractAddress) -> u256;
    fn treasury_interest(self: @TState) -> u256;
    fn sy(self: @TState) -> ContractAddress;
    fn pt(self: @TState) -> ContractAddress;
    fn expiry(self: @TState) -> u64;
    fn is_expired(self: @TState) -> bool;
    fn treasury(self: @TState) -> ContractAddress;
    fn interest_fee_rate(self: @TState) -> u256;
    fn set_treasury(ref self: TState, treasury: ContractAddress);
    fn set_interest_fee_rate(ref self: TState, rate: u256);
}

/// PT/SY pool. Also the LP token (ERC20).
#[starknet::interface]
pub trait IMarket<TState> {
    /// Pulls SY and PT from the caller in the pool's ratio and mints LP. Returns (LP, SY used,
    /// PT used). The first deposit sets the implied rate from the initial anchor.
    fn add_liquidity(
        ref self: TState,
        receiver: ContractAddress,
        sy_desired: u256,
        pt_desired: u256,
        min_lp_out: u256,
    ) -> (u256, u256, u256);
    /// Burns the caller's LP. Returns (SY out, PT out). Works after expiry.
    fn remove_liquidity(
        ref self: TState,
        receiver: ContractAddress,
        lp_in: u256,
        min_sy_out: u256,
        min_pt_out: u256,
    ) -> (u256, u256);
    /// Sends SY to `receiver`, calls back the caller if `data` is not empty, then pulls
    /// `exact_pt_in` PT from the caller. Returns SY out.
    fn swap_exact_pt_for_sy(
        ref self: TState,
        receiver: ContractAddress,
        exact_pt_in: u256,
        min_sy_out: u256,
        data: Span<felt252>,
    ) -> u256;
    /// Sends PT to `receiver`, calls back the caller if `data` is not empty, then pulls the SY
    /// cost from the caller. Returns SY in.
    fn swap_sy_for_exact_pt(
        ref self: TState,
        receiver: ContractAddress,
        exact_pt_out: u256,
        max_sy_in: u256,
        data: Span<felt252>,
    ) -> u256;
    fn read_state(self: @TState) -> contracts::market_math::MarketState;
    /// SY out for selling `exact_pt_in` PT now.
    fn preview_sell_pt(self: @TState, exact_pt_in: u256) -> u256;
    /// SY cost of buying `exact_pt_out` PT now.
    fn preview_buy_pt(self: @TState, exact_pt_out: u256) -> u256;
    fn sy(self: @TState) -> ContractAddress;
    fn pt(self: @TState) -> ContractAddress;
    fn yt(self: @TState) -> ContractAddress;
    fn expiry(self: @TState) -> u64;
    fn is_expired(self: @TState) -> bool;
    fn initial_anchor(self: @TState) -> u256;
    fn treasury(self: @TState) -> ContractAddress;
    fn set_treasury(ref self: TState, treasury: ContractAddress);
    /// True while swaps and new liquidity are paused. Removing liquidity always works.
    fn is_paused(self: @TState) -> bool;
    /// The owner can pause and unpause. The guardian can only pause.
    fn set_paused(ref self: TState, paused: bool);
    /// Can pause but not unpause. Zero when there is none.
    fn guardian(self: @TState) -> ContractAddress;
    /// Owner only. Zero removes the guardian.
    fn set_guardian(ref self: TState, guardian: ContractAddress);
}

/// Two-step ownership, as embedded by SY, YT and Market from OpenZeppelin's Ownable.
/// transfer_ownership only proposes a new owner, who takes over by calling accept_ownership.
#[starknet::interface]
pub trait IOwnableTwoStep<TState> {
    fn owner(self: @TState) -> ContractAddress;
    fn pending_owner(self: @TState) -> ContractAddress;
    fn accept_ownership(ref self: TState);
    fn transfer_ownership(ref self: TState, new_owner: ContractAddress);
    fn renounce_ownership(ref self: TState);
}

/// Called by the market on the swap caller between paying out and collecting.
#[starknet::interface]
pub trait IMarketSwapCallback<TState> {
    fn swap_callback(
        ref self: TState, pt_in: u256, pt_out: u256, sy_in: u256, sy_out: u256, data: Span<felt252>,
    );
}

/// Entry points for users, bound to one market. Token in is STRK or xSTRK; SY never stays with
/// the user: what is left over comes back as xSTRK.
#[starknet::interface]
pub trait IRouter<TState> {
    /// Token -> SY -> exactly `pt_out` PT. `pt_out` comes from an off-chain quote. SY the pool
    /// did not need comes back as xSTRK.
    fn buy_pt(
        ref self: TState,
        receiver: ContractAddress,
        token_in: ContractAddress,
        amount_in: u256,
        pt_out: u256,
    ) -> u256;
    /// PT -> SY -> xSTRK.
    fn sell_pt(
        ref self: TState, receiver: ContractAddress, pt_in: u256, min_xstrk_out: u256,
    ) -> u256;
    /// Token -> SY, then a flash swap: sell `yt_out` PT to the pool and mint PT + YT, keeping
    /// the YT. Returns YT minted (at least `yt_out`).
    fn buy_yt(
        ref self: TState,
        receiver: ContractAddress,
        token_in: ContractAddress,
        amount_in: u256,
        yt_out: u256,
    ) -> u256;
    /// Flash swap: buy `yt_in` PT from the pool, redeem PT + YT for SY, repay. Rest -> xSTRK.
    fn sell_yt(
        ref self: TState, receiver: ContractAddress, yt_in: u256, min_xstrk_out: u256,
    ) -> u256;
    /// Token -> SY, splits part into PT + YT in the pool's ratio and deposits. YT goes to the
    /// receiver. Returns LP.
    fn add_liquidity(
        ref self: TState,
        receiver: ContractAddress,
        token_in: ContractAddress,
        amount_in: u256,
        min_lp_out: u256,
    ) -> u256;
    /// LP -> SY + PT. SY -> xSTRK. Returns (xSTRK, PT).
    fn remove_liquidity(
        ref self: TState,
        receiver: ContractAddress,
        lp_in: u256,
        min_xstrk_out: u256,
        min_pt_out: u256,
    ) -> (u256, u256);
    fn market(self: @TState) -> ContractAddress;
}

/// Fixed-price PT offers paid in STRK.
#[starknet::interface]
pub trait IOfferBoard<TState> {
    /// Escrows `pt_amount` PT from the caller at `price` STRK per PT (below 1). Returns the id.
    fn list(ref self: TState, pt_amount: u256, price: u256) -> u64;
    /// Buys `pt_amount` PT from offer `id`; the STRK goes straight to the maker.
    /// Returns STRK paid.
    fn fill(ref self: TState, id: u64, pt_amount: u256, max_strk_in: u256) -> u256;
    /// Returns the unsold PT to the maker.
    fn cancel(ref self: TState, id: u64) -> u256;
    fn offer(self: @TState, id: u64) -> contracts::offer_board::Offer;
    fn offer_count(self: @TState) -> u64;
    /// Offers with ids in [start, end), in id order.
    fn offers(self: @TState, start: u64, end: u64) -> Array<contracts::offer_board::Offer>;
    fn pt(self: @TState) -> ContractAddress;
    fn strk(self: @TState) -> ContractAddress;
    fn expiry(self: @TState) -> u64;
}
