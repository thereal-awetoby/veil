import type { Call } from 'starknet';
import { SLIPPAGE_BPS } from '../config';
import { less, quoteRemoveLiquidity, quoteSellPt, quoteSellYt, type PoolState } from './amm';
import { cancelCalls, loadOffers, type Offer } from './board';
import {
  claimCalls,
  loadBalances,
  loadMarketState,
  loadPoolState,
  redeemCalls,
  removeLiquidityCalls,
  sellPtCalls,
  sellYtCalls,
  syFromPy,
  toAddress,
  unwrapCalls,
  type Balances,
  type Market,
  type MarketState,
} from './chain';

/* Taking everything out of one market as xSTRK: the retired deployment, or a market that has matured. */

export type ExitPlan = {
  /** PT redeemed together with YT, or alone after maturity. */
  pairs: bigint;
  pairsOut: bigint;
  claim: bigint;
  sellPt: bigint;
  ptOut: bigint | null;
  sellYt: bigint;
  ytOut: bigint | null;
  /** xSTRK out in total. */
  total: bigint;
};

/**
 * Turning PT and YT into xSTRK: redeem as many PT + YT pairs as possible, claim the yield, then
 * sell what is left of either one to the pool. After redeeming pairs only one of the two is left,
 * so there is at most one trade and its quote holds.
 */
export function exitPlan(held: Balances, state: MarketState, pool: PoolState | null, at: number): ExitPlan {
  const expired = state.expired;
  const pairs = expired ? held.pt : held.pt < held.yt ? held.pt : held.yt;
  const extraPt = expired ? 0n : held.pt - pairs;
  const extraYt = expired ? 0n : held.yt - pairs;
  const tradable = pool !== null && !pool.paused && !expired;
  const quote = (f: () => bigint) => {
    try {
      const out = f();
      return out > 0n ? out : null;
    } catch {
      return null;
    }
  };
  const ptOut = tradable && extraPt > 0n ? quote(() => quoteSellPt(pool, state.index, at, extraPt)) : null;
  const ytOut = tradable && extraYt > 0n ? quote(() => quoteSellYt(pool, state.index, at, extraYt)) : null;
  const pairsOut = pairs > 0n ? syFromPy(pairs, state.index) : 0n;
  return {
    pairs,
    pairsOut,
    claim: held.claimable,
    sellPt: extraPt,
    ptOut,
    sellYt: extraYt,
    ytOut,
    total: pairsOut + held.claimable + (ptOut ?? 0n) + (ytOut ?? 0n),
  };
}

/** What an address still holds in a market. */
export type Left = {
  market: Market;
  held: Balances;
  /** Its own open PT offers there. */
  offers: Offer[];
  state: MarketState;
  /** Null for a pool nobody has liquidity in. */
  pool: PoolState | null;
};

/** Null when nothing is left. Needs a market with a pool. */
export async function loadLeft(market: Market, holder: string): Promise<Left | null> {
  const { pool: address, board } = market;
  if (!address) return null;
  const [held, offers] = await Promise.all([loadBalances(market, holder), board ? loadOffers(board) : Promise.resolve([])]);
  const mine = offers.filter((o) => o.maker === toAddress(holder));
  if (mine.length === 0 && held.lp + held.pt + held.yt + held.sy + held.claimable === 0n) return null;
  const [state, pool] = await Promise.all([loadMarketState(market), loadPoolState(address)]);
  return { market, held, offers: mine, state, pool: pool.totalLp > 0n ? pool : null };
}

export type LeavePlan = {
  /** PT that comes back from cancelled offers. */
  offered: bigint;
  /** What the LP withdraws for. */
  out: { sy: bigint; pt: bigint };
  exit: ExitPlan;
  /** xSTRK at the end, counting only the least that a sale may pay. */
  total: bigint;
};

/** Cancel offers, withdraw liquidity, redeem PT (with YT before maturity), claim, unwrap. */
export function planLeave({ held, offers, state, pool }: Left, at: number): LeavePlan {
  const offered = offers.reduce((sum, o) => sum + o.ptLeft, 0n);
  const out = pool && held.lp > 0n ? quoteRemoveLiquidity(pool, held.lp) : { sy: 0n, pt: 0n };
  // PT or YT without its pair is sold only when none of the pool's liquidity is being withdrawn:
  // the quote is for the pool as it is now.
  const exit = exitPlan({ ...held, pt: held.pt + offered + out.pt }, state, held.lp > 0n ? null : pool, at);
  const sold = less((exit.ptOut ?? 0n) + (exit.ytOut ?? 0n), SLIPPAGE_BPS.sell);
  return { offered, out, exit, total: out.sy + exit.pairsOut + exit.claim + sold + held.sy };
}

/** Everything out as xSTRK, to `holder`. Each step uses what the ones before it paid. */
export function leaveCalls({ market, held, offers }: Left, { out, exit }: LeavePlan, holder: string): Call[] {
  const { board } = market;
  const calls = board ? offers.flatMap((o) => cancelCalls(board, o)) : [];
  if (held.lp > 0n) calls.push(...removeLiquidityCalls(market, holder, held.lp, out.sy, out.pt));
  if (exit.pairs > 0n) calls.push(...redeemCalls(market, holder, exit.pairs, exit.pairsOut));
  if (exit.claim > 0n) calls.push(...claimCalls(market, holder, exit.claim));
  if (exit.ptOut !== null) calls.push(...sellPtCalls(market, holder, exit.sellPt, less(exit.ptOut, SLIPPAGE_BPS.sell)));
  if (exit.ytOut !== null) calls.push(...sellYtCalls(market, holder, exit.sellYt, less(exit.ytOut, SLIPPAGE_BPS.sell)));
  if (held.sy > 0n) calls.push(...unwrapCalls(market, holder, held.sy));
  return calls;
}
