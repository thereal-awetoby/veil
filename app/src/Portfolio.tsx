import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Call } from 'starknet';
import { Fact, KeepChoice, Owned, Primary, earnsNothing, underText, type ActionProps, type ActionSub, type ActionTab } from './Actions';
import { NETWORK_NAME, SLIPPAGE_BPS } from './config';
import { EndedCard, paysOut } from './Ended';
import { History, usePast, useSeen, type Activity, type Past } from './History';
import { AddLiquidity, RemoveLiquidity } from './Market';
import { PrivateBalance } from './Private';
import {
  breaksEvenAt,
  fairSy,
  less,
  lpEarnings,
  ptPrice,
  quoteRemoveLiquidity,
  quoteSellPt,
  quoteSellYt,
  ytBreakEven,
  type PoolState,
} from './lib/amm';
import { basisOf, boughtIn, costOf, lockedRate, type Basis } from './lib/basis';
import {
  claimCalls,
  loadMarketState,
  loadOwners,
  loadPoolState,
  readClaimable,
  redeemCalls,
  sellPtCalls,
  sellYtCalls,
  syFromPy,
  toAddress,
  unwrapCalls,
  type Balances,
  type MarketState,
} from './lib/chain';
import { Stop, holdTo } from './lib/errors';
import { exitPlan } from './lib/leave';
import { moveToPrivate, runInShadow } from './lib/private';
import {
  ONE,
  daysUntil,
  formatDate,
  formatFloat,
  formatPercent,
  formatRate,
  formatRounded,
  formatSmall,
  formatSpan,
  formatUnits,
  toFloat,
} from './lib/units';
import { IconEye, IconEyeOff, Sheet, TokenMark, type TokenKind } from './ui';

/** Opens a tab of the action panel, on one side of it, in this market. */
type Open = (tab: ActionTab, side?: ActionSub | null) => void;

type Props = ActionProps & { open: Open };

type PortfolioProps = ActionProps & {
  /** One for each market whose figures are in. */
  every: ActionProps[];
  /** What the retired deployment still owes this address, in STRK. Null until it has been read. */
  retired: bigint | null;
  open: (tab: ActionTab, side: ActionSub | null, yt: string) => void;
  activity: Activity[];
};

/** The holder's PT in open offers. It stays theirs until someone buys it. */
function onOffer({ holder, offers }: ActionProps): bigint {
  const me = holder ? toAddress(holder) : null;
  return (offers ?? []).reduce((sum, o) => (o.maker === me ? sum + o.ptLeft : sum), 0n);
}

const holdsAny = (p: ActionProps) => !!p.held && p.held.pt + p.held.yt + p.held.lp + p.held.claimable + onOffer(p) > 0n;

const now = () => Math.floor(Date.now() / 1000);

export function Portfolio({ every, retired, open, activity, ...p }: PortfolioProps) {
  const top = useSeen();
  const [listed, setListed] = useState(false);
  // What a position cost is only in the history, so that is read for anyone who holds one.
  const invested = every.some((m) => !m.state.expired && m.held !== null && m.held.pt + m.held.yt + onOffer(m) > 0n);
  const past = usePast(p, every, listed || (top.seen && invested));
  if (!p.user) {
    return (
      <div className="empty">
        <p>Connect a wallet to see what you hold and what is due at maturity.</p>
        <button type="button" className="primary compact" onClick={p.connect}>
          Connect wallet
        </button>
      </div>
    );
  }
  // What comes due first is on top, as in the picker.
  const running = every.filter((m) => !m.state.expired).sort((a, b) => a.market.expiry - b.market.expiry);
  const ended = every.filter((m) => m.state.expired && paysOut(m));
  const holding = running.filter(holdsAny);
  return (
    <>
      {!p.held && (
        <div className="empty">
          <p className="flush">Reading what {p.mode === 'private' ? 'your shadow account' : 'your wallet'} holds…</p>
        </div>
      )}
      <Summary {...p} every={every} retired={retired} past={past} seen={top.ref} />
      {ended.map((m) => (
        <EndedCard key={m.market.yt} {...m} running={running} />
      ))}
      {p.held && holding.length === 0 && ended.length === 0 && (
        <section className="list" aria-label="Positions">
          <h2 className="list-title">Positions</h2>
          <p className="fine flush">
            No PT, YT or pool liquidity yet. Lock a rate to get PT, which pays 1 STRK each{' '}
            {running.length === 1 ? `on ${formatDate(running[0].market.expiry)}` : 'at maturity'}.
          </p>
          <div className="position-actions">
            <button type="button" className="pill accent" onClick={() => open('lock', null, (running[0] ?? p).market.yt)}>
              Lock a rate
            </button>
          </div>
        </section>
      )}
      {holding.map((m) => (
        <section key={m.market.yt} aria-label={`Ends ${formatDate(m.market.expiry)}`}>
          {every.length > 1 && (
            <h2 className="group-title">
              {formatSpan(m.market.expiry)} left, until {formatDate(m.market.expiry)}
            </h2>
          )}
          <Positions {...m} past={past} open={(tab, side = null) => open(tab, side, m.market.yt)} />
        </section>
      ))}
      <Holdings {...p} />
      {p.mode === 'private' && <PrivateBalance {...p} />}
      {p.holder && <History mode={p.mode} past={past} activity={activity} worth={stillIn(every, retired)} onSeen={() => setListed(true)} />}
    </>
  );
}

/* What each holding is worth now, at the pool's prices, in STRK. */

type Worth = { pt: bigint; offered: bigint; yt: bigint; lp: bigint; claim: bigint };

/** STRK per PT now: 1 at maturity, the pool's price before it, or null with no pool to price it. */
function ptValue(state: MarketState, pool: PoolState | null, at: number): bigint | null {
  if (state.expired) return ONE;
  if (!pool) return null;
  return BigInt(Math.round(ptPrice(pool, at) * 1e9)) * 10n ** 9n;
}

/** Null when there is PT or YT and no pool to price it. */
function worth(p: ActionProps, held: Balances, at: number): Worth | null {
  const { state, pool } = p;
  const listed = onOffer(p);
  const asStrk = (sy: bigint) => (sy * state.rate) / ONE;
  const claim = asStrk(held.claimable);
  const price = ptValue(state, pool, at);
  if (price === null) return held.pt + held.yt + listed > 0n ? null : { pt: 0n, offered: 0n, yt: 0n, lp: 0n, claim };
  const pt = (held.pt * price) / ONE;
  // One PT and one YT redeem for 1 STRK of xSTRK before maturity, so YT is worth the rest.
  const yt = state.expired ? 0n : (held.yt * (ONE - price)) / ONE;
  const lp =
    pool && pool.totalLp > 0n && held.lp > 0n
      ? (held.lp * (asStrk(pool.totalSy) + (pool.totalPt * price) / ONE)) / pool.totalLp
      : 0n;
  return { pt, offered: (listed * price) / ONE, yt, lp, claim };
}

const partsOf = (every: ActionProps[]) => {
  const at = now();
  return every.flatMap((m) => (m.held ? [worth(m, m.held, at)] : []));
};

/** What is still in Veil, in every market and the retired deployment. Null until it is all read and priced. */
function stillIn(every: ActionProps[], retired: bigint | null): bigint | null {
  if (retired === null || every.some((m) => !m.held || (m.market.board && !m.offers))) return null;
  let total = retired;
  for (const w of partsOf(every)) {
    if (!w) return null;
    total += w.pt + w.offered + w.yt + w.lp + w.claim;
  }
  return total;
}

/** What the PT or YT of a market cost its holder. */
type Cost = Basis | 'reading' | 'unknown';

function costIn(past: Past, market: string, token: 'pt' | 'yt', holds: bigint): Cost {
  if (!past.whole) return past.unknown ? 'unknown' : 'reading';
  const basis = basisOf(past.whole, market, token);
  const found = boughtIn(basis) + basis.unpriced;
  const gap = found > holds ? found - holds : holds - found;
  // It must account for what is held. Right after a trade the history can be a step behind.
  if (gap * 1000n > holds) return past.complete ? 'unknown' : 'reading';
  return basis;
}

function Summary(props: ActionProps & { every: ActionProps[]; retired: bigint | null; past: Past; seen: (node: HTMLElement | null) => void }) {
  const { every, retired, past, seen, ...p } = props;
  const { held, state } = p;
  if (!held) return null;
  const parts = partsOf(every);
  const sum = (of: (w: Worth) => bigint) => parts.reduce((total, w) => total + (w ? of(w) : 0n), 0n);
  const priced = parts.every((w) => w !== null);
  const [pt, offered, yt, lp, claim] = [
    sum((w) => w.pt),
    sum((w) => w.offered),
    sum((w) => w.yt),
    sum((w) => w.lp),
    sum((w) => w.claim),
  ];
  // STRK, xSTRK and SY are the same tokens in every market, so they count once.
  const loose = held.strk + ((held.xstrk + held.sy) * state.rate) / ONE;
  const inShadow = p.mode === 'private';
  // Everything locked, whatever its maturity: what it pays, the rate it was locked at, and what comes first.
  const locked = every.flatMap((m) => {
    const owned = m.state.expired || !m.held ? 0n : m.held.pt + onOffer(m);
    return owned > 0n ? [{ m, owned, cost: costIn(past, m.market.yt, 'pt', owned) }] : [];
  });
  const due = locked.reduce((total, l) => total + l.owned, 0n);
  const next = locked.reduce<number | null>((first, l) => (first === null || l.m.market.expiry < first ? l.m.market.expiry : first), null);
  const rate = lockedRate(locked.flatMap(({ m, cost }) => (typeof cost === 'object' ? cost.lots.map((l) => ({ ...l, expiry: m.market.expiry })) : [])));
  return (
    <section className="list summary" aria-label="Worth now" ref={seen}>
      <div className="list-head">
        <h2 className="list-title">{inShadow ? 'Shadow account, worth now' : 'Worth now'}</h2>
        <button type="button" className="icon-button" aria-pressed={p.hidden} aria-label="Hide amounts" onClick={() => p.setHidden(!p.hidden)}>
          {p.hidden ? <IconEyeOff /> : <IconEye />}
        </button>
      </div>
      <div className="hero-figure own">
        {priced && retired !== null ? formatRounded(pt + offered + yt + lp + claim + loose + retired, 2) : '–'}{' '}
        <span className="unit">STRK</span>
      </div>
      <p className="fine flush">
        {priced ? 'At the pool’s prices, before fees and price impact. Rates are in STRK, not dollars.' : 'PT and YT are priced once the pool is set up.'}
      </p>
      {due > 0n && next !== null && (
        <dl className="facts split lead">
          <Fact term="Due at maturity">
            <span className="own">{formatRounded(due, 2)}</span>
          </Fact>
          <Fact term="Locked at">{rate !== null ? `${formatRate(rate)} a year` : locked.some((l) => l.cost === 'reading') ? 'Reading…' : '–'}</Fact>
          <Fact term={locked.length > 1 ? 'Next one due' : 'Due on'}>{formatDate(next)}</Fact>
          <Fact term="Time left">{timeLeft(next)}</Fact>
        </dl>
      )}
      {priced && (
        <dl className="facts split own">
          {pt > 0n && <Fact term="PT">{formatRounded(pt, 2)}</Fact>}
          {offered > 0n && <Fact term="PT on offer">{formatRounded(offered, 2)}</Fact>}
          {yt > 0n && <Fact term="YT">{formatRounded(yt, 2)}</Fact>}
          {lp > 0n && <Fact term="Pool liquidity">{formatRounded(lp, 2)}</Fact>}
          {claim > 0n && <Fact term="Yield to claim">{formatRounded(claim, 4)}</Fact>}
          {retired !== null && retired > 0n && <Fact term="In the first pool">{formatRounded(retired, 2)}</Fact>}
          <Fact term={inShadow ? 'STRK and xSTRK here' : 'STRK and xSTRK'}>{formatRounded(loose, 2)}</Fact>
        </dl>
      )}
    </section>
  );
}

const timeLeft = (expiry: number) => `${daysUntil(expiry)} ${daysUntil(expiry) === 1 ? 'day' : 'days'}`;

/* Positions */

function Positions(p: Props & { past: Past }) {
  const { held, pool, market, past } = p;
  const [sheet, setSheet] = useState<'exit' | 'add' | 'withdraw' | null>(null);
  if (!held) return null;
  const hasPosition = held.pt > 0n || held.yt > 0n || held.claimable > 0n;
  const offered = onOffer(p);

  return (
    <div className="positions">
      {held.pt + offered > 0n && <LockedCard {...p} held={held} offered={offered} cost={costIn(past, market.yt, 'pt', held.pt + offered)} />}
      {(held.yt > 0n || held.claimable > 0n) && <YieldCard {...p} held={held} cost={costIn(past, market.yt, 'yt', held.yt)} />}
      {held.lp > 0n && pool && (
        <LpCard {...p} pool={pool} add={() => setSheet('add')} withdraw={() => setSheet('withdraw')} />
      )}

      {hasPosition && (
        <section className="list exit" aria-label="Exit">
          <div className="list-head">
            <h2 className="list-title">Exit to xSTRK</h2>
            <button type="button" className="pill" disabled={!p.canSign} onClick={() => setSheet('exit')}>
              Exit all
            </button>
          </div>
          <p className="fine flush">
            {p.mode === 'private'
              ? 'Redeem, claim and sell in one private transaction, with the xSTRK sent back to your private balance.'
              : 'Redeem, claim and sell in one transaction. Pool liquidity stays until you withdraw it.'}
          </p>
        </section>
      )}

      {sheet === 'exit' && (
        <Sheet title="Exit all" onClose={() => setSheet(null)}>
          <ExitAll {...p} done={() => setSheet(null)} />
        </Sheet>
      )}
      {sheet === 'add' && pool && (
        <Sheet title="Add liquidity" onClose={() => setSheet(null)}>
          <AddLiquidity {...p} pool={pool} activity={null} done={() => setSheet(null)} />
        </Sheet>
      )}
      {sheet === 'withdraw' && pool && (
        <Sheet title="Withdraw liquidity" onClose={() => setSheet(null)}>
          <RemoveLiquidity {...p} pool={pool} done={() => setSheet(null)} />
        </Sheet>
      )}
    </div>
  );
}

/** What the pool pays for a sale right now, in SY. Null when it cannot take it. */
function saleOf(pool: PoolState | null, quote: (pool: PoolState) => bigint): bigint | null {
  if (!pool || pool.paused) return null;
  try {
    const out = quote(pool);
    return out >= 0n ? out : null;
  } catch {
    return null;
  }
}

const noSale = (pool: PoolState | null) => (pool?.paused ? 'Pool paused' : pool ? 'Too much for the pool at once' : '–');

/** How far one amount is from another, signed. */
function Change({ from, to }: { from: bigint; to: bigint }) {
  const gap = to - from;
  return (
    <span className={gap < 0n ? 'change loss num' : 'change num'}>
      {gap < 0n ? '−' : '+'}
      {formatRounded(gap < 0n ? -gap : gap, 2)}
    </span>
  );
}

/** What is locked until one maturity: what it pays, at which rate, what it sells for and when that breaks even. */
function LockedCard(p: Props & { held: Balances; offered: bigint; cost: Cost }) {
  const { held, state, pool, market, offered, cost } = p;
  const at = now();
  const owned = held.pt + offered;
  const pairs = held.pt < held.yt ? held.pt : held.yt;
  const basis = typeof cost === 'object' && cost.lots.length > 0 ? cost : null;
  const rate = basis ? lockedRate(basis.lots.map((l) => ({ ...l, expiry: market.expiry }))) : null;
  const paid = basis ? costOf(basis) : 0n;
  const bought = basis ? boughtIn(basis) : 0n;
  // Crumbs without a price, from refunds and rounding, do not count.
  const allPriced = basis !== null && basis.unpriced * 1000n < owned;
  const since = basis ? Math.min(...basis.lots.map((l) => l.time)) : null;

  const sale = held.pt > 0n ? saleOf(pool, (from) => quoteSellPt(from, state.index, at, held.pt)) : null;
  const sells = sale === null ? null : (sale * state.rate) / ONE;
  // Only when everything has a price and is in hand can the two sides be compared.
  const compare = allPriced && offered === 0n && sells !== null;
  const back = compare ? breaksEvenAt(toFloat(paid), toFloat(sells), toFloat(owned), market.expiry, at) : null;
  const along = (t: number) => (since === null ? 0 : Math.min(1, Math.max(0, (t - since) / Math.max(1, market.expiry - since))) * 100);

  return (
    <section className="list position-card locked" aria-label="PT">
      <div className="locked-head">
        <div>
          <span className="faint">Due on {formatDate(market.expiry)}</span>
          <div className="hero-figure own">
            {formatRounded(owned, 2)} <span className="unit">STRK</span>
          </div>
        </div>
        <div className="locked-rate">
          <span className="faint">Locked rate</span>
          <div className="hero-figure">
            {rate !== null ? formatRate(rate) : cost === 'reading' ? '…' : '–'}
          </div>
        </div>
      </div>
      <div className="term">
        <div className="term-track" role="img" aria-label={`${timeLeft(market.expiry)} left`}>
          {since !== null && <span className="term-fill" style={{ width: `max(8px, ${along(at)}%)` }} />}
          {back !== null && back > at && <span className="term-tick" style={{ left: `${along(back)}%` }} />}
        </div>
        <div className="term-ends">
          <span>{since !== null ? `Locked ${formatDate(since)}` : 'Each PT pays 1 STRK'}</span>
          <span>{timeLeft(market.expiry)} left</span>
        </div>
      </div>
      <dl className="facts">
        {paid > 0n && (
          <Fact term={allPriced ? 'You put in' : `You put in, for ${formatUnits(bought, 2)} PT`}>
            <span className="own">{formatRounded(paid, 2)} STRK</span>
          </Fact>
        )}
        {held.pt > 0n && (
          <Fact term="Sells now for">
            {sells !== null ? (
              <span className="own">
                {formatRounded(sells, 2)} STRK{compare && <Change from={paid} to={sells} />}
              </span>
            ) : (
              noSale(pool)
            )}
          </Fact>
        )}
        {compare && (
          <Fact term="Break-even if you sell early">{back === null ? 'Only at maturity' : back <= at ? 'Reached' : `From ${formatDate(Math.ceil(back))}`}</Fact>
        )}
        {offered > 0n && (
          <Fact term="On offer, yours until it sells">
            <span className="own">{formatUnits(offered, 2)} PT</span>
          </Fact>
        )}
      </dl>
      {typeof cost === 'object' && !allPriced && (
        <p className="fine">
          <span className="own">{formatUnits(cost.unpriced, 2)} PT</span> here came from a split, withdrawn liquidity or another address, so {basis ? 'it is not in the locked rate.' : 'it has no locked rate of its own.'}
        </p>
      )}
      {cost === 'unknown' && <p className="fine">What this cost could not be worked out from the history right now.</p>}
      {state.rate < state.index && (
        <p className="warn">
          The xSTRK rate is below its high of {formatUnits(state.index)} STRK. At today's rate your PT redeems for{' '}
          <span className="own">{formatUnits((owned * state.rate) / state.index, 2)} STRK</span>, and YT earns nothing until it recovers.
        </p>
      )}
      <div className="position-actions">
        {pool && held.pt > 0n && (
          <button type="button" className="pill" disabled={!p.canSign || pool.paused} onClick={() => p.open('redeem', 'sell')}>
            Sell PT
          </button>
        )}
        {pairs > 0n && (
          <button type="button" className="pill" disabled={!p.canSign} onClick={() => p.open('redeem', 'redeem')}>
            Redeem
          </button>
        )}
        <button type="button" className="pill" onClick={() => p.open('lock')}>
          Lock more
        </button>
        {offered > 0n && (
          <button type="button" className="pill" onClick={p.showOffers}>
            See your offers
          </button>
        )}
      </div>
    </section>
  );
}

/** YT until one maturity: what it cost, what it has earned, and the xSTRK yield that would pay for it. */
function YieldCard(p: Props & { held: Balances; cost: Cost }) {
  const { held, state, pool, market, cost } = p;
  const at = now();
  const due = formatDate(market.expiry);
  const asStrk = (sy: bigint) => (sy * state.rate) / ONE;
  const sale = held.yt > 0n ? saleOf(pool, (from) => quoteSellYt(from, state.index, at, held.yt)) : null;
  const basis = typeof cost === 'object' && cost.lots.length > 0 && cost.unpriced * 1000n < held.yt ? cost : null;
  const paid = basis ? costOf(basis) : null;
  const earned = asStrk(held.claimable) + (basis?.claimed ?? 0n);
  const short = paid === null ? null : paid - earned;
  const needs = short !== null && short > 0n ? ytBreakEven(short, held.yt, state.feeRate, market.expiry, at) : null;
  return (
    <PositionCard kind="yt" title="YT" amount={held.yt} unit="YT" note={`Each collects the xSTRK yield on 1 STRK until ${due}`}>
      <dl className="facts">
        {paid !== null && (
          <Fact term="You put in">
            <span className="own">{formatRounded(paid, 2)} STRK</span>
          </Fact>
        )}
        <Fact term="Yield earned, to claim">
          <span className="own">{formatUnits(held.claimable, 4)} xSTRK</span>
        </Fact>
        {basis && basis.claimed > 0n && (
          <Fact term="Claimed so far">
            <span className="own">{formatRounded(basis.claimed, 4)} STRK</span>
          </Fact>
        )}
        {held.yt > 0n && (
          <Fact term="Sells now for">{sale !== null ? <span className="own">{formatRounded(asStrk(sale), 2)} STRK</span> : noSale(pool)}</Fact>
        )}
        {short !== null && (
          <Fact term="Breaks even">{needs === null ? 'It has paid for itself' : `If xSTRK yields ${formatRate(needs)} a year from here`}</Fact>
        )}
      </dl>
      {held.yt > 0n && <YieldPace {...p} yt={held.yt} />}
      <div className="position-actions">
        <button
          type="button"
          className={held.claimable > 0n ? 'pill accent' : 'pill'}
          disabled={!p.canSign || held.claimable === 0n}
          onClick={() => p.open('claim')}
        >
          Claim yield
        </button>
        {pool && held.yt > 0n && (
          <button type="button" className="pill" disabled={!p.canSign || pool.paused} onClick={() => p.open('trade', 'sell')}>
            Sell YT
          </button>
        )}
      </div>
    </PositionCard>
  );
}

function PositionCard(props: { kind: TokenKind; title: string; amount: bigint; unit: string; note: ReactNode; children: ReactNode }) {
  return (
    <section className="list position-card" aria-label={props.title}>
      <div className="position-card-head">
        <TokenMark kind={props.kind} />
        <div className="token-name">
          <span>{props.title}</span>
          <span className="faint">{props.note}</span>
        </div>
        <span className="position-amount num own">
          {formatUnits(props.amount, 2)} <span className="unit">{props.unit}</span>
        </span>
      </div>
      {props.children}
    </section>
  );
}

/** What YT earns at last month's xSTRK pace, after the fee. */
function YieldPace(p: Props & { yt: bigint }) {
  const { state, pace, market } = p;
  if (pace === null) return null;
  if (earnsNothing(p)) {
    return <p className="fine">On {NETWORK_NAME} xSTRK earns nothing, so this YT earns nothing. On {p.elsewhere} it would.</p>;
  }
  if (pace <= 0) {
    return <p className="fine">xSTRK earned nothing over the last month, so this YT earned nothing either.</p>;
  }
  const days = daysUntil(market.expiry);
  const kept = 1 - Number((state.feeRate * 10000n) / ONE) / 10000;
  const perMonth = (Number(p.yt) / 1e18) * (Math.pow(1 + pace, 30 / 365) - 1) * kept;
  const toMaturity = (Number(p.yt) / 1e18) * (Math.pow(1 + pace, days / 365) - 1) * kept;
  return (
    <p className="fine">
      At last month's xSTRK pace, {formatRate(pace)} a year, it earns about <Owned text={formatFloat(perMonth)} /> STRK a month, or{' '}
      <Owned text={formatFloat(toMaturity)} /> STRK by maturity, after the {formatPercent(state.feeRate)} fee.
    </p>
  );
}

function LpCard(p: Props & { pool: PoolState; add: () => void; withdraw: () => void }) {
  const { held, pool, state, pace } = p;
  const lp = held?.lp ?? 0n;
  const out = quoteRemoveLiquidity(pool, lp);
  const value = ((out.sy + fairSy(pool, state.index, now(), out.pt, 0n)) * state.rate) / ONE;
  const earns = lpEarnings(pool, state.rate, now(), pace ?? 0);
  return (
    <PositionCard kind="lp" title="Pool liquidity" amount={lp} unit="LP" note={<Owned text={`${formatPercent((lp * ONE) / pool.totalLp)} of the pool`} />}>
      <dl className="facts">
        <Fact term="Worth now">
          <span className="own">{formatRounded(value, 2)} STRK</span>
        </Fact>
        <Fact term="Withdraws for">
          <span className="own">
            {formatRounded(out.sy, 2)} xSTRK and {formatRounded(out.pt, 2)} PT
          </span>
        </Fact>
        {pace !== null && <Fact term="Earns">About {formatRate(earns.total)} a year + fees</Fact>}
      </dl>
      <div className="position-actions">
        <button type="button" className="pill" disabled={pool.paused} onClick={p.add}>
          Add
        </button>
        <button type="button" className="pill" disabled={!p.canSign} onClick={p.withdraw}>
          Withdraw
        </button>
      </div>
    </PositionCard>
  );
}

function ExitAll(p: Props & { done: () => void }) {
  const { market, state, pool, held, mode } = p;
  const [keep, setKeep] = useState(false);
  const plan = useMemo(() => (held ? exitPlan(held, state, pool, now()) : null), [held, state, pool]);
  if (!held || !plan) return null;
  const asStrk = (sy: bigint) => formatRounded((sy * state.rate) / ONE, 2);
  const leftPt = plan.sellPt > 0n && plan.ptOut === null ? plan.sellPt : 0n;
  const leftYt = plan.sellYt > 0n && plan.ytOut === null ? plan.sellYt : 0n;
  const ready = p.canSign && !!p.holder && plan.total > 0n;
  // How far the sale of what has no pair pays under the pool's current price.
  const sale = (plan.ptOut ?? 0n) + (plan.ytOut ?? 0n);
  const fair = pool && sale > 0n ? fairSy(pool, state.index, now(), plan.sellPt, plan.sellYt) : 0n;
  const under = fair > 0n ? 1 - Number((sale * 10000n) / fair) / 10000 : 0;

  async function submit() {
    const holder = p.holder;
    const user = p.user;
    if (!holder || !user || !held || !plan) return;
    const ok = await p.run('Exit all', async () => {
      const [latest, fresh] = await Promise.all([loadMarketState(market), market.pool ? loadPoolState(market.pool) : Promise.resolve(null)]);
      const current = exitPlan(held, latest, fresh, now());
      holdTo(current.total, less(plan.total, SLIPPAGE_BPS.sell));
      const calls: Call[] = [];
      // Redeem first: it settles the yield, which the claim then pays out with the rest.
      if (current.pairs > 0n) calls.push(...redeemCalls(market, holder, current.pairs, syFromPy(current.pairs, latest.index)));
      if (current.claim > 0n) calls.push(...claimCalls(market, holder, await readClaimable(market, holder)));
      if (current.ptOut !== null) calls.push(...sellPtCalls(market, holder, current.sellPt, less(current.ptOut, SLIPPAGE_BPS.sell)));
      if (current.ytOut !== null) calls.push(...sellYtCalls(market, holder, current.sellYt, less(current.ytOut, SLIPPAGE_BPS.sell)));
      if (calls.length === 0) throw new Stop('There is nothing to exit right now.');
      return mode === 'private' ? { kind: 'private', actions: runInShadow(market, user, calls, keep) } : { kind: 'public', calls };
    });
    if (ok) p.done();
  }

  return (
    <>
      <dl className="facts steps">
        {plan.pairs > 0n && (
          <Fact term={`Redeem ${formatUnits(plan.pairs, 2)} PT + YT`}>{formatRounded(plan.pairsOut, 4)} xSTRK</Fact>
        )}
        {plan.claim > 0n && <Fact term="Claim the yield">{formatRounded(plan.claim, 4)} xSTRK</Fact>}
        {plan.ptOut !== null && <Fact term={`Sell ${formatUnits(plan.sellPt, 2)} PT`}>{formatRounded(plan.ptOut, 4)} xSTRK</Fact>}
        {plan.ytOut !== null && <Fact term={`Sell ${formatUnits(plan.sellYt, 2)} YT`}>{formatRounded(plan.ytOut, 4)} xSTRK</Fact>}
      </dl>
      <div className="box quiet first">
        <div className="box-line">
          <span>You get</span>
        </div>
        <div className="quote">
          {formatRounded(plan.total, 4)} <span className="unit">xSTRK</span>
        </div>
        <div className="box-line">
          <span>Worth {asStrk(plan.total)} STRK today</span>
        </div>
      </div>
      {(leftPt > 0n || leftYt > 0n) && (
        <p className="hint">
          {leftPt > 0n ? `${formatUnits(leftPt, 2)} PT` : `${formatUnits(leftYt, 2)} YT`} stays where it is:{' '}
          {pool?.paused ? 'the pool is paused.' : 'the pool cannot take it right now.'}
        </p>
      )}
      {mode === 'private' && <KeepChoice keep={keep} setKeep={setKeep} />}
      <Primary p={p} label="Exit all" disabled={!ready} onClick={() => void submit()} />
      {under > (plan.ptOut !== null ? 0.02 : 0.1) && <p className="hint">{underText(under)}</p>}
      <p className="fine">
        Selling uses a {Number(SLIPPAGE_BPS.sell) / 100}% price limit. Pool liquidity is not touched. Selling before
        maturity gives up the fixed rate for the time left.
      </p>
    </>
  );
}

/* Loose tokens */

function Holdings(p: ActionProps) {
  const { market, state, held, mode } = p;
  const inShadow = mode === 'private';
  const busy = !p.canSign;
  const treasury = useIsTreasury(p, !!held && held.sy > 0n && !inShadow);

  function unwrap() {
    const holder = p.holder;
    const user = p.user;
    if (!held || !holder || !user) return;
    void p.run('Unwrap', async () => {
      const calls = unwrapCalls(market, holder, held.sy);
      return inShadow ? { kind: 'private', actions: runInShadow(market, user, calls, false) } : { kind: 'public', calls };
    });
  }

  function sweep(token: string) {
    const holder = p.holder;
    const user = p.user;
    if (!holder || !user) return;
    void p.run('Move to private balance', async () => ({ kind: 'private', actions: moveToPrivate(token, user, holder) }));
  }

  if (!held) return null;
  return (
    <section className="list" aria-label={inShadow ? 'In the shadow account' : 'In your wallet'}>
      <h2 className="list-title">{inShadow ? 'In the shadow account' : 'In your wallet'}</h2>
      <TokenRow kind="strk" name="STRK" amount={held.strk}>
        {inShadow && held.strk > 0n && (
          <button type="button" className="pill" disabled={busy} onClick={() => sweep(market.strk)}>
            Move to private balance
          </button>
        )}
      </TokenRow>
      <TokenRow kind="xstrk" name="xSTRK" amount={held.xstrk} worth={(held.xstrk * state.rate) / ONE}>
        {inShadow && held.xstrk > 0n && (
          <button type="button" className="pill" disabled={busy} onClick={() => sweep(market.xstrk)}>
            Move to private balance
          </button>
        )}
      </TokenRow>
      {held.sy > 0n && (
        <TokenRow kind="sy" name="SY" amount={held.sy} worth={(held.sy * state.rate) / ONE} note={treasury ? 'Fees paid to you as the treasury' : undefined}>
          <button type="button" className="pill" disabled={busy} onClick={unwrap}>
            Unwrap to xSTRK
          </button>
        </TokenRow>
      )}
      {inShadow && (
        <p className="fine">
          Anyone can see this account's balances and activity. What stays hidden is that it belongs to your wallet.{' '}
          <button type="button" className="text-button" onClick={p.explainPrivacy}>
            What stays private
          </button>
        </p>
      )}
    </section>
  );
}

/** The router never leaves SY with users, so loose SY is usually the treasury's fees. Read only when needed. */
function useIsTreasury(p: ActionProps, needed: boolean): boolean {
  const [is, setIs] = useState(false);
  const { market, user } = p;
  useEffect(() => {
    if (!needed || !user) return;
    let live = true;
    loadOwners(market).then(
      (o) => {
        const me = toAddress(user);
        if (live) setIs(o.ytTreasury === me || o.poolTreasury === me);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [needed, market, user]);
  return needed && is;
}

function TokenRow(props: {
  kind: TokenKind;
  name: string;
  amount: bigint;
  worth?: bigint;
  note?: string;
  children?: ReactNode;
}) {
  return (
    <div className="token-row">
      <TokenMark kind={props.kind} />
      <div className="token-name">
        <span>{props.name}</span>
        {props.worth !== undefined && props.amount > 0n && <span className="faint own">{formatSmall(props.worth)} STRK</span>}
        {props.note && <span className="faint">{props.note}</span>}
      </div>
      <div className="token-side">
        <span className="num own">{formatUnits(props.amount, 4)}</span>
        {props.children}
      </div>
    </div>
  );
}
