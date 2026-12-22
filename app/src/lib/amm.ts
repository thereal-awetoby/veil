/**
 * The PT/SY market's maths, step for step as contracts/src/market_math.cairo (Pendle V2's
 * curve), with the same integer rounding. Quotes made here match the contract until the pool,
 * the index or the time moves.
 */

import { LOCK_SLIPPAGE } from '../config';

const ONE = 10n ** 18n;
const ONE_36 = 10n ** 36n;
const LN2_36 = 693147180559945309417232121458176568n;
const SQRT2_36 = 1414213562373095048801688724209698079n;
const HALF_SQRT2_36 = 707106781186547524400844362104849039n;
const YEAR = 31536000n;
const MAX_PROPORTION = 960000000000000000n;
const MAX_EXP_INPUT = 40n * ONE;

export type PoolState = {
  totalPt: bigint;
  totalSy: bigint;
  totalLp: bigint;
  lastLnImpliedRate: bigint;
  scalarRoot: bigint;
  lnFeeRateRoot: bigint;
  reserveFeePercent: bigint;
  expiry: number;
  /** The owner has paused swaps and new liquidity. Withdrawing liquidity still works. */
  paused: boolean;
};

/** Division truncating toward zero, as the contract's signed maths does. */
function tdiv(a: bigint, b: bigint): bigint {
  return a / b;
}

export function ln(x: bigint): bigint {
  if (x <= 0n) throw new Error('ln of zero');
  let m = x * ONE;
  let k = 0n;
  while (m >= SQRT2_36) {
    m /= 2n;
    k += 1n;
  }
  while (m < HALF_SQRT2_36) {
    m *= 2n;
    k -= 1n;
  }
  const negative = m < ONE_36;
  const z = negative ? ((ONE_36 - m) * ONE_36) / (m + ONE_36) : ((m - ONE_36) * ONE_36) / (m + ONE_36);
  const z2 = (z * z) / ONE_36;
  let sum = z;
  let term = z;
  for (let n = 1n; ; n += 1n) {
    term = (term * z2) / ONE_36;
    if (term === 0n) break;
    sum += term / (2n * n + 1n);
  }
  const total = k * LN2_36 + (negative ? -2n * sum : 2n * sum);
  return tdiv(total, ONE);
}

export function exp(x: bigint): bigint {
  if (x < 0n || x > MAX_EXP_INPUT) throw new Error('exp input out of range');
  const x36 = x * ONE;
  const k = x36 / LN2_36;
  const r = x36 - k * LN2_36;
  let sum = ONE_36;
  let term = ONE_36;
  for (let n = 1n; ; n += 1n) {
    term = (term * r) / ONE_36 / n;
    if (term === 0n) break;
    sum += term;
  }
  return (sum * 2n ** k) / ONE;
}

const syToAsset = (index: bigint, sy: bigint) => (sy * index) / ONE;
const assetToSy = (index: bigint, asset: bigint) => (asset * ONE) / index;
const assetToSyUp = (index: bigint, asset: bigint) => (asset * ONE + index - 1n) / index;

function logProportion(p: bigint): bigint {
  if (p >= ONE) throw new Error('Market: proportion is one');
  return ln((p * ONE) / (ONE - p));
}

function curveRate(p: bigint, rateScalar: bigint, anchor: bigint): bigint {
  const rate = tdiv(logProportion(p) * ONE, rateScalar) + anchor;
  if (rate < ONE) throw new Error('Market: rate below one');
  return rate;
}

function rateFromLn(lnRate: bigint, t: bigint): bigint {
  return exp((lnRate * t) / YEAR);
}

type Pre = { t: bigint; rateScalar: bigint; totalAsset: bigint; anchor: bigint; feeRate: bigint };

function preCompute(s: PoolState, index: bigint, now: number): Pre {
  if (now >= s.expiry) throw new Error('Market: expired');
  const t = BigInt(s.expiry - now);
  const rateScalar = (s.scalarRoot * YEAR) / t;
  const totalAsset = syToAsset(index, s.totalSy);
  if (s.totalPt === 0n || totalAsset === 0n) throw new Error('Market: no liquidity');
  const newRate = rateFromLn(s.lastLnImpliedRate, t);
  const p = (s.totalPt * ONE) / (s.totalPt + totalAsset);
  const anchor = newRate - tdiv(logProportion(p) * ONE, rateScalar);
  return { t, rateScalar, totalAsset, anchor, feeRate: rateFromLn(s.lnFeeRateRoot, t) };
}

/** SY to the trader for `netPt` PT to the trader (positive buys PT). Negative means paid. */
function calcTrade(s: PoolState, c: Pre, index: bigint, netPt: bigint): bigint {
  if (netPt > 0n && s.totalPt <= netPt) throw new Error('Market: not enough PT');
  const p = ((s.totalPt - netPt) * ONE) / (s.totalPt + c.totalAsset);
  if (p > MAX_PROPORTION) throw new Error('Market: proportion too high');
  const rate = curveRate(p, c.rateScalar, c.anchor);
  const preAsset = -tdiv(netPt * ONE, rate);
  let fee: bigint;
  if (netPt > 0n) {
    if ((rate * ONE) / c.feeRate < ONE) throw new Error('Market: rate below one');
    fee = (-preAsset * (c.feeRate - ONE)) / ONE;
  } else {
    fee = (preAsset * (c.feeRate - ONE)) / c.feeRate;
  }
  const toAccount = preAsset - fee;
  return toAccount < 0n ? -assetToSyUp(index, -toAccount) : assetToSy(index, toAccount);
}

/** SY received for selling `ptIn` PT. */
export function quoteSellPt(s: PoolState, index: bigint, now: number, ptIn: bigint): bigint {
  return calcTrade(s, preCompute(s, index, now), index, -ptIn);
}

/** SY cost of buying `ptOut` PT. */
export function quoteBuyPt(s: PoolState, index: bigint, now: number, ptOut: bigint): bigint {
  return -calcTrade(s, preCompute(s, index, now), index, ptOut);
}

/** Largest amount for which `fits` holds, by bisection. `fits` is monotone and true at 0. */
function largest(fits: (x: bigint) => boolean, upper: bigint): bigint {
  let lo = 0n;
  let hi = upper;
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n;
    let ok = false;
    try {
      ok = fits(mid);
    } catch {
      ok = false;
    }
    if (ok) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Most PT that `sy` SY buys. */
export function ptForSy(s: PoolState, index: bigint, now: number, sy: bigint): bigint {
  return largest((pt) => quoteBuyPt(s, index, now, pt) <= sy, s.totalPt);
}

/** Rate a very small lock gets: the pool's rate after fees, before size moves it. `rate` is STRK per xSTRK. */
export function smallLockApy(s: PoolState, index: bigint, rate: bigint, now: number): number {
  const years = Math.max(1, s.expiry - now) / Number(YEAR);
  // PT is paid for at the index. When the xSTRK rate is under its high, the same PT costs less STRK.
  const cheaper = Math.log(Number(index) / Number(rate)) / years;
  return Math.exp(Number(s.lastLnImpliedRate - s.lnFeeRateRoot) / 1e18 + cheaper) - 1;
}

/** The least that is kept back from a PT quote. PT gains this much in under an hour, even near maturity. */
const LEAST_MARGIN = 0.000005;

/** The share of a PT quote that is asked for, 18 decimals. */
function askedShare(expiry: number, now: number): bigint {
  const years = Math.max(0, expiry - now) / Number(YEAR);
  return ONE - BigInt(Math.round(Math.max(LEAST_MARGIN, LOCK_SLIPPAGE * years) * 1e18));
}

/** PT to ask for when the pool quotes `pt`: a little less, so the trade still fits if the price moves first. */
export function ptToAsk(pt: bigint, expiry: number, now: number): bigint {
  return (pt * askedShare(expiry, now)) / ONE;
}

export type LockQuote = {
  /** PT to ask for. Each pays 1 STRK at maturity. */
  due: bigint;
  /** The yearly rate that gives on all of the STRK paid. */
  apy: number;
  /* Yearly rates that add up: the pool's rate is what is locked plus these three. */
  pool: number;
  /** What the size of the lock moves the price by. */
  size: number;
  fee: number;
  /** Kept back in case the price moves first. What the pool does not need comes back as xSTRK. */
  held: number;
};

/** What `sy` SY locks. Null when the pool cannot take all of it, or gives nothing for it. */
export function quoteLock(s: PoolState, index: bigint, rate: bigint, now: number, sy: bigint): LockQuote | null {
  if (sy <= 0n) return null;
  try {
    const pt = ptForSy(s, index, now, sy);
    // The pool stops selling PT near its limit. Past that, most of the deposit would come back.
    if (pt === 0n || quoteBuyPt(s, index, now, pt) * 1000n < sy * 999n) return null;
    const strk = (sy * rate) / ONE;
    const due = ptToAsk(pt, s.expiry, now);
    const apy = lockedApy(strk, due, s.expiry, now);
    // Near its limit the pool sells PT for about 1 STRK, which locks nothing.
    if (!(apy > 0)) return null;
    const pool = impliedApy(s);
    const small = smallLockApy(s, index, rate, now);
    const traded = lockedApy(strk, pt, s.expiry, now);
    return { due, apy, pool, size: small - traded, fee: pool - small, held: traded - apy };
  } catch {
    return null;
  }
}

/** STRK to lock now for `due` STRK at maturity. Null when the pool does not have that much PT. */
export function strkToLock(s: PoolState, index: bigint, rate: bigint, now: number, due: bigint): bigint | null {
  if (due <= 0n) return null;
  try {
    const pt = (due * ONE) / askedShare(s.expiry, now) + 1n;
    return (quoteBuyPt(s, index, now, pt) * rate) / ONE + 1n;
  } catch {
    return null;
  }
}

/** The most STRK the pool locks at `apy` a year or better, with the margin that the forms keep back. */
export function roomAt(s: PoolState, index: bigint, rate: bigint, now: number, apy: number): bigint {
  const cost = (pt: bigint) => (quoteBuyPt(s, index, now, pt) * rate) / ONE;
  const pt = largest((x) => lockedApy(cost(x), ptToAsk(x, s.expiry, now), s.expiry, now) >= apy, s.totalPt);
  return pt > 0n ? cost(pt) : 0n;
}

/**
 * The most STRK the pool still locks at `share` of the rate of a very small lock or better, and
 * that rate. Null when it cannot lock any.
 */
export function roomToLock(
  s: PoolState,
  index: bigint,
  rate: bigint,
  now: number,
  share = 0.5,
): { strk: bigint; apy: number } | null {
  const apy = smallLockApy(s, index, rate, now) * share;
  if (!(apy > 0)) return null;
  const strk = roomAt(s, index, rate, now, apy);
  return strk > 0n ? { strk, apy } : null;
}

/**
 * When selling early starts to give back `paid`, if the pool's rate stays where it is: something
 * that sells for `sells` now and pays `due` at `expiry` gains at one steady rate until then. Unix
 * seconds, `now` when it already does, or null when only maturity pays that much.
 */
export function breaksEvenAt(paid: number, sells: number, due: number, expiry: number, now: number): number | null {
  if (sells >= paid) return now;
  if (!(sells > 0) || paid >= due) return null;
  return now + ((expiry - now) * Math.log(paid / sells)) / Math.log(due / sells);
}

/** SY needed to buy `yt` YT through the router: mint cost minus what the PT sells for. */
export function ytCost(s: PoolState, index: bigint, now: number, yt: bigint): bigint {
  return (yt * ONE + index - 1n) / index - quoteSellPt(s, index, now, yt);
}

/** Most YT that `sy` SY buys. */
export function ytForSy(s: PoolState, index: bigint, now: number, sy: bigint): bigint {
  return largest((yt) => ytCost(s, index, now, yt) <= sy, s.totalPt * 4n + 1n);
}

/** SY received for selling `yt` YT through the router. */
export function quoteSellYt(s: PoolState, index: bigint, now: number, yt: bigint): bigint {
  return (yt * ONE) / index - quoteBuyPt(s, index, now, yt);
}

/** What `pt` PT and `yt` YT are worth in SY at the pool's current price, before fees and size. */
export function fairSy(s: PoolState, index: bigint, now: number, pt: bigint, yt: bigint): bigint {
  const t = BigInt(Math.max(1, s.expiry - now));
  const price = ONE_36 / rateFromLn(s.lastLnImpliedRate, t);
  return assetToSy(index, (pt * price + yt * (ONE - price)) / ONE);
}

/** Most PT the pool buys for 95% of its current price or better. */
export function roomToSellPt(s: PoolState, index: bigint, now: number): bigint {
  const fits = (pt: bigint) => quoteSellPt(s, index, now, pt) * 100n >= fairSy(s, index, now, pt, 0n) * 95n;
  return largest(fits, s.totalPt + syToAsset(index, s.totalSy));
}

/** Most YT the pool buys for half its current price or better. YT costs little, so size moves it far more. */
export function roomToSellYt(s: PoolState, index: bigint, now: number): bigint {
  return largest((yt) => quoteSellYt(s, index, now, yt) * 2n >= fairSy(s, index, now, 0n, yt), s.totalPt);
}

/** Most SY the pool takes for YT at one and a half times its current price or less. */
export function roomToBuyYt(s: PoolState, index: bigint, now: number): bigint {
  const yt = largest(
    (x) => ytCost(s, index, now, x) * 2n <= fairSy(s, index, now, 0n, x) * 3n,
    s.totalPt * 4n + 1n,
  );
  return yt > 0n ? ytCost(s, index, now, yt) : 0n;
}

/** The pool's fixed rate as an APY fraction, e.g. 0.065. */
export function impliedApy(s: PoolState): number {
  return lnRateToApy(s.lastLnImpliedRate);
}

/** A yearly ln implied rate (18 decimals) as a yearly rate, e.g. ln(1.065) -> 0.065. */
export function lnRateToApy(lnRate: bigint): number {
  return Number(exp(lnRate) - ONE) / 1e18;
}

/** STRK per PT now, before fees and price impact. */
export function ptPrice(s: PoolState, now: number): number {
  const t = BigInt(Math.max(1, s.expiry - now));
  return 1e18 / Number(rateFromLn(s.lastLnImpliedRate, t));
}

/** Annual rate earned by turning `strkIn` into `ptOut` PT held to `expiry`. */
export function lockedApy(strkIn: bigint, ptOut: bigint, expiry: number, now: number): number {
  if (strkIn === 0n || ptOut === 0n) return 0;
  const years = Math.max(1, expiry - now) / Number(YEAR);
  return Math.pow(Number((ptOut * 10n ** 9n) / strkIn) / 1e9, 1 / years) - 1;
}

/**
 * Yearly xSTRK yield at which `yt` YT bought for `strkIn` STRK earn their cost back by `expiry`,
 * after the fee on yield. Each YT earns the yield on 1 STRK.
 */
export function ytBreakEven(strkIn: bigint, yt: bigint, feeRate: bigint, expiry: number, now: number): number {
  const kept = (yt * (ONE - feeRate)) / ONE;
  if (strkIn === 0n || kept === 0n) return 0;
  const years = Math.max(1, expiry - now) / Number(YEAR);
  return Math.pow(1 + Number((strkIn * 10n ** 9n) / kept) / 1e9, 1 / years) - 1;
}

/** LP minted by the router's add_liquidity for `sy` SY: split into PT, then deposit. */
export function quoteAddLiquidity(s: PoolState, index: bigint, sy: bigint): { lp: bigint; yt: bigint } {
  if (s.totalLp === 0n) return { lp: 0n, yt: 0n };
  const totalAsset = syToAsset(index, s.totalSy);
  const split = (sy * s.totalPt) / (s.totalPt + totalAsset);
  const pt = syToAsset(index, split);
  const byPt = (pt * s.totalLp) / s.totalPt;
  const bySy = ((sy - split) * s.totalLp) / s.totalSy;
  return { lp: byPt < bySy ? byPt : bySy, yt: pt };
}

export function quoteRemoveLiquidity(s: PoolState, lp: bigint): { sy: bigint; pt: bigint } {
  if (s.totalLp === 0n) return { sy: 0n, pt: 0n };
  return { sy: (lp * s.totalSy) / s.totalLp, pt: (lp * s.totalPt) / s.totalLp };
}

export type LpEarnings = {
  /** Share of the pool's value held as SY (xSTRK), 0 to 1. The rest is PT. */
  syShare: number;
  /** Yearly rate from xSTRK yield on the SY part, counted over the whole pool. */
  fromYield: number;
  /** Yearly rate from the PT part rising to 1 STRK at maturity, counted over the whole pool. */
  fromFixed: number;
  total: number;
};

/**
 * What the pool's holdings earn a year before swap fees, if rates stay where they are: the SY
 * part earns `xstrkApy`, and the PT part earns the pool's fixed rate. `rate` is STRK per xSTRK.
 */
export function lpEarnings(s: PoolState, rate: bigint, now: number, xstrkApy: number): LpEarnings {
  const syValue = Number((s.totalSy * rate) / ONE) / 1e18;
  const ptValue = (Number(s.totalPt) / 1e18) * ptPrice(s, now);
  const value = syValue + ptValue;
  if (!(value > 0)) return { syShare: 0, fromYield: 0, fromFixed: 0, total: 0 };
  const syShare = syValue / value;
  const fromYield = syShare * xstrkApy;
  const fromFixed = (1 - syShare) * impliedApy(s);
  return { syShare, fromYield, fromFixed, total: fromYield + fromFixed };
}

/** Takes `bps` basis points off an amount, for slippage limits. */
export function less(amount: bigint, bps: bigint): bigint {
  return (amount * (10000n - bps)) / 10000n;
}
