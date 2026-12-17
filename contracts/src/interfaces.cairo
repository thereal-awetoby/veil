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
    fn set_supply_cap(ref self: TState, supply_cap: u256);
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
