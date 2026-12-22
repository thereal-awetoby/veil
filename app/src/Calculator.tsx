import { useMemo, useState, type ChangeEvent } from 'react';
import type { ActionProps } from './Actions';
import { SIMULATED_APY, SLIPPAGE_BPS } from './config';
import { impliedApy, less, lockedApy, lpEarnings, ptForSy, quoteBuyPt, roomToLock, ytCost, ytForSy } from './lib/amm';
import { ONE, formatDate, formatPercent, formatRate, parseUnits, suggest, toFloat } from './lib/units';

const YEAR = 365 * 86400;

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
  const { market, state, pool, pace } = p;
  const [text, setText] = useState('100');
  // Null follows the default: last month's xSTRK pace when it grew, else the research estimate.
  const [picked, setPicked] = useState<number | null>(null);
  const amount = parseUnits(text) ?? 0n;
  const at = Math.floor(Date.now() / 1000);
  const years = Math.max(0, market.expiry - at) / YEAR;
  const fallback = pace !== null && pace > 0 ? pace : SIMULATED_APY;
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
      if (pt > 0n && fits(quoteBuyPt(pool, state.index, at, pt))) lock = less(pt, SLIPPAGE_BPS.buyPt);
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
  }, [pool, amount, state.expired, state.rate, state.index]);

  const lockRate = quotes?.lock ? lockedApy(amount, quotes.lock, market.expiry, at) : null;
  const locks = lockRate !== null && lockRate > 0;
  // The amount to suggest when this one is too large to lock, as in the Lock form.
  const room = useMemo(() => {
    if (!pool || amount === 0n || state.expired || locks) return null;
    try {
      const most = roomToLock(pool, state.index, state.rate, Math.floor(Date.now() / 1000), SLIPPAGE_BPS.buyPt);
      const lockable = suggest(most?.strk ?? 0n);
      return lockable.value > 0n && lockable.value < amount ? lockable.text : null;
    } catch {
      return null;
    }
  }, [pool, amount, state.expired, state.index, state.rate, locks]);
  const lpRate = pool && !state.expired ? lpEarnings(pool, state.rate, at, assumed).total : null;
  const empty = amount === 0n;
  const tooLarge = empty ? 'Enter an amount' : 'Too large for the pool now';
  const outcomes: Outcome[] = [
    {
      id: 'lock',
      name: 'Lock the fixed rate',
      due: quotes?.lock && locks ? toFloat(quotes.lock) : null,
      note: locks ? `${formatRate(lockRate)} a year, fixed` : room ? `Too large for the pool now. Try ${room} STRK or less` : pool ? tooLarge : 'No pool yet',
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
        ? `Yield on ${toFloat(quotes.yt).toFixed(0)} STRK, after the ${formatPercent(state.feeRate)} fee`
        : pool
          ? tooLarge
          : 'No pool yet',
    },
  ];

  if (state.expired) return null;

  return (
    <section className="list calc" aria-label="At maturity">
      <h2 className="list-title">At maturity</h2>
      <p className="fine flush">What your STRK becomes by {formatDate(market.expiry)}. Rates are in STRK, not dollars.</p>
      <label className="box rate-box">
        <span className="box-line">
          <span>You put in</span>
        </span>
        <span className="box-entry">
          <input
            className="amount"
            aria-label="You put in"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            value={text}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setText(e.target.value)}
          />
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
          {pace !== null && (
            <button type="button" className="chip" onClick={() => setPicked(Math.max(0, pace))}>
              Last month {formatRate(Math.max(0, pace))}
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
              <span className="num">{o.due === null ? '–' : `${o.due.toFixed(2)} STRK`}</span>
              {o.due !== null && strk > 0 && (
                <span className={o.due >= strk ? 'faint num' : 'loss num'}>
                  {o.due >= strk ? '+' : '−'}
                  {Math.abs(o.due - strk).toFixed(2)}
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
