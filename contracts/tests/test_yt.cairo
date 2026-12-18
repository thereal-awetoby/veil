// Expected values are computed with the same integer maths (round down at each step).
use contracts::interfaces::{
    IYTDispatcher, IYTDispatcherTrait, IYTSafeDispatcher, IYTSafeDispatcherTrait,
};
use contracts::math::ONE;
use snforge_std::{start_cheat_caller_address, stop_cheat_caller_address};
use super::utils::{
    EXPIRY, alice, approve, assert_error, assert_reverts, balance, bob, deploy, e18, give_xstrk,
    hand_over_to_bob, open_position, owner, redeem_py, set_rate, sy_deposit, transfer, treasury,
    warp,
};

const RATE_1_1: u256 = 1100000000000000000;
const RATE_1_2: u256 = 1200000000000000000;
const RATE_1_21: u256 = 1210000000000000000;
const RATE_1_25: u256 = 1250000000000000000;

#[test]
fn mint_at_rate_one() {
    let s = deploy();
    let amount_py = open_position(s, alice(), e18(100));

    assert_eq!(amount_py, e18(100));
    assert_eq!(balance(s.pt, alice()), e18(100));
    assert_eq!(balance(s.yt, alice()), e18(100));
    assert_eq!(balance(s.sy, s.yt), e18(100));
    assert_eq!(IYTDispatcher { contract_address: s.yt }.py_index_stored(), ONE);
}

#[test]
fn mint_uses_the_current_index() {
    let s = deploy();
    set_rate(s, RATE_1_25);
    // 125 STRK -> 100 xSTRK -> 100 SY -> 125 PT and 125 YT
    let amount_py = open_position(s, alice(), e18(125));

    assert_eq!(amount_py, e18(125));
    assert_eq!(balance(s.pt, alice()), e18(125));
    assert_eq!(balance(s.sy, s.yt), e18(100));
}

#[test]
fn interest_accrues_to_yt_holder() {
    let s = deploy();
    open_position(s, alice(), e18(100));
    set_rate(s, RATE_1_1);

    let yt = IYTDispatcher { contract_address: s.yt };
    // gross 100 * 0.1 / 1.1 = 9.0909.. SY, minus 5% fee
    assert_eq!(yt.claimable_interest(alice()), 8636363636363636364);

    // Anyone can trigger the payout; it goes to the holder.
    start_cheat_caller_address(s.yt, bob());
    let paid = yt.redeem_due_interest(alice());
    stop_cheat_caller_address(s.yt);

    assert_eq!(paid, 8636363636363636364);
    assert_eq!(balance(s.sy, alice()), 8636363636363636364);
    assert_eq!(balance(s.sy, treasury()), 454545454545454545);
    assert_eq!(yt.claimable_interest(alice()), 0);
}

#[test]
fn yt_transfer_moves_future_interest() {
    let s = deploy();
    open_position(s, alice(), e18(100));
    set_rate(s, RATE_1_1);
    transfer(s.yt, alice(), bob(), e18(50));
    set_rate(s, RATE_1_21);

    let yt = IYTDispatcher { contract_address: s.yt };
    assert_eq!(yt.claimable_interest(alice()), 12561983471074380165);
    assert_eq!(yt.claimable_interest(bob()), 3925619834710743801);
}

#[test]
fn redeem_before_expiry_burns_pt_and_yt() {
    let s = deploy();
    open_position(s, alice(), e18(100));
    set_rate(s, RATE_1_25);

    // 100 STRK of value at 1.25 STRK per SY
    let amount_sy = redeem_py(s, alice(), e18(100));
    assert_eq!(amount_sy, e18(80));
    assert_eq!(balance(s.pt, alice()), 0);
    assert_eq!(balance(s.yt, alice()), 0);

    // The YT burn settled 20 SY of interest; 5% goes to the treasury.
    let yt = IYTDispatcher { contract_address: s.yt };
    assert_eq!(yt.claimable_interest(alice()), e18(19));
    assert_eq!(yt.redeem_due_interest(alice()), e18(19));
    assert_eq!(balance(s.sy, alice()), e18(99));
    assert_eq!(balance(s.sy, treasury()), e18(1));
    assert_eq!(balance(s.sy, s.yt), 0);
}

#[test]
fn after_expiry_pt_alone_redeems_and_late_yield_goes_to_treasury() {
    let s = deploy();
    open_position(s, alice(), e18(100));
    transfer(s.yt, alice(), bob(), e18(100));
    set_rate(s, RATE_1_1);

    warp(EXPIRY + 1);
    let yt = IYTDispatcher { contract_address: s.yt };
    assert_eq!(yt.py_index_current(), RATE_1_1);
    assert_eq!(yt.first_py_index(), RATE_1_1);
    set_rate(s, RATE_1_2);

    // Alice holds PT only. She gets 100 STRK of value at 1.2.
    let amount_sy = redeem_py(s, alice(), e18(100));
    assert_eq!(amount_sy, 83333333333333333333);
    // Yield from 1.1 to 1.2 on that PT's backing goes to the treasury.
    assert_eq!(yt.treasury_interest(), 7575757575757575757);

    // Bob's YT interest stops at the first post-expiry index (1.1).
    assert_eq!(yt.redeem_due_interest(bob()), 8636363636363636364);
    assert_eq!(yt.redeem_treasury_interest(), 7575757575757575757);
    assert_eq!(balance(s.sy, treasury()), 8030303030303030302);
    // 1 wei of rounding dust stays in the contract.
    assert_eq!(balance(s.sy, s.yt), 1);
}

#[test]
fn index_never_goes_down() {
    let s = deploy();
    set_rate(s, RATE_1_1);
    let amount_py = open_position(s, alice(), e18(110));
    assert_eq!(amount_py, e18(110));

    set_rate(s, ONE);
    let yt = IYTDispatcher { contract_address: s.yt };
    assert_eq!(yt.py_index_current(), RATE_1_1);
    assert_eq!(redeem_py(s, alice(), e18(110)), e18(100));
}

#[test]
#[feature("safe_dispatcher")]
fn cannot_mint_after_expiry() {
    let s = deploy();
    give_xstrk(s, alice(), e18(10));
    sy_deposit(s, alice(), s.vault, e18(10));
    approve(s.sy, alice(), s.yt, e18(10));
    warp(EXPIRY);

    start_cheat_caller_address(s.yt, alice());
    let result = IYTSafeDispatcher { contract_address: s.yt }.mint_py(alice(), alice(), e18(10));
    stop_cheat_caller_address(s.yt);
    assert_error(result, 'YT: expired');
}

#[test]
#[feature("safe_dispatcher")]
fn redeem_before_expiry_needs_yt() {
    let s = deploy();
    open_position(s, alice(), e18(100));
    transfer(s.yt, alice(), bob(), e18(100));

    start_cheat_caller_address(s.yt, alice());
    let result = IYTSafeDispatcher { contract_address: s.yt }.redeem_py(alice(), e18(100));
    stop_cheat_caller_address(s.yt);
    assert_reverts(result);
}

#[test]
#[feature("safe_dispatcher")]
fn fee_rate_is_owner_only_and_capped() {
    let s = deploy();
    let yt = IYTSafeDispatcher { contract_address: s.yt };

    start_cheat_caller_address(s.yt, alice());
    assert_reverts(yt.set_interest_fee_rate(0));
    stop_cheat_caller_address(s.yt);

    start_cheat_caller_address(s.yt, owner());
    assert_error(yt.set_interest_fee_rate(250000000000000000), 'YT: fee too high');
    yt.set_interest_fee_rate(100000000000000000).unwrap();
    stop_cheat_caller_address(s.yt);

    assert_eq!(IYTDispatcher { contract_address: s.yt }.interest_fee_rate(), 100000000000000000);
}

#[test]
#[feature("safe_dispatcher")]
fn ownership_moves_in_two_steps() {
    let s = deploy();
    hand_over_to_bob(s.yt);
    let safe = IYTSafeDispatcher { contract_address: s.yt };
    start_cheat_caller_address(s.yt, owner());
    assert_error(safe.set_interest_fee_rate(0), 'Caller is not the owner');
    stop_cheat_caller_address(s.yt);
    start_cheat_caller_address(s.yt, bob());
    safe.set_interest_fee_rate(0).unwrap();
    stop_cheat_caller_address(s.yt);
    assert_eq!(IYTDispatcher { contract_address: s.yt }.interest_fee_rate(), 0);
}
