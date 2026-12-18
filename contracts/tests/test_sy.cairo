use contracts::interfaces::{
    ISYDispatcher, ISYDispatcherTrait, ISYSafeDispatcher, ISYSafeDispatcherTrait,
};
use contracts::math::ONE;
use snforge_std::{start_cheat_caller_address, stop_cheat_caller_address};
use super::utils::{
    alice, approve, assert_error, assert_reverts, balance, bob, deploy, e18, give_xstrk,
    hand_over_to_bob, mint_strk, owner, set_rate, sy_deposit,
};

#[test]
fn deposit_xstrk_is_one_to_one() {
    let s = deploy();
    let shares = give_xstrk(s, alice(), e18(100));
    assert_eq!(shares, e18(100));

    let out = sy_deposit(s, alice(), s.vault, e18(100));
    assert_eq!(out, e18(100));
    assert_eq!(balance(s.sy, alice()), e18(100));
    assert_eq!(balance(s.vault, s.sy), e18(100));
}

#[test]
fn deposit_strk_stakes_through_the_vault() {
    let s = deploy();
    set_rate(s, 1250000000000000000);
    mint_strk(s, alice(), e18(125));
    assert_eq!(ISYDispatcher { contract_address: s.sy }.preview_deposit(s.strk, e18(125)), e18(100));

    let out = sy_deposit(s, alice(), s.strk, e18(125));
    assert_eq!(out, e18(100));
    assert_eq!(balance(s.sy, alice()), e18(100));
    assert_eq!(balance(s.vault, s.sy), e18(100));
    assert_eq!(balance(s.strk, s.vault), e18(125));
}

#[test]
fn exchange_rate_follows_the_vault() {
    let s = deploy();
    let sy = ISYDispatcher { contract_address: s.sy };
    assert_eq!(sy.exchange_rate(), ONE);
    set_rate(s, 1065000000000000000);
    assert_eq!(sy.exchange_rate(), 1065000000000000000);
    assert(sy.asset() == s.strk, 'wrong asset');
    assert(sy.yield_token() == s.vault, 'wrong yield token');
}

#[test]
fn redeem_returns_xstrk() {
    let s = deploy();
    give_xstrk(s, alice(), e18(100));
    sy_deposit(s, alice(), s.vault, e18(100));

    start_cheat_caller_address(s.sy, alice());
    let out = ISYDispatcher { contract_address: s.sy }.redeem(bob(), e18(40), s.vault, e18(40));
    stop_cheat_caller_address(s.sy);

    assert_eq!(out, e18(40));
    assert_eq!(balance(s.sy, alice()), e18(60));
    assert_eq!(balance(s.vault, bob()), e18(40));
}

#[test]
#[feature("safe_dispatcher")]
fn deposit_over_cap_fails() {
    let s = deploy();
    start_cheat_caller_address(s.sy, owner());
    ISYDispatcher { contract_address: s.sy }.set_supply_cap(e18(50));
    stop_cheat_caller_address(s.sy);

    give_xstrk(s, alice(), e18(51));
    approve(s.vault, alice(), s.sy, e18(51));
    start_cheat_caller_address(s.sy, alice());
    let result = ISYSafeDispatcher { contract_address: s.sy }.deposit(alice(), s.vault, e18(51), 0);
    stop_cheat_caller_address(s.sy);
    assert_error(result, 'SY: cap exceeded');

    give_xstrk(s, bob(), e18(50));
    assert_eq!(sy_deposit(s, bob(), s.vault, e18(50)), e18(50));
}

#[test]
#[feature("safe_dispatcher")]
fn rejects_other_tokens_and_slippage() {
    let s = deploy();
    give_xstrk(s, alice(), e18(10));
    approve(s.vault, alice(), s.sy, e18(10));
    start_cheat_caller_address(s.sy, alice());
    let sy = ISYSafeDispatcher { contract_address: s.sy };
    assert_error(sy.deposit(alice(), s.sy, e18(1), 0), 'SY: invalid token in');
    assert_error(sy.deposit(alice(), s.vault, e18(10), e18(11)), 'SY: slippage');
    assert_error(sy.redeem(alice(), e18(1), s.strk, 0), 'SY: invalid token out');
    stop_cheat_caller_address(s.sy);
}

#[test]
#[feature("safe_dispatcher")]
fn only_owner_sets_cap() {
    let s = deploy();
    start_cheat_caller_address(s.sy, alice());
    assert_reverts(ISYSafeDispatcher { contract_address: s.sy }.set_supply_cap(0));
    stop_cheat_caller_address(s.sy);
}

#[test]
#[feature("safe_dispatcher")]
fn guardian_can_only_lower_the_cap() {
    let s = deploy();
    let sy = ISYDispatcher { contract_address: s.sy };
    let safe = ISYSafeDispatcher { contract_address: s.sy };

    // No guardian at first, and only the owner names one.
    start_cheat_caller_address(s.sy, alice());
    assert_error(safe.set_supply_cap(e18(10)), 'SY: not owner or guardian');
    assert_error(safe.set_guardian(alice()), 'Caller is not the owner');
    stop_cheat_caller_address(s.sy);
    start_cheat_caller_address(s.sy, owner());
    sy.set_guardian(alice());
    stop_cheat_caller_address(s.sy);
    assert(sy.guardian() == alice(), 'guardian');

    start_cheat_caller_address(s.sy, alice());
    sy.set_supply_cap(e18(10));
    assert_error(safe.set_supply_cap(e18(11)), 'SY: only owner raises cap');
    stop_cheat_caller_address(s.sy);
    assert_eq!(sy.supply_cap(), e18(10));

    // Deposits stop at the lower cap. Redeeming still works.
    give_xstrk(s, bob(), e18(12));
    assert_eq!(sy_deposit(s, bob(), s.vault, e18(10)), e18(10));
    approve(s.vault, bob(), s.sy, e18(2));
    start_cheat_caller_address(s.sy, bob());
    assert_error(safe.deposit(bob(), s.vault, e18(2), 0), 'SY: cap exceeded');
    sy.redeem(bob(), e18(4), s.vault, 0);
    stop_cheat_caller_address(s.sy);
    assert_eq!(balance(s.vault, bob()), e18(6));

    // Only the owner raises it again.
    start_cheat_caller_address(s.sy, owner());
    sy.set_supply_cap(e18(100));
    stop_cheat_caller_address(s.sy);
    assert_eq!(sy.supply_cap(), e18(100));
}

#[test]
#[feature("safe_dispatcher")]
fn ownership_moves_in_two_steps() {
    let s = deploy();
    hand_over_to_bob(s.sy);
    let safe = ISYSafeDispatcher { contract_address: s.sy };
    start_cheat_caller_address(s.sy, owner());
    assert_error(safe.set_supply_cap(0), 'SY: not owner or guardian');
    stop_cheat_caller_address(s.sy);
    start_cheat_caller_address(s.sy, bob());
    ISYDispatcher { contract_address: s.sy }.set_supply_cap(0);
    stop_cheat_caller_address(s.sy);
    assert_eq!(ISYDispatcher { contract_address: s.sy }.supply_cap(), 0);
}
