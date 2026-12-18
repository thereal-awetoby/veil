use contracts::interfaces::{
    IERC20Dispatcher, IERC20DispatcherTrait, IERC4626Dispatcher, IERC4626DispatcherTrait,
    IOwnableTwoStepDispatcher, IOwnableTwoStepDispatcherTrait, IOwnableTwoStepSafeDispatcher,
    IOwnableTwoStepSafeDispatcherTrait, ISYDispatcher, ISYDispatcherTrait, IYTDispatcher,
    IYTDispatcherTrait,
};
use contracts::math::ONE;
use contracts::mocks::{
    IMockERC20Dispatcher, IMockERC20DispatcherTrait, IMockVaultDispatcher,
    IMockVaultDispatcherTrait,
};
use core::num::traits::Zero;
use snforge_std::{
    ContractClassTrait, DeclareResultTrait, declare, start_cheat_block_timestamp_global,
    start_cheat_caller_address, stop_cheat_caller_address,
};
use starknet::ContractAddress;

pub const START: u64 = 1000000;
/// START + 90 days.
pub const EXPIRY: u64 = 8776000;
/// 5% of YT interest.
pub const FEE_RATE: u256 = 50000000000000000;
/// 1,000,000 SY.
pub const CAP: u256 = 1000000000000000000000000;

pub fn owner() -> ContractAddress {
    'owner'.try_into().unwrap()
}

pub fn alice() -> ContractAddress {
    'alice'.try_into().unwrap()
}

pub fn bob() -> ContractAddress {
    'bob'.try_into().unwrap()
}

pub fn treasury() -> ContractAddress {
    'treasury'.try_into().unwrap()
}

pub fn e18(n: u256) -> u256 {
    n * ONE
}

#[derive(Copy, Drop)]
pub struct Setup {
    pub strk: ContractAddress,
    pub vault: ContractAddress,
    pub sy: ContractAddress,
    pub yt: ContractAddress,
    pub pt: ContractAddress,
}

/// Mock STRK, mock xSTRK vault at rate 1.0, SY, and a YT/PT pair expiring at EXPIRY.
pub fn deploy() -> Setup {
    start_cheat_block_timestamp_global(START);

    let mut args = array![];
    let name: ByteArray = "Starknet Token";
    let symbol: ByteArray = "STRK";
    name.serialize(ref args);
    symbol.serialize(ref args);
    let (strk, _) = declare("MockERC20").unwrap().contract_class().deploy(@args).unwrap();

    let mut args = array![];
    strk.serialize(ref args);
    owner().serialize(ref args);
    let (vault, _) = declare("MockVault").unwrap().contract_class().deploy(@args).unwrap();

    let mut args = array![];
    let name: ByteArray = "SY xSTRK";
    let symbol: ByteArray = "SY-xSTRK";
    name.serialize(ref args);
    symbol.serialize(ref args);
    vault.serialize(ref args);
    owner().serialize(ref args);
    CAP.serialize(ref args);
    let (sy, _) = declare("SY").unwrap().contract_class().deploy(@args).unwrap();

    let pt_class = declare("PT").unwrap().contract_class();
    let mut args = array![];
    let yt_name: ByteArray = "YT xSTRK";
    let yt_symbol: ByteArray = "YT-xSTRK";
    let pt_name: ByteArray = "PT xSTRK";
    let pt_symbol: ByteArray = "PT-xSTRK";
    yt_name.serialize(ref args);
    yt_symbol.serialize(ref args);
    pt_name.serialize(ref args);
    pt_symbol.serialize(ref args);
    (*pt_class.class_hash).serialize(ref args);
    sy.serialize(ref args);
    EXPIRY.serialize(ref args);
    treasury().serialize(ref args);
    FEE_RATE.serialize(ref args);
    owner().serialize(ref args);
    let (yt, _) = declare("YT").unwrap().contract_class().deploy(@args).unwrap();

    let pt = IYTDispatcher { contract_address: yt }.pt();
    Setup { strk, vault, sy, yt, pt }
}

pub fn warp(timestamp: u64) {
    start_cheat_block_timestamp_global(timestamp);
}

pub fn balance(token: ContractAddress, account: ContractAddress) -> u256 {
    IERC20Dispatcher { contract_address: token }.balance_of(account)
}

pub fn approve(
    token: ContractAddress, holder: ContractAddress, spender: ContractAddress, amount: u256,
) {
    start_cheat_caller_address(token, holder);
    IERC20Dispatcher { contract_address: token }.approve(spender, amount);
    stop_cheat_caller_address(token);
}

pub fn transfer(token: ContractAddress, from: ContractAddress, to: ContractAddress, amount: u256) {
    start_cheat_caller_address(token, from);
    IERC20Dispatcher { contract_address: token }.transfer(to, amount);
    stop_cheat_caller_address(token);
}

pub fn set_rate(s: Setup, rate: u256) {
    start_cheat_caller_address(s.vault, owner());
    IMockVaultDispatcher { contract_address: s.vault }.set_rate(rate);
    stop_cheat_caller_address(s.vault);
}

pub fn mint_strk(s: Setup, to: ContractAddress, amount: u256) {
    IMockERC20Dispatcher { contract_address: s.strk }.mint(to, amount);
}

/// Stakes `strk_amount` STRK in the vault for `user`. Returns xSTRK received.
pub fn give_xstrk(s: Setup, user: ContractAddress, strk_amount: u256) -> u256 {
    mint_strk(s, user, strk_amount);
    approve(s.strk, user, s.vault, strk_amount);
    start_cheat_caller_address(s.vault, user);
    let shares = IERC4626Dispatcher { contract_address: s.vault }.deposit(strk_amount, user);
    stop_cheat_caller_address(s.vault);
    shares
}

pub fn sy_deposit(s: Setup, user: ContractAddress, token_in: ContractAddress, amount: u256) -> u256 {
    approve(token_in, user, s.sy, amount);
    start_cheat_caller_address(s.sy, user);
    let shares = ISYDispatcher { contract_address: s.sy }.deposit(user, token_in, amount, 0);
    stop_cheat_caller_address(s.sy);
    shares
}

pub fn mint_py(s: Setup, user: ContractAddress, amount_sy: u256) -> u256 {
    approve(s.sy, user, s.yt, amount_sy);
    start_cheat_caller_address(s.yt, user);
    let amount_py = IYTDispatcher { contract_address: s.yt }.mint_py(user, user, amount_sy);
    stop_cheat_caller_address(s.yt);
    amount_py
}

/// STRK -> xSTRK -> SY -> PT + YT for `user`. Returns PT (= YT) minted.
pub fn open_position(s: Setup, user: ContractAddress, strk_amount: u256) -> u256 {
    let shares = give_xstrk(s, user, strk_amount);
    let amount_sy = sy_deposit(s, user, s.vault, shares);
    mint_py(s, user, amount_sy)
}

pub fn redeem_py(s: Setup, user: ContractAddress, amount_py: u256) -> u256 {
    start_cheat_caller_address(s.yt, user);
    let amount_sy = IYTDispatcher { contract_address: s.yt }.redeem_py(user, amount_py);
    stop_cheat_caller_address(s.yt);
    amount_sy
}

/// Fails unless `result` is a revert whose first panic word is `expected`.
pub fn assert_error<T, +Drop<T>>(result: Result<T, Array<felt252>>, expected: felt252) {
    match result {
        Result::Ok(_) => core::panic_with_felt252('expected a revert'),
        Result::Err(data) => assert(*data.at(0) == expected, *data.at(0)),
    }
}

pub fn assert_reverts<T, +Drop<T>>(result: Result<T, Array<felt252>>) {
    assert(result.is_err(), 'expected a revert');
}

/// The owner proposes bob, alice cannot accept, bob accepts, and the old owner is out.
/// Until bob accepts, the owner keeps control.
#[feature("safe_dispatcher")]
pub fn hand_over_to_bob(target: ContractAddress) {
    let own = IOwnableTwoStepDispatcher { contract_address: target };
    let safe = IOwnableTwoStepSafeDispatcher { contract_address: target };

    start_cheat_caller_address(target, alice());
    assert_error(safe.transfer_ownership(alice()), 'Caller is not the owner');
    stop_cheat_caller_address(target);

    start_cheat_caller_address(target, owner());
    own.transfer_ownership(bob());
    stop_cheat_caller_address(target);
    assert(own.owner() == owner(), 'moved before accept');
    assert(own.pending_owner() == bob(), 'pending owner');

    start_cheat_caller_address(target, alice());
    assert_error(safe.accept_ownership(), 'Caller is not the pending owner');
    stop_cheat_caller_address(target);

    start_cheat_caller_address(target, bob());
    own.accept_ownership();
    stop_cheat_caller_address(target);
    assert(own.owner() == bob(), 'new owner');
    assert(own.pending_owner().is_zero(), 'pending left');

    start_cheat_caller_address(target, owner());
    assert_error(safe.transfer_ownership(owner()), 'Caller is not the owner');
    stop_cheat_caller_address(target);
}
