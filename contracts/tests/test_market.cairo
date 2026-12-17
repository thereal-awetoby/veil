// Expected values come from an integer model of market_math (same rounding), run at index 1.0
// with the pool below seeded with 1000 SY and 1000 PT at START (90 days to expiry).
use contracts::interfaces::{
    IMarketDispatcher, IMarketDispatcherTrait, IMarketSafeDispatcher, IMarketSafeDispatcherTrait,
    IMarketSwapCallbackSafeDispatcher, IMarketSwapCallbackSafeDispatcherTrait, IRouterDispatcher,
    IRouterDispatcherTrait, IRouterSafeDispatcher, IRouterSafeDispatcherTrait,
};
use contracts::market_math::{exp, ln};
use contracts::math::ONE;
use snforge_std::{
    ContractClassTrait, DeclareResultTrait, declare, start_cheat_caller_address,
    stop_cheat_caller_address,
};
use starknet::ContractAddress;
use super::utils::{
    EXPIRY, Setup, alice, approve, assert_error, balance, bob, deploy, e18, give_xstrk, mint_py,
    owner, sy_deposit, treasury, warp,
};

/// 40.0
const SCALAR_ROOT: u256 = 40000000000000000000;
/// 1.016: about 6.6% a year over 90 days at a 50/50 pool.
const ANCHOR: u256 = 1016000000000000000;
/// 0.2% a year.
const LN_FEE: u256 = 2000000000000000;
const RESERVE_PERCENT: u256 = 50;

fn carol() -> ContractAddress {
    'carol'.try_into().unwrap()
}

fn dave() -> ContractAddress {
    'dave'.try_into().unwrap()
}

#[derive(Copy, Drop)]
struct Pool {
    s: Setup,
    market: ContractAddress,
    router: ContractAddress,
}

fn deploy_pool() -> Pool {
    let s = deploy();
    let mut args = array![];
    let name: ByteArray = "Veil LP xSTRK";
    let symbol: ByteArray = "VLP-xSTRK";
    name.serialize(ref args);
    symbol.serialize(ref args);
    s.pt.serialize(ref args);
    SCALAR_ROOT.serialize(ref args);
    ANCHOR.serialize(ref args);
    LN_FEE.serialize(ref args);
    RESERVE_PERCENT.serialize(ref args);
    treasury().serialize(ref args);
    owner().serialize(ref args);
    let (market, _) = declare("Market").unwrap().contract_class().deploy(@args).unwrap();

    let mut args = array![];
    market.serialize(ref args);
    let (router, _) = declare("Router").unwrap().contract_class().deploy(@args).unwrap();
    Pool { s, market, router }
}

/// Alice deposits 1000 SY and 1000 PT.
fn seeded() -> Pool {
    let p = deploy_pool();
    let s = p.s;
    let shares = give_xstrk(s, alice(), e18(2000));
    sy_deposit(s, alice(), s.vault, shares);
    mint_py(s, alice(), e18(1000));
    approve(s.sy, alice(), p.market, e18(1000));
    approve(s.pt, alice(), p.market, e18(1000));
    start_cheat_caller_address(p.market, alice());
    IMarketDispatcher { contract_address: p.market }
        .add_liquidity(alice(), e18(1000), e18(1000), 0);
    stop_cheat_caller_address(p.market);
    p
}

fn close(actual: u256, expected: u256, tolerance: u256) -> bool {
    if actual > expected {
        actual - expected <= tolerance
    } else {
        expected - actual <= tolerance
    }
}

/// SY cost of 10 PT in the seeded pool.
const COST_10_PT: u256 = 9848569853105694324;

/// Bob pays COST_10_PT + 0.001 xSTRK for exactly 10 PT.
fn bob_buys_10_pt(p: Pool) {
    let s = p.s;
    let paid = COST_10_PT + 1000000000000000;
    give_xstrk(s, bob(), paid);
    approve(s.vault, bob(), p.router, paid);
    start_cheat_caller_address(p.router, bob());
    IRouterDispatcher { contract_address: p.router }.buy_pt(bob(), s.vault, paid, e18(10));
    stop_cheat_caller_address(p.router);
}

#[test]
fn ln_and_exp_match_known_values() {
    assert_eq!(ln(2 * ONE).mag, 693147180559945309);
    assert(!ln(2 * ONE).neg, 'ln 2 sign');
    let half = ln(ONE / 2);
    assert_eq!(half.mag, 693147180559945309);
    assert(half.neg, 'ln half sign');
    assert_eq!(ln(ONE).mag, 0);
    assert_eq!(exp(ONE), 2718281828459045235);
    assert_eq!(exp(0), ONE);
}

#[test]
fn first_deposit_sets_the_rate() {
    let p = seeded();
    let state = IMarketDispatcher { contract_address: p.market }.read_state();
    assert_eq!(state.total_pt, e18(1000));
    assert_eq!(state.total_sy, e18(1000));
    assert_eq!(state.total_lp, e18(1000));
    assert_eq!(balance(p.market, alice()), e18(1000) - 1000);
    // ln(1.016) x 365 / 90
    assert(close(state.last_ln_implied_rate, 64375249356065604, 1000), 'implied rate');
}

#[test]
fn buy_pt_through_router() {
    let p = seeded();
    let s = p.s;
    let quote = IMarketDispatcher { contract_address: p.market }.preview_buy_pt(e18(10));
    assert(close(quote, COST_10_PT, 1000), 'quote');

    bob_buys_10_pt(p);
    assert_eq!(balance(s.pt, bob()), e18(10));
    assert_eq!(balance(s.vault, bob()), 0);
    assert_eq!(balance(s.sy, p.router), 0);
    let state = IMarketDispatcher { contract_address: p.market }.read_state();
    assert_eq!(state.total_pt, e18(990));
    // The 0.001 SY over the cost stays in the pool; half the fee goes to the treasury.
    assert(close(state.total_sy, 1009847142037310081394, 1000), 'total sy');
    assert(close(balance(s.sy, treasury()), 2427815795612930, 1000), 'treasury');
    assert(close(state.last_ln_implied_rate, 63886801864036872, 1000), 'rate after buy');
}

#[test]
#[feature("safe_dispatcher")]
fn buy_pt_reverts_when_paying_too_little() {
    let p = seeded();
    let s = p.s;
    let paid = COST_10_PT - 1000000000000000;
    give_xstrk(s, bob(), paid);
    approve(s.vault, bob(), p.router, paid);
    start_cheat_caller_address(p.router, bob());
    let result = IRouterSafeDispatcher { contract_address: p.router }
        .buy_pt(bob(), s.vault, paid, e18(10));
    stop_cheat_caller_address(p.router);
    assert_error(result, 'Market: slippage');
}

#[test]
fn sell_pt_through_router() {
    let p = seeded();
    let s = p.s;
    bob_buys_10_pt(p);
    approve(s.pt, bob(), p.router, e18(5));
    start_cheat_caller_address(p.router, bob());
    let out = IRouterDispatcher { contract_address: p.router }.sell_pt(bob(), e18(5), 0);
    stop_cheat_caller_address(p.router);
    assert(close(out, 4919127439387849042, 1000), 'xSTRK out');
    assert_eq!(balance(s.vault, bob()), out);
    assert_eq!(balance(s.pt, bob()), e18(5));
    assert_eq!(balance(s.sy, p.router), 0);
}

#[test]
#[feature("safe_dispatcher")]
fn sell_pt_respects_min_out() {
    let p = seeded();
    let s = p.s;
    bob_buys_10_pt(p);
    approve(s.pt, bob(), p.router, e18(5));
    start_cheat_caller_address(p.router, bob());
    let result = IRouterSafeDispatcher { contract_address: p.router }
        .sell_pt(bob(), e18(5), e18(5));
    stop_cheat_caller_address(p.router);
    assert_error(result, 'Router: slippage');
}

#[test]
fn swap_sy_for_exact_pt_directly() {
    let p = seeded();
    let s = p.s;
    let shares = give_xstrk(s, bob(), e18(20));
    sy_deposit(s, bob(), s.vault, shares);
    approve(s.sy, bob(), p.market, e18(20));
    start_cheat_caller_address(p.market, bob());
    let paid = IMarketDispatcher { contract_address: p.market }
        .swap_sy_for_exact_pt(bob(), e18(10), e18(20), array![].span());
    stop_cheat_caller_address(p.market);
    assert(close(paid, COST_10_PT, 1000), 'cost');
    assert_eq!(balance(s.sy, bob()), e18(20) - paid);
    assert_eq!(balance(s.pt, bob()), e18(10));
}

/// Carol spends 2 xSTRK on YT, then sells it all back.
#[test]
fn buy_and_sell_yt() {
    let p = seeded();
    let s = p.s;
    let yt_out: u256 = 113661873153543365836;
    give_xstrk(s, carol(), e18(2));
    approve(s.vault, carol(), p.router, e18(2));
    start_cheat_caller_address(p.router, carol());
    let minted = IRouterDispatcher { contract_address: p.router }
        .buy_yt(carol(), s.vault, e18(2), yt_out);
    stop_cheat_caller_address(p.router);

    assert(minted >= yt_out, 'YT minted');
    assert_eq!(balance(s.yt, carol()), minted);
    assert(balance(s.pt, carol()) <= 1, 'PT dust');
    // What the flash swap did not need comes back as xSTRK.
    assert(close(balance(s.vault, carol()), 215582476239911, 1000), 'refund');
    assert_eq!(balance(s.sy, p.router), 0);
    assert_eq!(balance(s.pt, p.router), 0);
    let state = IMarketDispatcher { contract_address: p.market }.read_state();
    assert_eq!(state.total_pt, e18(1000) + yt_out);

    let refund = balance(s.vault, carol());
    approve(s.yt, carol(), p.router, minted);
    start_cheat_caller_address(p.router, carol());
    let out = IRouterDispatcher { contract_address: p.router }.sell_yt(carol(), minted, 0);
    stop_cheat_caller_address(p.router);
    assert(close(out, 1733429396966461987, 100000), 'sell YT out');
    assert_eq!(balance(s.yt, carol()), 0);
    assert_eq!(balance(s.vault, carol()), refund + out);
    assert_eq!(balance(s.sy, p.router), 0);
    assert_eq!(balance(s.yt, p.router), 0);
}

#[test]
#[feature("safe_dispatcher")]
fn buy_yt_reverts_when_budget_is_short() {
    let p = seeded();
    let s = p.s;
    give_xstrk(s, carol(), e18(1));
    approve(s.vault, carol(), p.router, e18(1));
    start_cheat_caller_address(p.router, carol());
    let result = IRouterSafeDispatcher { contract_address: p.router }
        .buy_yt(carol(), s.vault, e18(1), 113661873153543365836);
    stop_cheat_caller_address(p.router);
    assert_error(result, 'Router: not enough SY');
}

#[test]
#[feature("safe_dispatcher")]
fn callback_only_from_the_market() {
    let p = seeded();
    start_cheat_caller_address(p.router, bob());
    let result = IMarketSwapCallbackSafeDispatcher { contract_address: p.router }
        .swap_callback(0, e18(1), 0, 0, array!['buy_yt'].span());
    stop_cheat_caller_address(p.router);
    assert_error(result, 'Router: caller is not market');
}

#[test]
fn add_liquidity_through_router() {
    let p = seeded();
    let s = p.s;
    give_xstrk(s, dave(), e18(10));
    approve(s.vault, dave(), p.router, e18(10));
    start_cheat_caller_address(p.router, dave());
    let lp = IRouterDispatcher { contract_address: p.router }
        .add_liquidity(dave(), s.vault, e18(10), 0);
    stop_cheat_caller_address(p.router);
    // 50/50 pool at index 1.0: 5 SY split into 5 PT + 5 YT, then 5 SY + 5 PT deposited.
    assert_eq!(lp, e18(5));
    assert_eq!(balance(p.market, dave()), e18(5));
    assert_eq!(balance(s.yt, dave()), e18(5));
    assert_eq!(balance(s.vault, dave()), 0);
    assert_eq!(balance(s.sy, p.router), 0);
    assert_eq!(balance(s.pt, p.router), 0);
}

#[test]
fn remove_liquidity_after_expiry() {
    let p = seeded();
    let s = p.s;
    warp(EXPIRY);
    let half = (e18(1000) - 1000) / 2;
    approve(p.market, alice(), p.router, half);
    start_cheat_caller_address(p.router, alice());
    let (xstrk_out, pt_out) = IRouterDispatcher { contract_address: p.router }
        .remove_liquidity(alice(), half, 0, 0);
    stop_cheat_caller_address(p.router);
    assert_eq!(xstrk_out, 499999999999999999500);
    assert_eq!(pt_out, 499999999999999999500);
    assert_eq!(balance(s.vault, alice()), xstrk_out);
    assert_eq!(balance(p.market, alice()), e18(1000) - 1000 - half);
}

#[test]
#[feature("safe_dispatcher")]
fn trading_closes_at_expiry() {
    let p = seeded();
    let s = p.s;
    let shares = give_xstrk(s, bob(), e18(20));
    sy_deposit(s, bob(), s.vault, shares);
    approve(s.sy, bob(), p.market, e18(20));
    warp(EXPIRY);
    start_cheat_caller_address(p.market, bob());
    let result = IMarketSafeDispatcher { contract_address: p.market }
        .swap_sy_for_exact_pt(bob(), e18(1), e18(20), array![].span());
    stop_cheat_caller_address(p.market);
    assert_error(result, 'Market: expired');
}
