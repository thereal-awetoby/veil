import { useDeferredValue, useEffect, useMemo, useState, type ChangeEvent } from 'react';
import { NumberField, type ActionProps } from './Actions';
import { Chart } from './Chart';
import { SIMULATED_APY, SLIPPAGE_BPS } from './config';
import {
  breaksEvenAt,
  impliedApy,
  less,
  lockedApy,
  lpEarnings,
  ptToAsk,
  quoteBuyPt,
  quoteLock,
  roomAt,
  roomToBuyYt,
  roomToLock,
  smallLockApy,
  strkToLock,
  ytCost,
  ytForSy,
  type PoolState,
} from './lib/amm';
import {
  ONE,
  atLeast,
  formatDate,
  formatFloat,
  formatPercent,
  formatPlain,
  formatRate,
  formatRounded,
  formatSpan,
  formatUnits,
  parseUnits,
  suggest,
  toFloat,
  toInputText,
} from './lib/units';

const YEAR = 365 * 86400;
const now = () => Math.floor(Date.now() / 1000);

/** A round amount the pool locks at close to its own rate, so the first figures shown are ones to act on. */
function startAmount({ pool, state }: ActionProps): string {
  if (!pool || state.expired) return '100';
  const most = roomToLock(pool, state.index, state.rate, now(), 0.87)?.strk ?? 0n;
  return String([100, 50, 20, 10, 5, 2].find((n) => BigInt(n) * ONE <= most) ?? 1);
}

/** One maturity's answer: what to pay now, what is due then, and the yearly rate between the two. */
type Answer = { pay: bigint; due: bigint; apy: number };

/** What `amount` STRK locks in a market or, for a goal, what to lock now to get `amount` STRK. */
function answerFor({ pool, state, market }: ActionProps, amount: bigint, goal: boolean): Answer | null {
  if (!pool || pool.paused || state.expired || amount === 0n) return null;
  const at = now();
  if (!goal) {
    const quote = quoteLock(pool, state.index, state.rate, at, (amount * ONE) / state.rate);
    return quote && { pay: amount, due: quote.due, apy: quote.apy };
  }
  const exact = strkToLock(pool, state.index, state.rate, at, amount);
  if (exact === null) return null;
  // Rounded up to an amount to type, so what comes back is never under the goal.
  const pay = atLeast(exact);
  const apy = lockedApy(pay, amount, market.expiry, at);
  return apy > 0 ? { pay, due: amount, apy } : null;
}

/** The most a market takes at a rate worth having, in the same terms as what was asked. */
function mostFor({ pool, state }: ActionProps, goal: boolean): { value: bigint; text: string } | null {
  if (!pool || pool.paused || state.expired) return null;
  const at = now();
  const room = roomToLock(pool, state.index, state.rate, at);
  if (!room) return null;
  const most = goal ? (quoteLock(pool, state.index, state.rate, at, (room.strk * ONE) / state.rate)?.due ?? 0n) : room.strk;
  const fits = suggest(most);
  return fits.value > 0n ? fits : null;
}

type View = 'maturity' | 'hold' | 'size';
const VIEWS: { id: View; label: string }[] = [
  { id: 'maturity', label: 'By maturity' },
  { id: 'hold', label: 'Lock or hold' },
  { id: 'size', label: 'By size' },
];

/**
 * What an amount locks, before any of it is typed in the form: at every maturity, against holding
 * xSTRK, and as the amount grows. Works from what is put in or from what should come back.
 */
export function Calculator(p: ActionProps & { every: ActionProps[]; choose: (yt: string) => void }) {
  const { market, state, pool, typed: inForm } = p;
  const [goal, setGoal] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [view, setView] = useState<View>('maturity');
  // What is typed in the form shows here too, until something else is typed here.
  useEffect(() => {
    if (inForm === 0n) return;
    setText(null);
    setGoal(false);
  }, [inForm]);
  // Until then, each market starts with an amount its pool can take.
  const start = useMemo(() => startAmount(p), [market.yt, pool === null]);
  const shown = text ?? (inForm > 0n && !goal ? toInputText((inForm / 10n ** 14n) * 10n ** 14n) : start);
  const amount = useDeferredValue(parseUnits(shown) ?? 0n);

  const running = p.every.filter((m) => !m.state.expired).sort((a, b) => a.market.expiry - b.market.expiry);
  // Working all of these out takes a moment on a phone, so only when a pool has traded or some time has passed.
  const pools = running.map(({ market: { yt }, state: { rate }, pool: s }) => [yt, rate, s?.totalPt, s?.totalSy, s?.lastLnImpliedRate, s?.paused].join(':'));
  const answers = useMemo(
    () =>
      running.map((m) => {
        const answer = answerFor(m, amount, goal);
        return { answer, most: answer || amount === 0n ? null : mostFor(m, goal) };
      }),
    [amount, goal, pools.join(), Math.floor(Date.now() / 300_000)],
  );
  const rows = running.map((m, i) => ({ m, ...answers[i] }));
  const here = rows.find((r) => r.m.market.yt === market.yt)?.answer ?? null;

  if (state.expired) return null;
  const change = (next: boolean) => {
    if (next === goal) return;
    // Keeps the question the same when it is turned around: what 100 STRK locks, or what it takes to get that.
    if (here) setText(toInputText(((next ? here.due : here.pay) / 10n ** 16n) * 10n ** 16n));
    setGoal(next);
  };

  return (
    <section className="list calc" aria-label="Rate calculator">
      <h2 className="list-title">Rate calculator</h2>
      <p className="fine flush">What you really lock, after fees and the size of your lock.</p>
      <div className="segments first" role="group" aria-label="Work from">
        <button type="button" aria-pressed={!goal} className={goal ? 'segment' : 'segment on'} onClick={() => change(false)}>
          I put in
        </button>
        <button type="button" aria-pressed={goal} className={goal ? 'segment on' : 'segment'} onClick={() => change(true)}>
          I want back
        </button>
      </div>
      <label className="box rate-box">
        <span className="box-line">
          <span>{goal ? 'You want at maturity' : 'You put in'}</span>
        </span>
        <span className="box-entry">
          <NumberField label={goal ? 'You want at maturity' : 'You put in'} text={shown} setText={setText} />
          <span className="token-static">STRK</span>
        </span>
      </label>
      <div className="subtabs" role="group" aria-label="Compare">
        {VIEWS.map((v) => (
          <button key={v.id} type="button" aria-pressed={v.id === view} className={v.id === view ? 'subtab on' : 'subtab'} onClick={() => setView(v.id)}>
            {v.label}
          </button>
        ))}
      </div>
      {view === 'maturity' && (
        <ul className="choices terms" aria-live="polite">
          {rows.map(({ m, answer, most }) => {
            const on = m.market.yt === market.yt;
            return (
              <li key={m.market.yt}>
                <button type="button" aria-pressed={on} className={on ? 'choice on' : 'choice'} onClick={() => p.choose(m.market.yt)}>
                  <span className="choice-name">
                    {formatSpan(m.market.expiry)}
                    <span className="faint">{formatDate(m.market.expiry)}</span>
                  </span>
                  {answer ? (
                    <span className="term-value">
                      <span className="num">{formatRate(answer.apy)} a year</span>
                      <span className="faint num">
                        {goal ? `Lock ${formatRounded(answer.pay, 2)} STRK now` : `${formatRounded(answer.due, 2)} STRK, +${formatRounded(answer.due - answer.pay, 2)}`}
                      </span>
                    </span>
                  ) : (
                    <span className="term-value">
                      <span className="num">–</span>
                      <span className="faint">{missing(m, amount, most?.text ?? null)}</span>
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {view === 'hold' && <LockOrHold {...p} answer={here} amount={here?.pay ?? (goal ? 0n : amount)} />}
      {view === 'size' && (pool ? <BySize {...p} pool={pool} answer={here} use={(strk) => { setGoal(false); setText(toInputText(strk)); }} /> : <p className="fine">No pool yet.</p>)}
      {here && (
        <button type="button" className="pill accent wide" onClick={() => p.lockAmount(here.pay, market.yt)}>
          Lock {formatPlain(here.pay)} STRK for {formatSpan(market.expiry)} at {formatRate(here.apy)}
        </button>
      )}
      <p className="fine">Rates are in STRK, not dollars. They move with the pool until you lock.</p>
    </section>
  );
}

function missing({ pool }: ActionProps, amount: bigint, most: string | null): string {
  if (!pool) return 'No pool yet';
  if (pool.paused) return 'Pool paused';
  if (amount === 0n) return 'Enter an amount';
  return most ? `Too large. Up to ${most} STRK` : 'Too large for the pool';
}

/** Points along the time axis of the comparison. */
const STEPS = 36;

type Outcome = { id: 'lock' | 'hold' | 'lp' | 'yt'; name: string; due: number | null; note: string };

/**
 * The lock beside holding xSTRK until maturity, at a yield the person picks: over time in the
 * chart, and at maturity below it with the other ways to use the same STRK.
 */
function LockOrHold(p: ActionProps & { answer: Answer | null; amount: bigint }) {
  const { market, state, pool, floating, answer, amount } = p;
  // Null follows the default: what xSTRK earned last month when it grew, else an estimate.
  const [picked, setPicked] = useState<number | null>(null);
  const at = now();
  const years = Math.max(0, market.expiry - at) / YEAR;
  const assumed = picked ?? (floating !== null && floating > 0 ? floating : SIMULATED_APY);
  const growth = Math.pow(1 + assumed, years) - 1;
  const strk = toFloat(amount);
  const due = answer ? toFloat(answer.due) : null;
  // Sold early, PT goes at the pool's price less its fee. That price rises to 1 STRK by maturity.
  const saleRate = pool ? Number(pool.lastLnImpliedRate + pool.lnFeeRateRoot) / 1e18 : 0;
  const soldAt = (t: number) => (due ?? 0) * Math.exp((-saleRate * (market.expiry - t)) / YEAR);
  const xs = Array.from({ length: STEPS + 1 }, (_, i) => at + ((market.expiry - at) * i) / STEPS);
  const back = due === null || strk === 0 ? null : breaksEvenAt(strk, soldAt(at), due, market.expiry, at);

  // YT for the same amount, with the limits its form uses.
  const yt = useMemo(() => {
    if (!pool || amount === 0n) return null;
    const sy = (amount * ONE) / state.rate;
    try {
      const bought = ytForSy(pool, state.index, at, sy);
      return bought > 0n && ytCost(pool, state.index, at, bought) * 1000n >= sy * 999n ? less(bought, SLIPPAGE_BPS.buyYt) : null;
    } catch {
      return null;
    }
  }, [pool, amount, state.index, state.rate]);
  const ytRoom = useMemo(() => {
    if (!pool || yt || amount === 0n) return null;
    const fits = suggest((roomToBuyYt(pool, state.index, at) * state.rate) / ONE);
    return fits.value > 0n && fits.value < amount ? fits.text : null;
  }, [pool, yt, amount, state.index, state.rate]);
  const lpRate = pool ? lpEarnings(pool, state.rate, at, assumed).total : null;
  const kept = 1 - toFloat(state.feeRate);
  const tooLarge = (fits: string | null) =>
    amount === 0n ? 'Enter an amount' : `Too large for the pool now${fits ? `. Try ${fits} STRK or less` : ''}`;
  const room = useMemo(() => (answer ? null : (mostFor(p, false)?.text ?? null)), [answer, pool]);
  const outcomes: Outcome[] = [
    { id: 'lock', name: 'Lock the fixed rate', due, note: answer ? `${formatRate(answer.apy)} a year, fixed` : pool ? tooLarge(room) : 'No pool yet' },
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
      due: yt ? toFloat(yt) * growth * kept : null,
      note: yt
        ? `Yield on ${Math.round(toFloat(yt)).toLocaleString('en-US')} STRK, after the ${formatPercent(state.feeRate)} fee`
        : pool
          ? tooLarge(ytRoom)
          : 'No pool yet',
    },
  ];
  // Over a short time two decimals would show no gain at all.
  const gain = Math.max(...outcomes.slice(0, 2).map((o) => (o.due === null ? 0 : Math.abs(o.due - strk))));
  const digits = gain > 0 && gain < 0.05 ? 4 : 2;
  const f = (v: number) => formatFloat(v, digits);
  const heldAt = (t: number) => strk * Math.pow(1 + assumed, (t - at) / YEAR);

  return (
    <>
      {strk > 0 && (
        <>
          <div className="legend" aria-hidden="true">
            {answer && <span className="legend-item fixed">Lock, if you sell early</span>}
            <span className="legend-item float dashed">Hold xSTRK</span>
          </div>
          {/* Drawn without the lock too, so nothing moves when the pool can take the amount again. */}
          <Chart
            xs={xs}
            lines={[
              ...(answer ? [{ tone: 'fixed' as const, values: xs.map(soldAt) }] : []),
              { tone: 'float', values: xs.map(heldAt), dashed: true },
            ]}
            level={{ value: strk, label: back === null || back <= at ? `${formatPlain(amount)} put in` : '' }}
            mark={back !== null && back > at ? { x: back, value: strk, label: `Breaks even ${dayOf(back)}` } : null}
            yText={(v, places) => formatFloat(v, places)}
            ends={['Today', formatDate(market.expiry)]}
            label={`What ${formatPlain(amount)} STRK is worth until ${formatDate(market.expiry)}, locked or held as xSTRK.`}
            tip={(i) => (
              <>
                {answer && <strong className="num">{f(soldAt(xs[i]))}</strong>}
                <span className="num">{f(heldAt(xs[i]))} held</span>
                <span>{dayOf(xs[i])}</span>
              </>
            )}
            say={(i) => `${dayOf(xs[i])}: ${answer ? `locked ${f(soldAt(xs[i]))} STRK, ` : ''}held ${f(heldAt(xs[i]))} STRK`}
          />
        </>
      )}
      <div className="assume">
        <label className="box-line" htmlFor="assumed-yield">
          <span>xSTRK yield until then</span>
          <span className="assume-value num">{formatRate(assumed)} a year</span>
        </label>
        <div className="slider-frame">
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
          {answer && answer.apy < 0.15 && (
            <span className="slider-tick" style={{ left: `calc(8px + (100% - 16px) * ${answer.apy / 0.15})` }} aria-hidden="true" />
          )}
        </div>
        <p className="assume-note" aria-live="polite">
          {answer
            ? `${assumed < answer.apy ? 'Locking' : 'Holding'} is ahead at this yield. They match at ${formatRate(answer.apy)} a year.`
            : 'The pool cannot lock this amount right now.'}
        </p>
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
      <h3 className="list-subtitle">On {formatDate(market.expiry)}</h3>
      <div className="outcomes" aria-live="polite">
        {outcomes.map((o) => (
          <div key={o.id} className="outcome">
            <div className="token-name">
              <span>{o.name}</span>
              <span className="faint">{o.note}</span>
            </div>
            <div className="outcome-value">
              <span className="num">{o.due === null ? '–' : `${f(o.due)} STRK`}</span>
              {o.due !== null && strk > 0 && (
                <span className={o.due >= strk ? 'faint num' : 'loss num'}>
                  {o.due >= strk ? '+' : '−'}
                  {f(Math.abs(o.due - strk))}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
      <p className="fine">
        Only the lock is fixed. The others move with the xSTRK yield, and YT can return less than you paid.
        {answer && ' Selling a lock early pays the price of the day, drawn here for a pool rate that stays where it is.'}
      </p>
    </>
  );
}

const dayOf = (t: number) => formatDate(Math.round(t));

/** Points along the size axis. */
const SIZES = 24;

/** How the rate falls as a lock grows, and how much locks at a given rate or better. */
function BySize(p: ActionProps & { pool: PoolState; answer: Answer | null; use: (strk: bigint) => void }) {
  const { pool, state, market, answer } = p;
  const curve = useMemo(() => {
    const at = now();
    const small = smallLockApy(pool, state.index, state.rate, at);
    if (!(small > 0)) return null;
    // Far enough to show the rate fall by half, and to have the amount asked about on it.
    const half = roomAt(pool, state.index, state.rate, at, small / 2);
    const widest = answer && answer.pay > half ? answer.pay : half;
    const sold = quoteLock(pool, state.index, state.rate, at, (widest * ONE) / state.rate);
    if (!sold) return null;
    const points: { strk: number; apy: number }[] = [];
    for (let i = 1; i <= SIZES; i++) {
      const pt = (sold.due * BigInt(i)) / BigInt(SIZES);
      const cost = (quoteBuyPt(pool, state.index, at, pt) * state.rate) / ONE;
      points.push({ strk: toFloat(cost), apy: lockedApy(cost, ptToAsk(pt, market.expiry, at), market.expiry, at) });
    }
    // Next to nothing locks the pool's rate less the fee and the margin.
    const first = points[0].apy + (points[0].apy - points[1].apy);
    // Steps of half a percent down from the best, for as long as they hold a useful amount.
    const steps: { apy: number; room: { value: bigint; text: string } }[] = [];
    for (let level = Math.floor(first * 200) / 200; level > 0 && steps.length < 4; level = Math.round((level - 0.005) * 200) / 200) {
      const room = suggest(roomAt(pool, state.index, state.rate, at, level));
      if (room.value >= ONE) steps.push({ apy: level, room });
    }
    return { points: [{ strk: 0, apy: first }, ...points], steps };
  }, [pool, state.index, state.rate, market.expiry, answer?.pay]);
  if (!curve) return <p className="fine">The pool cannot lock anything right now.</p>;
  const { points, steps } = curve;
  const most = points[points.length - 1].strk;
  const amountText = (v: number) => (v >= 100 ? Math.round(v).toLocaleString('en-US') : formatFloat(v, v >= 10 ? 1 : 2));
  return (
    <>
      <p className="fine">
        A larger lock takes more PT out of the pool, so each STRK locks a little less. More liquidity flattens the line.
      </p>
      <Chart
        xs={points.map((q) => q.strk)}
        lines={[{ tone: 'fixed', values: points.map((q) => q.apy * 100), filled: true }]}
        mark={answer ? { x: toFloat(answer.pay), value: answer.apy * 100, label: `${formatPlain(answer.pay)} STRK, ${formatRate(answer.apy)}` } : null}
        yText={(v, places) => `${v.toFixed(places)}%`}
        ends={['0 STRK', `${amountText(most)} STRK`]}
        label={`Yearly rate for locks of up to ${amountText(most)} STRK.`}
        tip={(i) => (
          <>
            <strong className="num">{formatRate(points[i].apy)}</strong>
            <span className="num">{amountText(points[i].strk)} STRK</span>
          </>
        )}
        say={(i) => `${amountText(points[i].strk)} STRK locks ${formatRate(points[i].apy)} a year`}
      />
      <ul className="choices terms">
        {steps.map((s) => (
          <li key={s.apy}>
            <button type="button" className="choice" onClick={() => p.use(s.room.value)}>
              <span className="choice-name">{formatRate(s.apy)} or better</span>
              <span className="num">Up to {formatUnits(s.room.value, s.room.value >= 10n * ONE ? 0 : 2)} STRK</span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
