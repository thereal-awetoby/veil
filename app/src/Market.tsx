import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type PointerEvent } from 'react';
import {
  AmountBox,
  Fact,
  Joint,
  KeepChoice,
  NumberField,
  Primary,
  QuoteBox,
  StaticToken,
  earnsNothing,
  heldSide,
  useSpend,
  type ActionProps,
} from './Actions';
import { EXPLORER_URL, FAUCET_URL, MARKETS, NETWORK_NAME, OPENING, RATE_SOURCE, SIMULATED_APY, SLIPPAGE_BPS } from './config';
import { OpenMarket, canOpen } from './Markets';
import {
  fairSy,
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
  ZERO_ADDRESS,
  acceptOwnershipCalls,
  addLiquidityCalls,
  loadHistory,
  loadMarketState,
  loadOwners,
  loadPoolActivity,
  loadPoolState,
  loadTreasuryInterest,
  rateGrowth,
  redeemTreasuryInterestCalls,
  removeLiquidityCalls,
  parseAddress,
  setFeeRateCalls,
  setGuardianCalls,
  setPausedCalls,
  setSupplyCapCalls,
  toAddress,
  transferOwnershipCalls,
  type History,
  type Owners,
  type PoolActivity,
  type RatePoint,
} from './lib/chain';
import { holdTo } from './lib/errors';
import type { Planned } from './lib/open';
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
  formatSmall,
  formatUnits,
  parseUnits,
  shortAddress,
  toFloat,
} from './lib/units';
import { IconOut, Sheet, TokenMark } from './ui';

const RANGES = [
  { days: 7, label: '1W', name: '1 week' },
  { days: 30, label: '1M', name: '1 month' },
  { days: 90, label: '3M', name: '3 months' },
  { days: 180, label: '6M', name: '6 months' },
] as const;

type Loaded = History | 'failed';

/** Milliseconds before a rate history that could not be read is tried again. */
const RETRY_AFTER = 30_000;

/** Days of trades and swap fees shown for the pool. */
const FEE_DAYS = 7;

type Activity = PoolActivity | 'failed' | null;

/** What the pool earns before swap fees, and the xSTRK yield it assumes. */
type Supply = { earnings: LpEarnings; xstrkApy: number; assumed: boolean };

/** The pool's xSTRK part earns last month's pace on this network, or an estimate until that loads. */
function supplyOf({ pool, state, pace }: ActionProps): Supply | null {
  if (!pool || state.expired) return null;
  const xstrkApy = pace ?? SIMULATED_APY;
  return { earnings: lpEarnings(pool, state.rate, Math.floor(Date.now() / 1000), xstrkApy), xstrkApy, assumed: pace === null };
}

type MarketProps = ActionProps & {
  /** Markets in the settings that are not on chain yet. */
  unopened: Planned[];
  /** Puts a market on screen by its YT address, once it is found. */
  opened: (yt: string) => void;
};

export function Market({ unopened, opened, ...p }: MarketProps) {
  const { market, state, pool } = p;
  const [days, setDays] = useState<number>(30);
  const [sheet, setSheet] = useState<'add' | 'remove' | null>(null);
  const [cache, setCache] = useState<Record<number, Loaded>>({});
  const [shown, setShown] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  // With the pool it is about, so one market's trades never show under another.
  const [trades, setTrades] = useState<{ of: string; read: Activity } | null>(null);
  const activity = trades !== null && trades.of === market.pool ? trades.read : null;

  // The app reads the last month once for everyone; the other ranges are read here.
  const appMonth = p.month;
  useEffect(() => {
    if (appMonth !== null) setCache((c) => ({ ...c, 30: appMonth }));
  }, [appMonth]);

  useEffect(() => {
    const known = cache[days];
    if (known) setShown(days);
    if (days === 30 || (known && known !== 'failed')) return;
    let live = true;
    const load = () =>
      loadHistory(market.xstrk, days).then(
        (loaded) => {
          if (live) setCache((c) => ({ ...c, [days]: loaded }));
        },
        () => {
          if (live) setCache((c) => ({ ...c, [days]: 'failed' }));
        },
      );
    // A range that could not be read is tried again while it is on screen.
    const timer = window.setTimeout(() => void load(), known === 'failed' ? RETRY_AFTER : 0);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [days, cache, market.xstrk]);

  // Read the trades again whenever the pool changes, after your trades or anyone else's.
  const poolKey = pool ? `${pool.totalPt}:${pool.totalSy}:${pool.totalLp}` : '';
  useEffect(() => {
    const address = market.pool;
    if (!address) return;
    let live = true;
    loadPoolActivity(address, market.since, FEE_DAYS).then(
      (read) => {
        if (live) setTrades({ of: address, read });
      },
      () => {
        // Keep the trades already shown if reading them again fails.
        if (live) setTrades((shown) => (shown?.of === address && shown.read !== null ? shown : { of: address, read: 'failed' }));
      },
    );
    return () => {
      live = false;
    };
  }, [market.pool, market.since, poolKey]);

  const loaded = shown === null ? undefined : cache[shown];
  const history = loaded && loaded !== 'failed' ? loaded : null;
  const points = history?.points ?? null;
  // On a testnet xSTRK stands still, so the chart is of the network where it earns.
  const elsewhere = history ? history.elsewhere : loaded === 'failed' ? null : (RATE_SOURCE?.name ?? null);
  const rate = elsewhere ? (points?.[points.length - 1].rate ?? null) : state.rate;
  const still = elsewhere && p.pace === 0 ? ` On ${NETWORK_NAME} it earns nothing and stays at ${formatUnits(state.rate, 4)}.` : '';
  const range = RANGES.find((r) => r.days === shown) ?? RANGES[1];
  const change = points ? rateGrowth(points) : null;
  // Young vaults or pruned nodes can return less history than asked for.
  const span = points && points.length > 1 ? points[points.length - 1].time - points[0].time : 0;
  const period = points && span < range.days * 86400 * 0.9 ? `since ${shortDate(points[0].time)}` : `over ${range.name}`;

  const supply = supplyOf(p);

  return (
    <>
      {pool && !state.expired && <RateCompare {...p} pool={pool} />}
      <section className="market" aria-label="Market">
        <div className="market-head">
          <h2 className="list-title">xSTRK rate{elsewhere && ` on ${elsewhere}`}</h2>
          <div className="hero-figure">
            {rate === null ? '–' : formatUnits(rate, 4)} <span className="unit">STRK per xSTRK</span>
          </div>
          <p className="faint">
            {change
              ? change.total === 0 && FAUCET_URL
                ? `Unchanged ${period}. On ${NETWORK_NAME}, xSTRK is not earning staking rewards.`
                : `${change.total >= 0 ? 'Up' : 'Down'} ${formatRate(Math.abs(change.total))} ${period}, ${formatRate(change.yearly)} a year at that pace.${still}`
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
            <RateChart points={points} high={!elsewhere && state.rate < state.index ? state.index : null} stale={shown !== days} />
          ))}

        <dl className="facts wide">
          {elsewhere && <Fact term={`xSTRK rate on ${NETWORK_NAME}`}>{formatUnits(state.rate, 4)} STRK</Fact>}
          <Fact term="Maturity">
            {formatDate(market.expiry)}
            {state.expired ? ', matured' : `, ${daysUntil(market.expiry)} days left`}
          </Fact>
          {pool ? (
            <>
              {!state.expired && <Fact term="Fixed rate">{formatRate(impliedApy(pool))} a year</Fact>}
              <Fact term="PT price">{state.expired ? '1 STRK' : `${ptPrice(pool, Math.floor(Date.now() / 1000)).toFixed(4)} STRK`}</Fact>
              <Fact term="In the pool">
                {poolAmount(pool.totalPt)} PT, {poolAmount((pool.totalSy * state.rate) / ONE)} STRK in SY
              </Fact>
              {supply && <Fact term="Liquidity earns">About {formatRate(supply.earnings.total)} a year + fees</Fact>}
              <Fact term={`Swap fees, ${FEE_DAYS} days`}>{feeText(activity, state.rate)}</Fact>
              {p.user && (
                <Fact term="Your liquidity">
                  {p.held ? `${formatPercent((p.held.lp * ONE) / pool.totalLp)} of the pool` : 'Reading…'}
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
              {market.board && <ContractLink name="Offer board" address={market.board} />}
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
            <AddLiquidity {...p} pool={pool} activity={activity} done={() => setSheet(null)} />
          </Sheet>
        )}
        {pool && sheet === 'remove' && (
          <Sheet title="Withdraw liquidity" onClose={() => setSheet(null)}>
            <RemoveLiquidity {...p} pool={pool} done={() => setSheet(null)} />
          </Sheet>
        )}
      </section>
      {pool && <RecentTrades activity={activity} rate={state.rate} />}
      {market.board && <Offers key={market.board} {...p} defaultApy={pool ? impliedApy(pool) : SIMULATED_APY} />}
      {p.mode === 'public' && p.user && <OwnerControls key={market.yt} {...p} unopened={unopened} opened={opened} />}
    </>
  );
}

/** A pool holding: whole tokens once there are plenty, to the hundredth while there are few. */
const poolAmount = (value: bigint) => (value >= 1000n * ONE ? formatUnits(value + ONE / 2n, 0) : formatRounded(value, 2));

/**
 * The pool's fixed rate beside what xSTRK earned over the last month: two bars on one scale that
 * starts at zero, each labelled with its value.
 */
function RateCompare(p: ActionProps & { pool: PoolState }) {
  const { pool, floating: pace, market, month, elsewhere } = p;
  const on = elsewhere ? ` on ${elsewhere}` : '';
  const fixed = impliedApy(pool);
  const scale = Math.max(fixed, pace ?? 0, 0.01);
  const width = (v: number) => `${(Math.max(0, v) / scale) * 100}%`;
  const due = formatDate(market.expiry);
  let read: string;
  if (pace === null) read = month === 'failed' ? 'The xSTRK yield is not available from this network node right now.' : 'Reading the xSTRK yield…';
  else if (pace <= 0) read = `xSTRK earned nothing${on} over the last month. PT still pays its fixed rate.`;
  else {
    // From the rounded figures above it, so the three agree.
    const gap = (Math.round(fixed * 10000) - Math.round(pace * 10000)) / 10000;
    const against = `what xSTRK earned${on} over the last month.`;
    read = gap === 0 ? `The fixed rate matches ${against}` : `The fixed rate is ${formatRate(Math.abs(gap))} a year ${gap > 0 ? 'above' : 'below'} ${against}`;
    if (earnsNothing(p)) read += ` On ${NETWORK_NAME} it earns nothing.`;
  }
  return (
    <section className="list compare" aria-label="Fixed or floating">
      <h2 className="list-title">Fixed or floating</h2>
      <div className="bars">
        <div className="bar-row" title={`Fixed rate until ${due}: ${formatRate(fixed)} a year`}>
          <div className="bar-label">
            <span>Fixed rate, until {due}</span>
            <span className="num">{formatRate(fixed)}</span>
          </div>
          <div className="bar-track">
            <div className="bar-fill fixed" style={{ width: width(fixed) }} />
          </div>
        </div>
        <div className="bar-row" title={pace === null ? 'xSTRK yield over the last month: not loaded' : `xSTRK yield${on} over the last month: ${formatRate(pace)} a year`}>
          <div className="bar-label">
            <span>xSTRK yield{on}, last month</span>
            <span className="num">{pace === null ? '–' : formatRate(pace)}</span>
          </div>
          <div className="bar-track">
            {pace !== null && <div className="bar-fill floating" style={{ width: width(pace) }} />}
          </div>
        </div>
      </div>
      <p className="fine flush">
        {read} Before fees, locking now wins if xSTRK yields less than {formatRate(fixed)} a year until {due}.
      </p>
    </section>
  );
}

/** Contract names for a sentence: "SY, YT and the pool". */
function contractNames(names: string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

type Role = { name: string; address: string };

/**
 * Pausing, the deposit cap, the fee on yield, the guardian and handing over ownership. Only the
 * owner wallet, a wallet proposed as the next owner and the guardian see this.
 */
function OwnerControls({ unopened, opened, ...p }: MarketProps) {
  const { market, state, pool, user } = p;
  const [owners, setOwners] = useState<Owners | null>(null);
  const [treasuryInterest, setTreasuryInterest] = useState<bigint | null>(null);
  const [sheet, setSheet] = useState<'cap' | 'fee' | 'guardian' | 'handover' | 'open' | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    loadOwners(market).then(
      (o) => {
        if (live) setOwners(o);
      },
      () => undefined,
    );
    loadTreasuryInterest(market).then(
      (v) => {
        if (live) setTreasuryInterest(v);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [market, state.expired, reload]);

  if (!owners || !user) return null;
  const me = toAddress(user);
  const ownsPool = !!market.pool && !!pool && owners.pool === me;
  const ownsSy = owners.sy === me;
  const ownsYt = owners.yt === me;
  const contracts: (Role & { owner: string | null; pending: string | null })[] = [
    { name: 'SY', address: market.sy, owner: owners.sy, pending: owners.pending.sy },
    { name: 'YT', address: market.yt, owner: owners.yt, pending: owners.pending.yt },
    ...(market.pool ? [{ name: 'the pool', address: market.pool, owner: owners.pool, pending: owners.pending.pool }] : []),
  ];
  const owned = contracts.filter((c) => c.owner === me);
  const offered = contracts.filter((c) => c.pending === me);
  const guardsPool = !!market.pool && !!pool && !ownsPool && owners.guardian.pool === me;
  const guardsSy = !ownsSy && owners.guardian.sy === me;
  if (owned.length === 0 && offered.length === 0 && !guardsPool && !guardsSy) return null;

  // Two-step ownership and the guardian exist on contracts deployed from December 2026 on.
  const twoStep = owned.length > 0 && owned.every((c) => c.pending !== null);
  const waiting = owned.filter((c) => c.pending !== null && c.pending !== ZERO_ADDRESS);
  const guarded: Role[] = [
    ...(ownsSy && owners.guardian.sy !== null ? [{ name: 'SY', address: market.sy }] : []),
    ...(ownsPool && market.pool && owners.guardian.pool !== null ? [{ name: 'the pool', address: market.pool }] : []),
  ];
  const guardians = [owners.guardian.sy, owners.guardian.pool].filter((g): g is string => g !== null);
  const checks = healthChecks(p, owners, me);
  const openable = toAddress(OPENING.owner) === me && toAddress(OPENING.sy) === market.sy ? unopened.filter(canOpen) : [];
  const changed = () => setReload((n) => n + 1);

  async function collectTreasury() {
    await p.run('Collect treasury yield', async () => ({ kind: 'public', calls: redeemTreasuryInterestCalls(market.yt) }));
  }

  async function togglePause() {
    if (!market.pool || !pool) return;
    const address = market.pool;
    const paused = !pool.paused;
    await p.run(paused ? 'Pause the pool' : 'Resume trading', async () => ({
      kind: 'public',
      calls: setPausedCalls(address, paused),
    }));
  }

  async function accept() {
    const ok = await p.run('Accept ownership', async () => ({
      kind: 'public',
      calls: acceptOwnershipCalls(offered.map((c) => c.address)),
    }));
    if (ok) changed();
  }

  async function cancelHandover() {
    const ok = await p.run('Cancel handover', async () => ({
      kind: 'public',
      calls: transferOwnershipCalls(waiting.map((c) => c.address), ZERO_ADDRESS),
    }));
    if (ok) changed();
  }

  const offerTip = offered.length > 0 && (
    <div className="offer-tip">
      <span>
        This wallet is the proposed owner of {contractNames(offered.map((c) => c.name))}. Accept to take over. The
        current owner keeps control until you do.
      </span>
      <button type="button" className="pill" disabled={!p.canSign} onClick={() => void accept()}>
        Accept
      </button>
    </div>
  );

  if (owned.length === 0) {
    return (
      <section className="list owner" aria-label={offered.length > 0 ? 'Ownership' : 'Guardian controls'}>
        <h2 className="list-title">{offered.length > 0 ? 'Ownership' : 'Guardian controls'}</h2>
        {offerTip}
        {(guardsPool || guardsSy) && (
          <>
            <p className="fine">
              This wallet is the guardian. It can pause the pool and lower the deposit cap. Only the owner can resume
              trading or raise the cap.
            </p>
            <dl className="facts">
              {guardsPool && pool && <Fact term="Pool">{pool.paused ? 'Paused' : 'Trading'}</Fact>}
              {guardsSy && (
                <Fact term="Deposit cap">
                  {formatUnits(state.cap, 2)} xSTRK, {formatUnits(state.supply, 2)} used
                </Fact>
              )}
            </dl>
            <div className="pool-actions">
              {guardsPool && pool && !pool.paused && (
                <button type="button" className="pill" disabled={!p.canSign} onClick={() => void togglePause()}>
                  Pause the pool
                </button>
              )}
              {guardsSy && (
                <button type="button" className="pill" disabled={!p.canSign} onClick={() => setSheet('cap')}>
                  Lower cap
                </button>
              )}
            </div>
          </>
        )}
        {sheet === 'cap' && (
          <Sheet title="Lower the deposit cap" onClose={() => setSheet(null)}>
            <CapForm {...p} lowerOnly done={() => setSheet(null)} />
          </Sheet>
        )}
      </section>
    );
  }

  return (
    <section className="list owner" aria-label="Owner controls">
      <h2 className="list-title">Owner controls</h2>
      <p className="fine">Only the owner wallet sees these. Each change is a transaction you confirm in your wallet.</p>
      {offerTip}
      <dl className="facts">
        {ownsPool && pool && <Fact term="Pool">{pool.paused ? 'Paused' : 'Trading'}</Fact>}
        {ownsSy && (
          <Fact term="Deposit cap">
            {formatUnits(state.cap, 2)} xSTRK, {formatUnits(state.supply, 2)} used
          </Fact>
        )}
        {ownsYt && <Fact term="Fee on yield">{formatPercent(state.feeRate)}</Fact>}
        {guardians.length > 0 && <Fact term="Guardian">{guardianText(guardians, me)}</Fact>}
        {waiting.length > 0 && (
          <Fact term="Handover">
            {waiting.every((c) => c.pending === waiting[0].pending) && waiting[0].pending
              ? `Waiting for ${shortAddress(waiting[0].pending)} to accept`
              : 'Waiting for the new owners to accept'}
          </Fact>
        )}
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
        {guarded.length > 0 && (
          <button type="button" className="pill" disabled={!p.canSign} onClick={() => setSheet('guardian')}>
            Set guardian
          </button>
        )}
        {twoStep &&
          (waiting.length > 0 ? (
            <button type="button" className="pill" disabled={!p.canSign} onClick={() => void cancelHandover()}>
              Cancel handover
            </button>
          ) : (
            <button type="button" className="pill" disabled={!p.canSign} onClick={() => setSheet('handover')}>
              Hand over
            </button>
          ))}
      </div>
      {ownsPool && (
        <p className="fine">Pausing stops swaps and new liquidity. Withdrawing liquidity, redeeming and offers keep working.</p>
      )}
      {openable.length > 0 && (
        <div className="offer-tip">
          <span>You can open another market, with its own maturity and pool.</span>
          <button type="button" className="pill" onClick={() => setSheet('open')}>
            Open a market
          </button>
        </div>
      )}
      <h3 className="list-subtitle">Checks</h3>
      <dl className="facts checks">
        {checks.map((c) => (
          <div key={c.name} className="fact">
            <dt>
              <span className={c.ok ? 'dot confirmed' : 'dot failed'} aria-hidden="true" />
              {c.name}
            </dt>
            <dd>
              {c.value}
              <span className="sr-only">{c.ok ? ', fine' : ', needs a look'}</span>
            </dd>
          </div>
        ))}
      </dl>
      <p className="fine">
        {isMonitored(market)
          ? 'A few times a day the same checks run from GitHub, which emails you when one fails. See Operations in the README.'
          : 'The checks that run from GitHub do not cover this market.'}
      </p>
      {treasuryInterest !== null && treasuryInterest > 0n && (
        <div className="offer-tip">
          <span>
            {formatUnits(treasuryInterest, 4)} SY of yield on unredeemed PT is waiting for the treasury
            {state.expired ? '.' : ', from maturity on.'}
          </span>
          {state.expired && (
            <button type="button" className="pill" disabled={!p.canSign} onClick={() => void collectTreasury()}>
              Collect
            </button>
          )}
        </div>
      )}
      {sheet === 'open' && (
        <Sheet title="Open a market" onClose={() => setSheet(null)}>
          <OpenMarket
            {...p}
            options={openable}
            done={(yt) => {
              setSheet(null);
              opened(yt);
            }}
          />
        </Sheet>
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
      {sheet === 'guardian' && (
        <Sheet title="Guardian" onClose={() => setSheet(null)}>
          <GuardianForm
            {...p}
            contracts={guarded}
            current={guardians.find((g) => g !== ZERO_ADDRESS) ?? null}
            me={me}
            done={() => {
              setSheet(null);
              changed();
            }}
          />
        </Sheet>
      )}
      {sheet === 'handover' && (
        <Sheet title="Hand over ownership" onClose={() => setSheet(null)}>
          <HandoverForm
            {...p}
            contracts={owned}
            me={me}
            done={() => {
              setSheet(null);
              changed();
            }}
          />
        </Sheet>
      )}
    </section>
  );
}

function guardianText(guardians: string[], me: string): string {
  if (guardians.some((g) => g !== guardians[0])) return 'Not the same on SY and the pool';
  if (guardians[0] === ZERO_ADDRESS) return 'None';
  return guardians[0] === me ? 'This wallet' : shortAddress(guardians[0]);
}

type Health = { name: string; value: string; ok: boolean };

/** The monitor watches the market it was set up for, not the ones opened from the app. */
const isMonitored = (market: ActionProps['market']) => !MARKETS.some((c) => c.yt === market.yt && c.open);

/** What the monitor checks, read here from the state the app already has. */
function healthChecks(p: ActionProps, owners: Owners, me: string): Health[] {
  const { state, pool, market } = p;
  const list: Health[] = [];
  if (pool) list.push({ name: 'Pool', value: pool.paused ? 'Paused' : 'Trading', ok: !pool.paused });
  list.push({
    name: 'xSTRK rate',
    value: state.rate >= state.index ? 'At its high' : `Below its high of ${formatUnits(state.index, 4)}`,
    ok: state.rate >= state.index,
  });
  const used = state.cap === 0n ? ONE : (state.supply * ONE) / state.cap;
  list.push({ name: 'Deposit cap used', value: formatPercent(used), ok: used < (ONE * 90n) / 100n });
  if (pool && !state.expired) {
    const apy = impliedApy(pool);
    list.push({ name: 'Pool fixed rate', value: `${formatRate(apy)} a year`, ok: apy > 0.005 && apy < 0.3 });
  }
  const days = daysUntil(market.expiry);
  list.push({ name: 'Maturity', value: state.expired ? 'Matured' : `${days} days left`, ok: state.expired || days > 14 || !isMonitored(market) });
  const all = [owners.sy, owners.yt, ...(owners.pool ? [owners.pool] : [])];
  list.push({
    name: 'Owner',
    value: all.every((o) => o === me) ? 'This wallet, all contracts' : 'Not this wallet on every contract',
    ok: all.every((o) => o === me),
  });
  const pending = [owners.pending.sy, owners.pending.yt, owners.pending.pool].filter(
    (a): a is string => a !== null && a !== ZERO_ADDRESS,
  );
  if (pending.length > 0) {
    list.push({ name: 'Handover', value: `Waiting for ${shortAddress(pending[0])} to accept`, ok: false });
  }
  const treasuries = [owners.ytTreasury, ...(owners.poolTreasury ? [owners.poolTreasury] : [])];
  list.push({
    name: 'Treasury',
    value: treasuries.every((t) => t === me) ? 'This wallet' : shortAddress(treasuries[0]),
    ok: true,
  });
  return list;
}

/** An address field for the guardian and handover forms. */
function AddressBox(props: { label: string; side: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="box rate-box">
      <span className="box-line">
        <span>{props.label}</span>
        <span className="faint">{props.side}</span>
      </span>
      <span className="box-entry">
        <input
          className="address-input"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="0x…"
          value={props.value}
          onChange={(e: ChangeEvent<HTMLInputElement>) => props.onChange(e.target.value)}
        />
      </span>
    </label>
  );
}

function GuardianForm(p: ActionProps & { contracts: Role[]; current: string | null; me: string; done: () => void }) {
  const [text, setText] = useState('');
  const removing = text.trim() === '';
  const address = removing ? ZERO_ADDRESS : parseAddress(text);
  const problem = !removing && address === null ? 'That is not a Starknet address.' : null;
  const ready = p.canSign && address !== null && (!removing || p.current !== null);

  async function submit() {
    if (address === null) return;
    const ok = await p.run(removing ? 'Remove guardian' : 'Set guardian', async () => ({
      kind: 'public',
      calls: setGuardianCalls(
        p.contracts.map((c) => c.address),
        address,
      ),
    }));
    if (ok) p.done();
  }

  return (
    <>
      <AddressBox
        label="Guardian wallet"
        side={p.current ? `Now ${shortAddress(p.current)}` : 'None now'}
        value={text}
        onChange={setText}
      />
      {problem && <p className="problem">{problem}</p>}
      {address === p.me && <p className="hint">That is the owner wallet, which can already pause.</p>}
      <Primary p={p} label={removing ? 'Remove guardian' : 'Set guardian'} disabled={!ready} onClick={() => void submit()} />
      <p className="fine">
        The guardian can pause the pool and lower the deposit cap on {contractNames(p.contracts.map((c) => c.name))}. It
        cannot resume trading, raise the cap or change anything else. Use a second wallet you can reach quickly. Leave
        the field empty to remove the guardian.
      </p>
    </>
  );
}

function HandoverForm(p: ActionProps & { contracts: Role[]; me: string; done: () => void }) {
  const [text, setText] = useState('');
  const address = parseAddress(text);
  const problem =
    text.trim() !== '' && address === null ? 'That is not a Starknet address.' : address === p.me ? 'That is this wallet.' : null;
  const ready = p.canSign && address !== null && problem === null;

  async function submit() {
    if (address === null) return;
    const ok = await p.run('Propose new owner', async () => ({
      kind: 'public',
      calls: transferOwnershipCalls(
        p.contracts.map((c) => c.address),
        address,
      ),
    }));
    if (ok) p.done();
  }

  return (
    <>
      <AddressBox label="New owner" side={contractNames(p.contracts.map((c) => c.name))} value={text} onChange={setText} />
      {problem && <p className="problem">{problem}</p>}
      <Primary p={p} label="Propose new owner" disabled={!ready} onClick={() => void submit()} />
      <p className="fine">
        Nothing changes until the new owner accepts from its own wallet, so a mistyped address cannot take control.
        Until then this wallet stays the owner and can cancel. Before mainnet, hand over to a multisig account.
      </p>
    </>
  );
}

function CapForm(p: ActionProps & { done: () => void; lowerOnly?: boolean }) {
  const { market, state } = p;
  const [text, setText] = useState('');
  const cap = parseUnits(text);
  const problem = p.lowerOnly && cap !== null && cap > state.cap ? 'The guardian can only lower the cap.' : null;
  const ready = p.canSign && cap !== null && problem === null;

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
          <NumberField label="New cap" text={text} setText={setText} />
          <span className="token-static">xSTRK</span>
        </span>
      </label>
      {problem && <p className="problem">{problem}</p>}
      {cap !== null && cap <= state.supply && (
        <p className="hint">At or below what is deposited, this stops new deposits. Withdrawals keep working.</p>
      )}
      <Primary p={p} label="Set cap" typed={text} disabled={!ready} onClick={() => void submit()} />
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
          <NumberField label="New fee" text={text} setText={setText} />
          <span className="token-static">%</span>
        </span>
      </label>
      {problem && <p className="problem">{problem}</p>}
      <Primary p={p} label="Set fee" typed={text} disabled={!ready} onClick={() => void submit()} />
      <p className="fine">The share of YT's xSTRK yield the treasury takes when holders claim. It applies to every claim after the change, including yield earned before it.</p>
    </>
  );
}

export function AddLiquidity(p: ActionProps & { pool: PoolState; activity: Activity; done: () => void }) {
  const { market, state, pool, activity } = p;
  const supply = supplyOf(p);
  const spend = useSpend(p);
  const quote = useMemo(() => quoteAddLiquidity(pool, state.index, spend.sy), [pool, state.index, spend.sy]);
  const problem = pool.paused ? 'The pool is paused for now.' : spend.problem;
  const ready = p.canSign && !!p.holder && spend.amount !== null && spend.amount > 0n && problem === null && quote.lp > 0n;

  async function submit() {
    const holder = p.holder;
    const amount = spend.amount;
    if (!holder || amount === null || !market.pool) return;
    const poolAddress = market.pool;
    const ok = await p.run('Add liquidity', async () => {
      const [fresh, freshState, sy] = await Promise.all([loadPoolState(poolAddress), loadMarketState(market), spend.exactSy()]);
      const { lp } = quoteAddLiquidity(fresh, freshState.index, sy);
      holdTo(lp, less(quote.lp, SLIPPAGE_BPS.sell));
      return spend.wrap(holder, addLiquidityCalls(market, holder, spend.source.token, amount, less(lp, SLIPPAGE_BPS.sell)));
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
      <Primary p={p} label="Add liquidity" typed={spend.text} disabled={!ready} onClick={() => void submit()} />
      {spend.feeNote}
      <p className="fine">
        Part of your deposit becomes PT to match the pool. You keep the YT, which earns xSTRK yield on its own.
        {supply && ` ${breakdown(supply, activity, state.rate)}`}
      </p>
      {spend.sheet}
    </>
  );
}

export function RemoveLiquidity(p: ActionProps & { pool: PoolState; done: () => void }) {
  const { market, state, pool, mode } = p;
  const [text, setText] = useState('');
  const [keep, setKeep] = useState(false);
  const amount = parseUnits(text);
  const lp = p.held?.lp;
  const out = quoteRemoveLiquidity(pool, amount ?? 0n);
  const over = lp !== undefined && amount !== null && amount > lp;
  const ready = p.canSign && !!p.holder && lp !== undefined && amount !== null && amount > 0n && !over;
  // Trades move the split between xSTRK and PT, so the two are weighed together.
  const value = (o: { sy: bigint; pt: bigint }, s: PoolState) => o.sy + fairSy(s, state.index, Math.floor(Date.now() / 1000), o.pt, 0n);

  async function submit() {
    const holder = p.holder;
    const user = p.user;
    if (!holder || !user || amount === null || !market.pool) return;
    const poolAddress = market.pool;
    const ok = await p.run('Withdraw liquidity', async () => {
      const poolNow = await loadPoolState(poolAddress);
      const fresh = quoteRemoveLiquidity(poolNow, amount);
      holdTo(value(fresh, poolNow), less(value(out, pool), SLIPPAGE_BPS.sell));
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
        side={heldSide(p, 'Held', lp, setText)}
        token={<StaticToken kind="lp" label="LP" />}
      />
      <Joint />
      <QuoteBox label="You get" amount={out.sy} unit="xSTRK" note={`and ${formatRounded(out.pt, 2)} PT`} />
      {mode === 'private' && <KeepChoice keep={keep} setKeep={setKeep} />}
      {over && <p className="problem">More LP than you hold.</p>}
      <Primary p={p} label="Withdraw liquidity" typed={text} disabled={!ready} onClick={() => void submit()} />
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
  const strk = formatSmall((activity.lpFeesSy * rate) / ONE);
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
      ? ` Swap fees come on top: ${formatSmall((activity.lpFeesSy * rate) / ONE)} STRK to suppliers in the last ${FEE_DAYS} days.`
      : ' Swap fees come on top.';
  return (
    `The estimate is ${formatRate(earnings.fromYield)} from xSTRK yield on the ${sy}% of the pool in xSTRK (${pace}) ` +
    `and ${formatRate(earnings.fromFixed)} from the fixed rate on the ${100 - sy}% in PT.${feeNote} ` +
    'Estimates move with rates and trades. Rates are in STRK, not dollars.'
  );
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
