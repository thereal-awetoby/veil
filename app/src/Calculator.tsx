import { useMemo, useState, type ChangeEvent } from 'react';
import { NumberField, type ActionProps } from './Actions';
import { SIMULATED_APY, SLIPPAGE_BPS } from './config';
import {
  impliedApy,
  less,
  lockedApy,
  lpEarnings,
  ptForSy,
  ptToAsk,
  quoteBuyPt,
  roomToBuyYt,
  roomToLock,
  ytCost,
  ytForSy,
} from './lib/amm';
import { ONE, formatDate, formatFloat, formatPercent, formatRate, parseUnits, suggest, toFloat } from './lib/units';

const YEAR = 365 * 86400;

/** A round amount the pool locks at close to its own rate, so the first figures shown are ones to act on. */
function startAmount({ pool, state }: ActionProps): string {
  if (!pool || state.expired) return '100';
  try {
    const most = roomToLock(pool, state.index, state.rate, Math.floor(Date.now() / 1000), 0.87)?.strk ?? 0n;
    return String([100, 50, 20, 10, 5, 2].find((n) => BigInt(n) * ONE <= most) ?? 1);
  } catch {
    return '100';
  }
}

type Outcome = {
  id: 'lock' | 'hold' | 'lp' | 'yt';
  name: string;
  /** STRK at maturity, or null when the pool cannot take the amount. */
  due: number | null;
  note: string;
};

/**
 * What an amount of STRK turns into by maturity: locked at the pool's fixed rate, held as xSTRK,
 * supplied to the pool, or spent on YT. Only the lock does not depend on the xSTRK yield, which
 * the person picks.
 */
export function Calculator(p: ActionProps) {
  const { market, state, pool, floating } = p;
  const [typed, setTyped] = useState<string | null>(null);
  // Until something is typed, each market starts with an amount its pool can take.
  const start = useMemo(() => startAmount(p), [market.yt, pool === null]);
  const text = typed ?? start;
  // Null follows the default: what xSTRK earned last month when it grew, else an estimate.
  const [picked, setPicked] = useState<number | null>(null);
  const amount = parseUnits(text) ?? 0n;
  const at = Math.floor(Date.now() / 1000);
  const years = Math.max(0, market.expiry - at) / YEAR;
  const fallback = floating !== null && floating > 0 ? floating : SIMULATED_APY;
  const assumed = picked ?? fallback;
  const growth = Math.pow(1 + assumed, years) - 1;
  const kept = 1 - toFloat(state.feeRate);
  const strk = toFloat(amount);

  // Pool quotes for the amount: PT for a lock and YT for a YT buy, with the same limits the forms use.
  const quotes = useMemo(() => {
    if (!pool || amount === 0n || state.expired) return null;
    const at = Math.floor(Date.now() / 1000);
    const sy = (amount * ONE) / state.rate;
    const fits = (used: bigint) => used * 1000n >= sy * 999n;
    let lock: bigint | null = null;
    let yt: bigint | null = null;
    try {
      const pt = ptForSy(pool, state.index, at, sy);
      if (pt > 0n && fits(quoteBuyPt(pool, state.index, at, pt))) lock = ptToAsk(pt, market.expiry, at);
    } catch {
      lock = null;
    }
    try {
      const bought = ytForSy(pool, state.index, at, sy);
      if (bought > 0n && fits(ytCost(pool, state.index, at, bought))) yt = less(bought, SLIPPAGE_BPS.buyYt);
    } catch {
      yt = null;
    }
    return { lock, yt };
  }, [pool, amount, market.expiry, state.expired, state.rate, state.index]);

  const lockRate = quotes?.lock ? lockedApy(amount, quotes.lock, market.expiry, at) : null;
  const locks = lockRate !== null && lockRate > 0;
  const buys = !!quotes?.yt;
  // The amounts to suggest when this one is too large, as in the forms.
  const room = useMemo(() => {
    if (!pool || amount === 0n || state.expired) return { lock: null, yt: null };
    const at = Math.floor(Date.now() / 1000);
    const under = (most: () => bigint) => {
      try {
        const fits = suggest(most());
        return fits.value > 0n && fits.value < amount ? fits.text : null;
      } catch {
        return null;
      }
    };
    return {
      lock: locks ? null : under(() => roomToLock(pool, state.index, state.rate, at)?.strk ?? 0n),
      yt: buys ? null : under(() => (roomToBuyYt(pool, state.index, at) * state.rate) / ONE),
    };
  }, [pool, amount, state.expired, state.index, state.rate, locks, buys]);
  const lpRate = pool && !state.expired ? lpEarnings(pool, state.rate, at, assumed).total : null;
  const empty = amount === 0n;
  const tooLarge = (fits: string | null) =>
    empty ? 'Enter an amount' : `Too large for the pool now${fits ? `. Try ${fits} STRK or less` : ''}`;
  const outcomes: Outcome[] = [
    {
      id: 'lock',
      name: 'Lock the fixed rate',
      due: quotes?.lock && locks ? toFloat(quotes.lock) : null,
      note: locks ? `${formatRate(lockRate)} a year, fixed` : pool ? tooLarge(room.lock) : 'No pool yet',
    },
    { id: 'hold', name: 'Hold xSTRK', due: strk * (1 + growth), note: `${formatRate(assumed)} a year, if it holds` },
    {
      id: 'lp',
      name: 'Supply liquidity',
      due: lpRate !== null ? strk * Math.pow(1 + lpRate, years) : null,
      note: lpRate !== null ? `About ${formatRate(lpRate)} a year, before swap fees` : 'No pool yet',
    },
    {
      id: 'yt',
      name: 'Buy YT with it',
      due: quotes?.yt ? toFloat(quotes.yt) * growth * kept : null,
      note: quotes?.yt
        ? `Yield on ${Math.round(toFloat(quotes.yt)).toLocaleString('en-US')} STRK, after the ${formatPercent(state.feeRate)} fee`
        : pool
          ? tooLarge(room.yt)
          : 'No pool yet',
    },
  ];

  if (state.expired) return null;
  // Over a short time two decimals would show no gain at all.
  const gain = Math.max(...outcomes.slice(0, 2).map((o) => (o.due === null ? 0 : Math.abs(o.due - strk))));
  const digits = gain > 0 && gain < 0.05 ? 4 : 2;

  return (
    <section className="list calc" aria-label="At maturity">
      <h2 className="list-title">At maturity</h2>
      <p className="fine flush">What your STRK becomes by {formatDate(market.expiry)}. Rates are in STRK, not dollars.</p>
      <label className="box rate-box">
        <span className="box-line">
          <span>You put in</span>
        </span>
        <span className="box-entry">
          <NumberField label="You put in" text={text} setText={setTyped} />
          <span className="token-static">STRK</span>
        </span>
      </label>
      <div className="assume">
        <label className="box-line" htmlFor="assumed-yield">
          <span>xSTRK yield until then</span>
          <span className="assume-value num">{formatRate(assumed)} a year</span>
        </label>
        <input
          id="assumed-yield"
          className="slider"
          type="range"
          min={0}
          max={15}
          step={0.05}
          value={(assumed * 100).toFixed(2)}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setPicked(Number(e.target.value) / 100)}
        />
        <div className="chips">
          {floating !== null && (
            <button type="button" className="chip" onClick={() => setPicked(Math.max(0, floating))}>
              Last month{p.elsewhere && ` on ${p.elsewhere}`} {formatRate(Math.max(0, floating))}
            </button>
          )}
          {pool && (
            <button type="button" className="chip" onClick={() => setPicked(impliedApy(pool))}>
              Pool rate {formatRate(impliedApy(pool))}
            </button>
          )}
          {picked !== null && (
            <button type="button" className="chip" onClick={() => setPicked(null)}>
              Reset
            </button>
          )}
        </div>
      </div>
      <div className="outcomes" aria-live="polite">
        {outcomes.map((o) => (
          <div key={o.id} className="outcome">
            <div className="token-name">
              <span>{o.name}</span>
              <span className="faint">{o.note}</span>
            </div>
            <div className="outcome-value">
              <span className="num">{o.due === null ? '–' : `${formatFloat(o.due, digits)} STRK`}</span>
              {o.due !== null && strk > 0 && (
                <span className={o.due >= strk ? 'faint num' : 'loss num'}>
                  {o.due >= strk ? '+' : '−'}
                  {formatFloat(Math.abs(o.due - strk), digits)}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
      <p className="fine">
        {locks
          ? `Locking beats holding xSTRK if xSTRK yields less than ${formatRate(lockRate)} a year until maturity. `
          : ''}
        Only the lock is fixed. The others move with the xSTRK yield, and YT can return less than you paid.
      </p>
    </section>
  );
}
