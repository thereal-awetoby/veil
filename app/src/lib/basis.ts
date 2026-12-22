import type { Entry } from './history';

/* What a position cost, worked out from the holder's own history. */

/** PT or YT bought in one go: how much, the STRK it cost, and when. */
export type Lot = { amount: bigint; cost: bigint; time: number };

export type Basis = {
  /** Bought with STRK or xSTRK. */
  lots: Lot[];
  /** Held without a price of its own: from a split, withdrawn liquidity or another address. */
  unpriced: bigint;
  /** Yield claimed on it so far, in STRK. Only YT has any. */
  claimed: bigint;
};

const sum = (values: bigint[]) => values.reduce((total, v) => total + v, 0n);

export const boughtIn = (b: Basis) => sum(b.lots.map((l) => l.amount));
export const costOf = (b: Basis) => sum(b.lots.map((l) => l.cost));

/**
 * Follows the PT or the YT of one market through the history, which comes newest first. What
 * leaves is taken from every lot alike.
 */
export function basisOf(entries: Entry[], market: string, token: 'pt' | 'yt'): Basis {
  const basis: Basis = { lots: [], unpriced: 0n, claimed: 0n };
  const other = token === 'pt' ? 'yt' : 'pt';
  for (const { time, moves } of [...entries].reverse()) {
    const move = moves.find((m) => m.market === market);
    if (!move) continue;
    if (token === 'yt') basis.claimed += move.claimed;
    const change = move[token];
    if (change > 0n) {
      // Paid for on its own, so the price is known. A split or a deposit pays for both tokens at once.
      if (move.paid > 0n && move[other] <= 0n && move.lp <= 0n) basis.lots.push({ amount: change, cost: move.paid, time });
      else basis.unpriced += change;
    } else if (change < 0n) {
      const before = boughtIn(basis) + basis.unpriced;
      const left = before + change;
      if (left <= 0n) {
        basis.lots = [];
        basis.unpriced = 0n;
        basis.claimed = 0n;
        continue;
      }
      const share = (v: bigint) => (v * left) / before;
      basis.lots = basis.lots.map((l) => ({ ...l, amount: share(l.amount), cost: share(l.cost) }));
      basis.unpriced = share(basis.unpriced);
      basis.claimed = share(basis.claimed);
    }
  }
  return basis;
}

const YEAR = 365 * 86400;

/** The one yearly rate that turns what every lot cost into what it pays at its maturity. Null when there is nothing to go by. */
export function lockedRate(lots: (Lot & { expiry: number })[]): number | null {
  const parts = lots
    .filter((l) => l.cost > 0n && l.amount > 0n && l.time < l.expiry)
    .map((l) => ({ cost: Number(l.cost), due: Number(l.amount), years: (l.expiry - l.time) / YEAR }));
  if (parts.length === 0) return null;
  const short = (rate: number) => parts.reduce((total, p) => total + p.cost * Math.pow(1 + rate, p.years) - p.due, 0);
  let lo = -0.99;
  let hi = 100;
  if (short(lo) > 0 || short(hi) < 0) return null;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (short(mid) < 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
