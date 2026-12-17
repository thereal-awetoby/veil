use contracts::interfaces::{
    IPTDispatcher, IPTDispatcherTrait, IPTSafeDispatcher, IPTSafeDispatcherTrait,
};
use snforge_std::{start_cheat_caller_address, stop_cheat_caller_address};
use super::utils::{EXPIRY, alice, assert_error, deploy, e18, warp};

#[test]
fn pt_points_to_its_market() {
    let s = deploy();
    let pt = IPTDispatcher { contract_address: s.pt };
    assert(pt.yt() == s.yt, 'wrong yt');
    assert(pt.sy() == s.sy, 'wrong sy');
    assert_eq!(pt.expiry(), EXPIRY);
    assert(!pt.is_expired(), 'expired too early');
    warp(EXPIRY);
    assert(pt.is_expired(), 'not expired');
}

#[test]
#[feature("safe_dispatcher")]
fn only_yt_mints_and_burns() {
    let s = deploy();
    start_cheat_caller_address(s.pt, alice());
    let pt = IPTSafeDispatcher { contract_address: s.pt };
    assert_error(pt.mint_by_yt(alice(), e18(1)), 'PT: caller is not YT');
    assert_error(pt.burn_by_yt(alice(), e18(1)), 'PT: caller is not YT');
    stop_cheat_caller_address(s.pt);
}
