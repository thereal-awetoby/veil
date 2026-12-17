// SPDX-License-Identifier: GPL-3.0-or-later
//! PT/SY market maths, following the curve and fee rules of Pendle V2's MarketMathCore.
//! Amounts and rates are 18-decimal fixed point. Signed values are a magnitude and a sign,
//! and signed division truncates toward zero.
//!
//! Exchange rate (asset per PT) = ln(p / (1 - p)) / rate_scalar + rate_anchor, where p is the
//! PT share of the pool. rate_scalar = scalar_root x year / time to expiry. The anchor is reset
//! before each trade so the pre-trade rate equals the last implied rate.

use contracts::math::{ONE, asset_to_sy, sy_to_asset};

pub const IMPLIED_RATE_TIME: u256 = 31536000;
pub const MAX_PROPORTION: u256 = 960000000000000000;
pub const MINIMUM_LIQUIDITY: u256 = 1000;
/// exp() accepts up to 40.0.
pub const MAX_EXP_INPUT: u256 = 40000000000000000000;

const ONE_36: u256 = 1000000000000000000000000000000000000;
const LN2_36: u256 = 693147180559945309417232121458176568;
const SQRT2_36: u256 = 1414213562373095048801688724209698079;
const HALF_SQRT2_36: u256 = 707106781186547524400844362104849039;

#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct Signed {
    pub mag: u256,
    pub neg: bool,
}

pub fn pos(mag: u256) -> Signed {
    Signed { mag, neg: false }
}

pub fn neg(mag: u256) -> Signed {
    Signed { mag, neg: mag != 0 }
}

pub fn negate(a: Signed) -> Signed {
    Signed { mag: a.mag, neg: !a.neg && a.mag != 0 }
}

pub fn add(a: Signed, b: Signed) -> Signed {
    if a.neg == b.neg {
        let mag = a.mag + b.mag;
        return Signed { mag, neg: a.neg && mag != 0 };
    }
    if a.mag >= b.mag {
        let mag = a.mag - b.mag;
        Signed { mag, neg: a.neg && mag != 0 }
    } else {
        Signed { mag: b.mag - a.mag, neg: b.neg }
    }
}

pub fn sub(a: Signed, b: Signed) -> Signed {
    add(a, negate(b))
}

/// a * b / c for positive b and c, truncating toward zero.
pub fn mul_div(a: Signed, b: u256, c: u256) -> Signed {
    let mag = a.mag * b / c;
    Signed { mag, neg: a.neg && mag != 0 }
}

pub fn to_u256(a: Signed) -> u256 {
    assert(!a.neg, 'Math: negative value');
    a.mag
}

/// Natural log of an 18-decimal value. Works at 36 decimals inside: the input is scaled into
/// [1/sqrt 2, sqrt 2) by powers of two, then ln(m) = 2 atanh((m - 1) / (m + 1)).
pub fn ln(x: u256) -> Signed {
    assert(x > 0, 'Math: ln of zero');
    let mut m = x * ONE;
    let mut halvings: u256 = 0;
    let mut doublings: u256 = 0;
    while m >= SQRT2_36 {
        m = m / 2;
        halvings += 1;
    }
    while m < HALF_SQRT2_36 {
        m = m * 2;
        doublings += 1;
    }
    let (z, z_neg) = if m >= ONE_36 {
        ((m - ONE_36) * ONE_36 / (m + ONE_36), false)
    } else {
        ((ONE_36 - m) * ONE_36 / (m + ONE_36), true)
    };
    let z2 = z * z / ONE_36;
    let mut sum = z;
    let mut term = z;
    let mut n: u256 = 1;
    loop {
        term = term * z2 / ONE_36;
        if term == 0 {
            break;
        }
        sum += term / (2 * n + 1);
        n += 1;
    }
    let series = Signed { mag: 2 * sum, neg: z_neg && sum != 0 };
    let powers = add(pos(halvings * LN2_36), neg(doublings * LN2_36));
    let total = add(powers, series);
    let mag = total.mag / ONE;
    Signed { mag, neg: total.neg && mag != 0 }
}

/// e^x for an 18-decimal x in [0, 40]. x = k ln 2 + r with r in [0, ln 2), then a Taylor
/// series for e^r at 36 decimals.
pub fn exp(x: u256) -> u256 {
    assert(x <= MAX_EXP_INPUT, 'Math: exp input too big');
    let x36 = x * ONE;
    let k = x36 / LN2_36;
    let r = x36 - k * LN2_36;
    let mut sum = ONE_36;
    let mut term = ONE_36;
    let mut n: u256 = 1;
    loop {
        term = term * r / ONE_36 / n;
        if term == 0 {
            break;
        }
        sum += term;
        n += 1;
    }
    let mut i: u256 = 0;
    while i < k {
        sum = sum * 2;
        i += 1;
    }
    sum / ONE
}

/// Asset to SY, rounding up.
pub fn asset_to_sy_up(index: u256, amount_asset: u256) -> u256 {
    (amount_asset * ONE + index - 1) / index
}

#[derive(Copy, Drop, Serde, PartialEq, Debug)]
pub struct MarketState {
    pub total_pt: u256,
    pub total_sy: u256,
    pub total_lp: u256,
    /// ln(1 + implied APY), 18 decimals.
    pub last_ln_implied_rate: u256,
    pub scalar_root: u256,
    pub ln_fee_rate_root: u256,
    /// Share of swap fees sent to the treasury, in percent.
    pub reserve_fee_percent: u256,
    pub expiry: u64,
}

#[derive(Copy, Drop, Debug)]
pub struct PreCompute {
    pub time_to_expiry: u256,
    pub rate_scalar: u256,
    pub total_asset: u256,
    pub rate_anchor: Signed,
    pub fee_rate: u256,
}

#[derive(Copy, Drop, Debug)]
pub struct Trade {
    /// SY to the trader: positive when selling PT, negative (paid) when buying PT.
    pub net_sy_to_account: Signed,
    pub net_sy_fee: u256,
    pub net_sy_to_reserve: u256,
}

/// ln(p / (1 - p)).
pub fn log_proportion(proportion: u256) -> Signed {
    assert(proportion < ONE, 'Market: proportion is one');
    ln(proportion * ONE / (ONE - proportion))
}

pub fn get_rate_scalar(scalar_root: u256, time_to_expiry: u256) -> u256 {
    let rate_scalar = scalar_root * IMPLIED_RATE_TIME / time_to_expiry;
    assert(rate_scalar > 0, 'Market: zero rate scalar');
    rate_scalar
}

/// Exchange rate (asset per PT) for a log implied rate over `time_to_expiry` seconds.
pub fn rate_from_ln(ln_rate: u256, time_to_expiry: u256) -> u256 {
    exp(ln_rate * time_to_expiry / IMPLIED_RATE_TIME)
}

fn curve_rate(proportion: u256, rate_scalar: u256, rate_anchor: Signed) -> u256 {
    let rate = add(mul_div(log_proportion(proportion), ONE, rate_scalar), rate_anchor);
    assert(!rate.neg && rate.mag >= ONE, 'Market: rate below one');
    rate.mag
}

pub fn get_rate_anchor(
    total_pt: u256,
    last_ln_implied_rate: u256,
    total_asset: u256,
    rate_scalar: u256,
    time_to_expiry: u256,
) -> Signed {
    let new_rate = rate_from_ln(last_ln_implied_rate, time_to_expiry);
    assert(new_rate >= ONE, 'Market: rate below one');
    let proportion = total_pt * ONE / (total_pt + total_asset);
    sub(pos(new_rate), mul_div(log_proportion(proportion), ONE, rate_scalar))
}

pub fn get_ln_implied_rate(
    total_pt: u256,
    total_asset: u256,
    rate_scalar: u256,
    rate_anchor: Signed,
    time_to_expiry: u256,
) -> u256 {
    let proportion = total_pt * ONE / (total_pt + total_asset);
    let rate = curve_rate(proportion, rate_scalar, rate_anchor);
    ln(rate).mag * IMPLIED_RATE_TIME / time_to_expiry
}

pub fn pre_compute(state: MarketState, index: u256, now: u64) -> PreCompute {
    assert(now < state.expiry, 'Market: expired');
    let time_to_expiry: u256 = (state.expiry - now).into();
    let rate_scalar = get_rate_scalar(state.scalar_root, time_to_expiry);
    let total_asset = sy_to_asset(index, state.total_sy);
    assert(state.total_pt > 0 && total_asset > 0, 'Market: no liquidity');
    let rate_anchor = get_rate_anchor(
        state.total_pt, state.last_ln_implied_rate, total_asset, rate_scalar, time_to_expiry,
    );
    let fee_rate = rate_from_ln(state.ln_fee_rate_root, time_to_expiry);
    PreCompute { time_to_expiry, rate_scalar, total_asset, rate_anchor, fee_rate }
}

/// SY flows for a trade of `net_pt_to_account` PT (positive buys PT from the pool).
pub fn calc_trade(
    state: MarketState, comp: PreCompute, index: u256, net_pt_to_account: Signed,
) -> Trade {
    assert(net_pt_to_account.mag > 0, 'Market: zero amount');
    let buying = !net_pt_to_account.neg;
    if buying {
        assert(state.total_pt > net_pt_to_account.mag, 'Market: not enough PT');
    }
    let numerator = to_u256(sub(pos(state.total_pt), net_pt_to_account));
    let proportion = numerator * ONE / (state.total_pt + comp.total_asset);
    assert(proportion <= MAX_PROPORTION, 'Market: proportion too high');
    let pre_fee_rate = curve_rate(proportion, comp.rate_scalar, comp.rate_anchor);

    // Asset to the trader before fees: -(PT / rate).
    let pre_fee_asset = negate(mul_div(net_pt_to_account, ONE, pre_fee_rate));
    let fee_rate = comp.fee_rate;
    if buying {
        assert(pre_fee_rate * ONE / fee_rate >= ONE, 'Market: rate below one');
    }
    let fee = if buying {
        pre_fee_asset.mag * (fee_rate - ONE) / ONE
    } else {
        pre_fee_asset.mag * (fee_rate - ONE) / fee_rate
    };
    let reserve_asset = fee * state.reserve_fee_percent / 100;
    let asset_to_account = sub(pre_fee_asset, pos(fee));
    let net_sy_to_account = if asset_to_account.neg {
        neg(asset_to_sy_up(index, asset_to_account.mag))
    } else {
        pos(asset_to_sy(index, asset_to_account.mag))
    };
    Trade {
        net_sy_to_account,
        net_sy_fee: asset_to_sy(index, fee),
        net_sy_to_reserve: asset_to_sy(index, reserve_asset),
    }
}

/// Market state after a trade. `net_sy_to_account` is what actually moved, which can exceed
/// the quoted cost when a buyer pays a fixed SY amount.
pub fn apply_trade(
    state: MarketState,
    comp: PreCompute,
    index: u256,
    net_pt_to_account: Signed,
    net_sy_to_account: Signed,
    net_sy_to_reserve: u256,
) -> MarketState {
    let total_pt = to_u256(sub(pos(state.total_pt), net_pt_to_account));
    let outflow = add(net_sy_to_account, pos(net_sy_to_reserve));
    let total_sy = to_u256(sub(pos(state.total_sy), outflow));
    let last_ln_implied_rate = get_ln_implied_rate(
        total_pt, sy_to_asset(index, total_sy), comp.rate_scalar, comp.rate_anchor, comp.time_to_expiry,
    );
    assert(last_ln_implied_rate != 0, 'Market: zero implied rate');
    MarketState {
        total_pt,
        total_sy,
        total_lp: state.total_lp,
        last_ln_implied_rate,
        scalar_root: state.scalar_root,
        ln_fee_rate_root: state.ln_fee_rate_root,
        reserve_fee_percent: state.reserve_fee_percent,
        expiry: state.expiry,
    }
}

/// Implied rate set by the first deposit, from the market's initial anchor.
pub fn initial_ln_implied_rate(
    state: MarketState, index: u256, initial_anchor: u256, now: u64,
) -> u256 {
    assert(now < state.expiry, 'Market: expired');
    let time_to_expiry: u256 = (state.expiry - now).into();
    let rate_scalar = get_rate_scalar(state.scalar_root, time_to_expiry);
    get_ln_implied_rate(
        state.total_pt,
        sy_to_asset(index, state.total_sy),
        rate_scalar,
        pos(initial_anchor),
        time_to_expiry,
    )
}

/// LP minted for a deposit: (to the dead address, to the depositor, SY used, PT used).
pub fn add_liquidity_amounts(
    state: MarketState, sy_desired: u256, pt_desired: u256,
) -> (u256, u256, u256, u256) {
    assert(sy_desired > 0 && pt_desired > 0, 'Market: zero amount');
    if state.total_lp == 0 {
        let root: u256 = sqrt(sy_desired * pt_desired);
        assert(root > MINIMUM_LIQUIDITY, 'Market: deposit too small');
        return (MINIMUM_LIQUIDITY, root - MINIMUM_LIQUIDITY, sy_desired, pt_desired);
    }
    let lp_by_pt = pt_desired * state.total_lp / state.total_pt;
    let lp_by_sy = sy_desired * state.total_lp / state.total_sy;
    if lp_by_pt < lp_by_sy {
        assert(lp_by_pt > 0, 'Market: zero LP');
        let sy_used = (state.total_sy * lp_by_pt + state.total_lp - 1) / state.total_lp;
        (0, lp_by_pt, sy_used, pt_desired)
    } else {
        assert(lp_by_sy > 0, 'Market: zero LP');
        let pt_used = (state.total_pt * lp_by_sy + state.total_lp - 1) / state.total_lp;
        (0, lp_by_sy, sy_desired, pt_used)
    }
}

/// Integer square root, rounding down.
pub fn sqrt(x: u256) -> u256 {
    if x == 0 {
        return 0;
    }
    let mut y = x;
    let mut z = (x + 1) / 2;
    while z < y {
        y = z;
        z = (x / z + z) / 2;
    }
    y
}
