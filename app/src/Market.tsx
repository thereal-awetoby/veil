import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type PointerEvent } from 'react';
import {
  AmountBox,
  Fact,
  Joint,
  KeepChoice,
  MaxButton,
  Primary,
  QuoteBox,
  StaticToken,
  useSpend,
  type ActionProps,
} from './Actions';
import { BOARD_ADDRESS, EXPLORER_URL, FAUCET_URL, NETWORK_NAME, SIMULATED_APY, SLIPPAGE_BPS } from './config';
import {
  impliedApy,
  less,
  lnRateToApy,
  lpEarnings,
  ptPrice,
  quoteAddLiquidity,
  quoteRemoveLiquidity,
  type LpEarnings,
  type PoolState,
} from './lib/amm';
import {
  addLiquidityCalls,
  loadMarketState,
  loadOwners,
  loadPoolActivity,
  loadPoolState,
  loadRateHistory,
  removeLiquidityCalls,
  setFeeRateCalls,
  setPausedCalls,
  setSupplyCapCalls,
  toAddress,
  type Owners,
  type PoolActivity,
  type RatePoint,
} from './lib/chain';
import { boardEnabled } from './lib/board';
import { runInShadow } from './lib/private';
import { Offers } from './Offers';
import {
  ONE,
  daysUntil,
  formatAgo,
  formatDate,
  formatPercent,
  formatRate,
  formatRounded,
  formatUnits,
  parseUnits,
  shortAddress,
  toFloat,
  toInputText,
} from './lib/units';
import { IconOut, Sheet, TokenMark } from './ui';

const RANGES = [
  { days: 7, label: '1W', name: '1 week' },
  { days: 30, label: '1M', name: '1 month' },
  { days: 90, label: '3M', name: '3 months' },
  { days: 180, label: '6M', name: '6 months' },
] as const;

type Loaded = RatePoint[] | 'failed';

/** Days of trades and swap fees shown for the pool. */
const FEE_DAYS = 7;

type Activity = PoolActivity | 'failed' | null;

/** What the pool earns before swap fees, and the xSTRK yield it assumes. */
type Supply = { earnings: LpEarnings; xstrkApy: number; assumed: boolean };

export function Market(p: ActionProps) {
  const { market, state, pool } = p;
  const [days, setDays] = useState<number>(30);
  const [sheet, setSheet] = useState<'add' | 'remove' | null>(null);
  const [cache, setCache] = useState<Record<number, Loaded>>({});
  const [shown, setShown] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const [activity, setActivity] = useState<Activity>(null);

  useEffect(() => {
    if (cache[days]) {
      setShown(days);
      return;
    }
    let live = true;
    loadRateHistory(market.xstrk, days)
      .then((points) => points.length >= 2 ? points : ('failed' as const))
      .catch(() => 'failed' as const)
      .then((loaded) => {
        if (!live) return;
        setCache((c) => ({ ...c, [days]: loaded }));
        setShown(days);
      });
    return () => {
      live = false;
    };
  }, [days, cache, market.xstrk]);

  // Read the trades again whenever the pool changes, after your trades or anyone else's.
  const poolKey = pool ? `${pool.totalPt}:${pool.totalSy}:${pool.totalLp}` : '';
  useEffect(() => {
    const address = market.pool;
    if (!address) return;
    let live = true;
    loadPoolActivity(address, FEE_DAYS).then(
      (a) => {
        if (live) setActivity(a);
      },
      () => {
        // Keep the trades already shown if reading them again fails.
        if (live) setActivity((shown) => (shown === null || shown === 'failed' ? 'failed' : shown));
      },
    );
    return () => {
      live = false;
    };
  }, [market.pool, poolKey]);

  const loaded = shown === null ? undefined : cache[shown];
  const points = Array.isArray(loaded) ? loaded : null;
  const range = RANGES.find((r) => r.days === shown) ?? RANGES[1];
  const change = points ? growth(points) : null;
  // Young vaults or pruned nodes can return less history than asked for.
  const span = points && points.length > 1 ? points[points.length - 1].time - points[0].time : 0;
  const period = points && span < range.days * 86400 * 0.9 ? `since ${shortDate(points[0].time)}` : `over ${range.name}`;

  // The pool's SY part earns xSTRK yield: last month's pace, or the research's 6.5% until it loads.
  const month = cache[30];
  const monthPace = Array.isArray(month) ? (growth(month)?.yearly ?? null) : null;
  const supply: Supply | null =
    pool && !state.expired
      ? {
          earnings: lpEarnings(pool, state.rate, Math.floor(Date.now() / 1000), monthPace ?? SIMULATED_APY),
          xstrkApy: monthPace ?? SIMULATED_APY,
          assumed: monthPace === null,
        }
      : null;

  return (
    <>
      <section className="market" aria-label="Market">
        <div className="market-head">
          <h2 className="list-title">xSTRK rate</h2>
          <div className="hero-figure">
            {formatUnits(state.rate, 4)} <span className="unit">STRK per xSTRK</span>
          </div>
          <p className="faint">
            {change
              ? change.total === 0 && FAUCET_URL
                ? `Unchanged ${period}. On ${NETWORK_NAME}, xSTRK is not earning staking rewards.`
                : `${change.total >= 0 ? 'Up' : 'Down'} ${formatRate(Math.abs(change.total))} ${period}, ${formatRate(change.yearly)} a year at that pace.`
              : loaded === 'failed'
                ? 'Rate history is not available from this network node right now.'
                : 'Reading the rate history…'}
          </p>
        </div>

        <div className="range-row">
          <div className="segments small" role="group" aria-label="Time range">
            {RANGES.map((r) => (
              <button
                key={r.days}
                type="button"
                aria-label={r.name}
                aria-pressed={r.days === days}
                className={r.days === days ? 'segment on' : 'segment'}
                onClick={() => setDays(r.days)}
              >
                {r.label}
              </button>
            ))}
          </div>
          {points && (
            <button type="button" className="text-button" onClick={() => setAsTable(!asTable)}>
              {asTable ? 'Show chart' : 'Show values'}
            </button>
          )}
        </div>

        {points &&
          (asTable ? (
            <RateTable points={points} />
          ) : (
            <RateChart points={points} high={state.rate < state.index ? state.index : null} stale={shown !== days} />
          ))}

        <dl className="facts wide">
          <Fact term="Maturity">
            {formatDate(market.expiry)}
            {state.expired ? ', matured' : `, ${daysUntil(market.expiry)} days left`}
          </Fact>
          {pool ? (
            <>
              <Fact term="Fixed rate">{formatRate(impliedApy(pool))} a year</Fact>
              <Fact term="PT price">{state.expired ? '1 STRK' : `${ptPrice(pool, Math.floor(Date.now() / 1000)).toFixed(4)} STRK`}</Fact>
              <Fact term="In the pool">
                {formatUnits(pool.totalPt, 0)} PT, {formatUnits((pool.totalSy * state.rate) / ONE, 0)} STRK in SY
              </Fact>
              {supply && <Fact term="Liquidity earns">About {formatRate(supply.earnings.total)} a year + fees</Fact>}
              <Fact term={`Swap fees, ${FEE_DAYS} days`}>{feeText(activity, state.rate)}</Fact>
              {p.user && (
                <Fact term="Your liquidity">
                  {pool.totalLp > 0n ? formatPercent(((p.held?.lp ?? 0n) * ONE) / pool.totalLp) : '0%'} of the pool
                </Fact>
              )}
            </>
          ) : (
            <Fact term="Fixed rate">{formatRate(SIMULATED_APY)} a year, simulated</Fact>
          )}
          <Fact term="Fee on yield">{formatPercent(state.feeRate)}</Fact>
          <Fact term="Room under the deposit cap">{formatUnits(state.capLeft, 2)} xSTRK</Fact>
          <Fact term="Contracts">
            <span className="links">
              <ContractLink name="SY" address={market.sy} />
              <ContractLink name="PT" address={market.pt} />
              <ContractLink name="YT" address={market.yt} />
              {market.pool && <ContractLink name="Pool" address={market.pool} />}
              {market.router && <ContractLink name="Router" address={market.router} />}
              {BOARD_ADDRESS && <ContractLink name="Offer board" address={BOARD_ADDRESS} />}
            </span>
          </Fact>
        </dl>

        {pool?.paused && <p className="warn">Trading in the pool is paused for now. Withdrawing liquidity still works.</p>}
        {pool && (
          <div className="pool-actions">
            <button
              type="button"
              className="pill"
              disabled={state.expired || pool.totalLp === 0n || pool.paused}
              onClick={() => setSheet('add')}
            >
              Add liquidity
            </button>
            <button type="button" className="pill" disabled={(p.held?.lp ?? 0n) === 0n} onClick={() => setSheet('remove')}>
              Withdraw liquidity
            </button>
          </div>
        )}
        {pool && sheet === 'add' && (
          <Sheet title="Add liquidity" onClose={() => setSheet(null)}>
            <AddLiquidity {...p} pool={pool} supply={supply} activity={activity} done={() => setSheet(null)} />
          </Sheet>
        )}
        {pool && sheet === 'remove' && (
          <Sheet title="Withdraw liquidity" onClose={() => setSheet(null)}>
            <RemoveLiquidity {...p} pool={pool} done={() => setSheet(null)} />
          </Sheet>
        )}
      </section>
      {pool && <RecentTrades activity={activity} rate={state.rate} />}
      {boardEnabled() && <Offers {...p} defaultApy={pool ? impliedApy(pool) : SIMULATED_APY} />}
      {p.mode === 'public' && p.user && <OwnerControls {...p} />}
    </>
  );
}

/** Pausing, the deposit cap and the fee on yield. Only the wallet that owns the contracts sees this. */
function OwnerControls(p: ActionProps) {
  const { market, state, pool, user } = p;
  const [owners, setOwners] = useState<Owners | null>(null);
  const [sheet, setSheet] = useState<'cap' | 'fee' | null>(null);

  useEffect(() => {
    let live = true;
    loadOwners(market).then(
      (o) => {
        if (live) setOwners(o);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [market]);

  if (!owners || !user) return null;
  const me = toAddress(user);
  const ownsPool = !!market.pool && !!pool && owners.pool === me;
  const ownsSy = owners.sy === me;
  const ownsYt = owners.yt === me;
  if (!ownsPool && !ownsSy && !ownsYt) return null;

  async function togglePause() {
    if (!market.pool || !pool) return;
    const address = market.pool;
    const paused = !pool.paused;
    await p.run(paused ? 'Pause the pool' : 'Resume trading', async () => ({
      kind: 'public',
      calls: setPausedCalls(address, paused),
    }));
  }

  return (
    <section className="list owner" aria-label="Owner controls">
      <h2 className="list-title">Owner controls</h2>
      <p className="fine">Only the owner wallet sees these. Each change is a transaction you confirm in your wallet.</p>
      <dl className="facts">
        {ownsPool && pool && <Fact term="Pool">{pool.paused ? 'Paused' : 'Trading'}</Fact>}
        {ownsSy && (
          <Fact term="Deposit cap">
            {formatUnits(state.cap, 2)} xSTRK, {formatUnits(state.supply, 2)} used
          </Fact>
        )}
        {ownsYt && <Fact term="Fee on yield">{formatPercent(state.feeRate)}</Fact>}
      </dl>
      <div className="pool-actions">
        {ownsPool && pool && (
          <button type="button" className="pill" disabled={!p.canSign} onClick={() => void togglePause()}>
            {pool.paused ? 'Resume trading' : 'Pause the pool'}
          </button>
        )}
        {ownsSy && (
          <button type="button" className="pill" disabled={!p.canSign} onClick={() => setSheet('cap')}>
            Change cap
          </button>
        )}
        {ownsYt && (
          <button type="button" className="pill" disabled={!p.canSign} onClick={() => setSheet('fee')}>
            Change fee
          </button>
        )}
      </div>
      {ownsPool && (
        <p className="fine">Pausing stops swaps and new liquidity. Withdrawing liquidity, redeeming and offers keep working.</p>
      )}
      {sheet === 'cap' && (
        <Sheet title="Deposit cap" onClose={() => setSheet(null)}>
          <CapForm {...p} done={() => setSheet(null)} />
        </Sheet>
      )}
      {sheet === 'fee' && (
        <Sheet title="Fee on yield" onClose={() => setSheet(null)}>
          <FeeForm {...p} done={() => setSheet(null)} />
        </Sheet>
      )}
    </section>
  );
}

function CapForm(p: ActionProps & { done: () => void }) {
  const { market, state } = p;
  const [text, setText] = useState('');
  const cap = parseUnits(text);
  const ready = p.canSign && cap !== null;

  async function submit() {
    if (cap === null) return;
    const ok = await p.run('Set cap', async () => ({ kind: 'public', calls: setSupplyCapCalls(market.sy, cap) }));
    if (ok) p.done();
  }

  return (
    <>
      <label className="box rate-box">
        <span className="box-line">
          <span>New cap</span>
          <span className="faint">
            Now {formatUnits(state.cap, 2)}, {formatUnits(state.supply, 2)} used
          </span>
        </span>
        <span className="box-entry">
          <input
            className="amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            value={text}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setText(e.target.value)}
          />
          <span className="token-static">xSTRK</span>
        </span>
      </label>
      {cap !== null && cap <= state.supply && (
        <p className="hint">At or below what is deposited, this stops new deposits. Withdrawals keep working.</p>
      )}
      <Primary p={p} label="Set cap" disabled={!ready} onClick={() => void submit()} />
      <p className="fine">The cap counts SY, which is 1 xSTRK each. Start low and raise it as the contracts prove out.</p>
    </>
  );
}

/** The YT contract refuses fees above 20%. */
const MAX_FEE = (ONE * 20n) / 100n;

function FeeForm(p: ActionProps & { done: () => void }) {
  const { market, state } = p;
  const [text, setText] = useState('');
  const percent = parseUnits(text);
  const rate = percent === null ? null : percent / 100n;
  const problem = rate !== null && rate > MAX_FEE ? 'The fee can be at most 20%.' : null;
  const ready = p.canSign && rate !== null && problem === null;

  async function submit() {
    if (rate === null) return;
    const ok = await p.run('Set fee', async () => ({ kind: 'public', calls: setFeeRateCalls(market.yt, rate) }));
    if (ok) p.done();
  }

  return (
    <>
      <label className="box rate-box">
        <span className="box-line">
          <span>New fee</span>
          <span className="faint">Now {formatPercent(state.feeRate)}</span>
        </span>
        <span className="box-entry">
          <input
            className="amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            value={text}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setText(e.target.value)}
          />
          <span className="token-static">%</span>
        </span>
      </label>
      {problem && <p className="problem">{problem}</p>}
      <Primary p={p} label="Set fee" disabled={!ready} onClick={() => void submit()} />
      <p className="fine">The share of YT's xSTRK yield the treasury takes when holders claim. It applies to every claim after the change, including yield earned before it.</p>
    </>
  );
}

function AddLiquidity(
  p: ActionProps & { pool: PoolState; supply: Supply | null; activity: Activity; done: () => void },
) {
  const { market, state, pool, supply, activity } = p;
  const spend = useSpend(p);
  const quote = useMemo(() => quoteAddLiquidity(pool, state.index, spend.sy), [pool, state.index, spend.sy]);
  const problem = pool.paused ? 'The pool is paused for now.' : spend.over ? `More than your ${spend.source.where.toLowerCase()} holds.` : null;
  const ready = p.canSign && !!p.holder && spend.amount !== null && spend.amount > 0n && problem === null && quote.lp > 0n;

  async function submit() {
    const holder = p.holder;
    const amount = spend.amount;
    if (!holder || amount === null || !market.pool) return;
    const poolAddress = market.pool;
    const ok = await p.run('Add liquidity', async () => {
      const [fresh, freshState, sy] = await Promise.all([loadPoolState(poolAddress), loadMarketState(market), spend.exactSy()]);
      const minLp = less(quoteAddLiquidity(fresh, freshState.index, sy).lp, SLIPPAGE_BPS.sell);
      return spend.wrap(holder, addLiquidityCalls(market, holder, spend.source.token, amount, minLp));
    });
    if (ok) p.done();
  }

  return (
    <>
      {spend.box('You add')}
      <Joint />
      <QuoteBox label="You get" amount={quote.lp} unit="LP" note={`and ${formatRounded(quote.yt, 2)} YT from the split`} />
      {supply && (
        <dl className="facts">
          <Fact term="Liquidity earns">About {formatRate(supply.earnings.total)} a year + fees</Fact>
        </dl>
      )}
      {problem && <p className="problem">{problem}</p>}
      <Primary p={p} label="Add liquidity" disabled={!ready} onClick={() => void submit()} />
      <p className="fine">
        Part of your deposit becomes PT to match the pool. You keep the YT, which earns xSTRK yield on its own.
        {supply && ` ${breakdown(supply, activity, state.rate)}`}
      </p>
      {spend.sheet}
    </>
  );
}

function RemoveLiquidity(p: ActionProps & { pool: PoolState; done: () => void }) {
  const { market, pool, mode } = p;
  const [text, setText] = useState('');
  const [keep, setKeep] = useState(false);
  const amount = parseUnits(text);
  const lp = p.held?.lp ?? 0n;
  const out = quoteRemoveLiquidity(pool, amount ?? 0n);
  const over = amount !== null && amount > lp;
  const ready = p.canSign && !!p.holder && amount !== null && amount > 0n && !over;

  async function submit() {
    const holder = p.holder;
    const user = p.user;
    if (!holder || !user || amount === null || !market.pool) return;
    const poolAddress = market.pool;
    const ok = await p.run('Withdraw liquidity', async () => {
      const fresh = quoteRemoveLiquidity(await loadPoolState(poolAddress), amount);
      const calls = removeLiquidityCalls(market, holder, amount, less(fresh.sy, SLIPPAGE_BPS.sell), less(fresh.pt, SLIPPAGE_BPS.sell));
      return mode === 'private' ? { kind: 'private', actions: runInShadow(market, user, calls, keep) } : { kind: 'public', calls };
    });
    if (ok) p.done();
  }

  return (
    <>
      <AmountBox
        label="You withdraw"
        text={text}
        setText={setText}
        side={[`Held ${formatUnits(lp, 2)}`, <MaxButton key="max" onClick={() => setText(toInputText(lp))} />]}
        token={<StaticToken kind="lp" label="LP" />}
      />
      <Joint />
      <QuoteBox label="You get" amount={out.sy} unit="xSTRK" note={`and ${formatRounded(out.pt, 2)} PT`} />
      {mode === 'private' && <KeepChoice keep={keep} setKeep={setKeep} />}
      {over && <p className="problem">More LP than you hold.</p>}
      <Primary p={p} label="Withdraw liquidity" disabled={!ready} onClick={() => void submit()} />
    </>
  );
}

function ContractLink({ name, address }: { name: string; address: string }) {
  return (
    <a className="icon-link" href={`${EXPLORER_URL}/contract/${address}`} target="_blank" rel="noreferrer" title={address}>
      {name} {shortAddress(address)} <IconOut size={14} />
    </a>
  );
}

/** Swap fees kept by suppliers, in STRK. */
function feeText(activity: Activity, rate: bigint): string {
  if (activity === null) return 'Reading…';
  if (activity === 'failed') return 'Not available right now';
  if (activity.trades === 0) return 'No trades yet';
  const strk = formatRounded((activity.lpFeesSy * rate) / ONE, 2);
  return `${strk} STRK, ${activity.trades} ${activity.trades === 1 ? 'trade' : 'trades'}`;
}

/** The pool's latest trades, with its fixed rate after each one. */
function RecentTrades({ activity, rate }: { activity: Activity; rate: bigint }) {
  const trades = activity !== null && activity !== 'failed' ? activity.recent : [];
  return (
    <section className="list" aria-label="Recent trades">
      <h2 className="list-title">Recent trades</h2>
      {activity === null && <p className="fine">Reading…</p>}
      {activity === 'failed' && <p className="fine">Not available from this network node right now.</p>}
      {activity !== null && activity !== 'failed' && trades.length === 0 && (
        <p className="fine">No trades in the last {FEE_DAYS} days.</p>
      )}
      {trades.map((t, i) => (
        <div key={`${t.tx}-${i}`} className="token-row">
          <TokenMark kind="pt" />
          <div className="token-name">
            <span>
              {t.bought ? 'Bought' : 'Sold'} {formatUnits(t.pt, 2)} PT
            </span>
            <span className="faint">
              for {formatRounded((t.sy * rate) / ONE, 2)} STRK{t.time !== null ? `, ${formatAgo(t.time)}` : ''}
            </span>
          </div>
          <div className="token-side">
            {t.lnRateAfter !== null && <span>{formatRate(lnRateToApy(t.lnRateAfter))} a year</span>}
            <a className="icon-link" href={`${EXPLORER_URL}/tx/${t.tx}`} target="_blank" rel="noreferrer">
              Voyager <IconOut size={16} />
            </a>
          </div>
        </div>
      ))}
      {trades.length > 0 && (
        <p className="fine">
          The rate is the pool's fixed rate after each trade. Buying or selling YT also trades PT in the pool, so
          those trades show here too.
        </p>
      )}
    </section>
  );
}

/** Where the estimate comes from, and the fees on top. */
function breakdown({ earnings, xstrkApy, assumed }: Supply, activity: Activity, rate: bigint): string {
  const sy = Math.round(earnings.syShare * 100);
  const pace = assumed ? `assumed ${formatRate(xstrkApy)} a year` : `last month's pace, ${formatRate(xstrkApy)} a year`;
  const feeNote =
    activity !== null && activity !== 'failed' && activity.trades > 0
      ? ` Swap fees come on top: ${formatRounded((activity.lpFeesSy * rate) / ONE, 2)} STRK to suppliers in the last ${FEE_DAYS} days.`
      : ' Swap fees come on top.';
  return (
    `The estimate is ${formatRate(earnings.fromYield)} from xSTRK yield on the ${sy}% of the pool in xSTRK (${pace}) ` +
    `and ${formatRate(earnings.fromFixed)} from the fixed rate on the ${100 - sy}% in PT.${feeNote} ` +
    'Estimates move with rates and trades. Rates are in STRK, not dollars.'
  );
}

function growth(points: RatePoint[]): { total: number; yearly: number } | null {
  const first = points[0];
  const last = points[points.length - 1];
  const seconds = last.time - first.time;
  if (seconds <= 0) return null;
  const ratio = Number((last.rate * 1_000_000_000n) / first.rate) / 1e9;
  return { total: ratio - 1, yearly: Math.pow(ratio, (365 * 86400) / seconds) - 1 };
}

const shortDate = (t: number) =>
  new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Round tick step: 1, 2 or 5 times a power of ten. */
function niceStep(span: number, count: number): number {
  const raw = span / count;
  const power = Math.pow(10, Math.floor(Math.log10(raw)));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

// The plot is drawn in a 1000 x 1000 box stretched to the frame; lines keep their width.
const W = 1000;
const H = 1000;

function RateChart({ points, high, stale }: { points: RatePoint[]; high: bigint | null; stale: boolean }) {
  const [at, setAt] = useState<number | null>(null);
  const plot = useRef<HTMLDivElement>(null);

  const values = points.map((p) => toFloat(p.rate));
  const highValue = high === null ? null : toFloat(high);
  let lo = Math.min(...values, highValue ?? Infinity);
  let hi = Math.max(...values, highValue ?? -Infinity);
  // Keep a flat line from filling the frame with noise.
  const minSpan = Math.max(hi * 0.002, 0.0002);
  if (hi - lo < minSpan) {
    const mid = (hi + lo) / 2;
    lo = mid - minSpan / 2;
    hi = mid + minSpan / 2;
  }
  const step = niceStep(hi - lo, 3);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(v);
  const decimals = Math.max(2, Math.min(6, Math.ceil(-Math.log10(step))));

  const t0 = points[0].time;
  const t1 = points[points.length - 1].time;
  const x = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * W;
  const y = (v: number) => H - ((v - lo) / (hi - lo)) * H;

  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.time).toFixed(1)},${y(values[i]).toFixed(1)}`).join('');
  const area = `${line}L${W},${H}L0,${H}Z`;
  const last = points.length - 1;
  const focus = at ?? last;
  const fx = (x(points[focus].time) / W) * 100;
  const fy = (y(values[focus]) / H) * 100;

  function pick(e: PointerEvent<HTMLDivElement>) {
    const box = plot.current?.getBoundingClientRect();
    if (!box) return;
    const t = t0 + ((e.clientX - box.left) / box.width) * (t1 - t0);
    let best = 0;
    for (let i = 1; i < points.length; i++) {
      if (Math.abs(points[i].time - t) < Math.abs(points[best].time - t)) best = i;
    }
    setAt(best);
  }

  function step1(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const next = focus + (e.key === 'ArrowLeft' ? -1 : 1);
      setAt(Math.max(0, Math.min(last, next)));
    } else if (e.key === 'Escape') setAt(null);
  }

  return (
    <figure className={stale ? 'chart stale' : 'chart'}>
      <div className="chart-frame">
        <div className="y-ticks" aria-hidden="true">
          {ticks.map((v) => (
            <span key={v} style={{ top: `${(y(v) / H) * 100}%` }}>
              {v.toFixed(decimals)}
            </span>
          ))}
        </div>
        <div
          className="plot"
          ref={plot}
          tabIndex={0}
          role="img"
          aria-label={`xSTRK rate from ${shortDate(t0)} to ${shortDate(t1)}. Use the arrow keys to read values.`}
          onPointerMove={pick}
          onPointerDown={pick}
          onPointerLeave={() => setAt(null)}
          onKeyDown={step1}
          onBlur={() => setAt(null)}
        >
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
            {ticks.map((v) => (
              <line key={v} className="gridline" x1="0" x2={W} y1={y(v)} y2={y(v)} />
            ))}
            {highValue !== null && <line className="ref-line" x1="0" x2={W} y1={y(highValue)} y2={y(highValue)} />}
            <path className="rate-area" d={area} />
            <path className="rate-line" d={line} />
            {at !== null && <line className="cross" x1={x(points[focus].time)} x2={x(points[focus].time)} y1="0" y2={H} />}
          </svg>
          <span className="end-dot" style={{ left: `${fx}%`, top: `${fy}%` }} aria-hidden="true" />
          <span
            className={at === null ? 'tip hidden' : fx > 75 ? 'tip left' : fx < 25 ? 'tip right' : 'tip'}
            style={{ left: `${fx}%` }}
            aria-hidden="true"
          >
            {at !== null && (
              <>
                <strong className="num">{values[focus].toFixed(decimals + 1)}</strong>
                <span>{shortDate(points[focus].time)}</span>
              </>
            )}
          </span>
          {highValue !== null && (
            <span className="reference-label" style={{ top: `${(y(highValue) / H) * 100}%` }}>
              High {highValue.toFixed(4)}
            </span>
          )}
        </div>
        <span className="sr-only" aria-live="polite">
          {at === null ? '' : `${values[focus].toFixed(decimals + 1)} STRK on ${shortDate(points[focus].time)}`}
        </span>
        <div className="x-ticks" aria-hidden="true">
          <span>{shortDate(t0)}</span>
          <span>{shortDate(t1)}</span>
        </div>
      </div>
    </figure>
  );
}

function RateTable({ points }: { points: RatePoint[] }) {
  return (
    <div className="table-wrap">
      <table className="values">
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">STRK per xSTRK</th>
          </tr>
        </thead>
        <tbody>
          {[...points].reverse().map((p) => (
            <tr key={p.time}>
              <td>{shortDate(p.time)}</td>
              <td className="num">{formatUnits(p.rate, 6)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
