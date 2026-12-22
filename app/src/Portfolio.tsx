import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Call } from 'starknet';
import {
  AmountBox,
  Fact,
  KeepChoice,
  MaxButton,
  Primary,
  StaticToken,
  earnsNothing,
  underText,
  type ActionProps,
  type ActionSub,
  type ActionTab,
} from './Actions';
import { FEE_RESERVE, NETWORK_NAME, SLIPPAGE_BPS } from './config';
import { EndedCard, paysOut } from './Ended';
import { History, type Activity } from './History';
import { AddLiquidity, RemoveLiquidity } from './Market';
import {
  fairSy,
  less,
  lpEarnings,
  ptPrice,
  quoteRemoveLiquidity,
  quoteSellPt,
  quoteSellYt,
  type PoolState,
} from './lib/amm';
import {
  claimCalls,
  loadBalances,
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
import { moveToPrivate, runInShadow, shield } from './lib/private';
import {
  ONE,
  daysUntil,
  formatDate,
  formatFloat,
  formatPercent,
  formatRate,
  formatRounded,
  formatSmall,
  formatUnits,
  parseUnits,
  toInputText,
} from './lib/units';
import { Sheet, TokenMark, type TokenKind } from './ui';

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
  const running = every.filter((m) => !m.state.expired);
  const ended = every.filter((m) => m.state.expired && paysOut(m));
  const holding = running.filter(holdsAny);
  return (
    <>
      {!p.held && (
        <div className="empty">
          <p className="flush">Reading what {p.mode === 'private' ? 'your shadow account' : 'your wallet'} holds…</p>
        </div>
      )}
      <Summary {...p} every={every} retired={retired} />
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
          {every.length > 1 && <h2 className="group-title">Ends {formatDate(m.market.expiry)}</h2>}
          <Positions {...m} open={(tab, side = null) => open(tab, side, m.market.yt)} />
        </section>
      ))}
      <Holdings {...p} />
      {p.mode === 'private' && <PrivateBalance {...p} />}
      <History key={`${p.mode}:${p.holder ?? ''}`} {...p} every={every} activity={activity} worth={invested(every, retired)} />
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
function invested(every: ActionProps[], retired: bigint | null): bigint | null {
  if (retired === null || every.some((m) => !m.held || (m.market.board && !m.offers))) return null;
  let total = retired;
  for (const w of partsOf(every)) {
    if (!w) return null;
    total += w.pt + w.offered + w.yt + w.lp + w.claim;
  }
  return total;
}

function Summary({ every, retired, ...p }: ActionProps & { every: ActionProps[]; retired: bigint | null }) {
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
  return (
    <section className="list summary" aria-label="Worth now">
      <h2 className="list-title">{inShadow ? 'Shadow account, worth now' : 'Worth now'}</h2>
      <div className="hero-figure">
        {priced && retired !== null ? formatRounded(pt + offered + yt + lp + claim + loose + retired, 2) : '–'}{' '}
        <span className="unit">STRK</span>
      </div>
      <p className="fine flush">
        {priced ? 'At the pool’s prices, before fees and price impact. Rates are in STRK, not dollars.' : 'PT and YT are priced once the pool is set up.'}
      </p>
      {priced && (
        <dl className="facts split">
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

/* Positions */

function Positions(p: Props) {
  const { held, state, pool, market } = p;
  const [sheet, setSheet] = useState<'exit' | 'add' | 'withdraw' | null>(null);
  if (!held) return null;
  const at = now();
  const due = formatDate(market.expiry);
  const asStrk = (sy: bigint) => formatRounded((sy * state.rate) / ONE, 2);
  const busy = !p.canSign;
  const quote = (f: () => bigint) => {
    try {
      const out = f();
      return out >= 0n ? out : null;
    } catch {
      return null;
    }
  };
  const tradable = !!pool && !pool.paused;
  const ptOut = tradable && held.pt > 0n ? quote(() => quoteSellPt(pool, state.index, at, held.pt)) : null;
  const ytOut = tradable && held.yt > 0n ? quote(() => quoteSellYt(pool, state.index, at, held.yt)) : null;
  const noQuote = pool?.paused ? 'Pool paused' : tradable ? 'Too much for the pool at once' : '–';
  const pairs = held.pt < held.yt ? held.pt : held.yt;
  const hasPosition = held.pt > 0n || held.yt > 0n || held.claimable > 0n;
  const offered = onOffer(p);

  return (
    <div className="positions">
      {held.pt > 0n && (
        <PositionCard kind="pt" title="PT" amount={held.pt} unit="PT" note={`Pays 1 STRK each on ${due}`}>
          <dl className="facts">
            <Fact term="Due at maturity">{formatRounded(held.pt, 2)} STRK</Fact>
            <Fact term="Sells now for">{ptOut !== null ? `${formatRounded(ptOut, 2)} xSTRK, ${asStrk(ptOut)} STRK` : noQuote}</Fact>
          </dl>
          {state.rate < state.index && (
            <p className="warn">
              The xSTRK rate is below its high of {formatUnits(state.index)} STRK. At today's rate your PT redeems for{' '}
              {formatUnits((held.pt * state.rate) / state.index, 2)} STRK, and YT earns nothing until it recovers.
            </p>
          )}
          <div className="position-actions">
            {pool && (
              <button type="button" className="pill" disabled={busy || pool.paused} onClick={() => p.open('redeem', 'sell')}>
                Sell PT
              </button>
            )}
            {pairs > 0n && (
              <button type="button" className="pill" disabled={busy} onClick={() => p.open('redeem', 'redeem')}>
                Redeem
              </button>
            )}
            <button type="button" className="pill" onClick={() => p.open('lock')}>
              Lock more
            </button>
          </div>
        </PositionCard>
      )}

      {offered > 0n && (
        <PositionCard kind="pt" title="PT on offer" amount={offered} unit="PT" note={`Yours until someone buys it, due ${due}`}>
          <div className="position-actions">
            <button type="button" className="pill" onClick={p.showOffers}>
              See your offers
            </button>
          </div>
        </PositionCard>
      )}

      {(held.yt > 0n || held.claimable > 0n) && (
        <PositionCard
          kind="yt"
          title="YT"
          amount={held.yt}
          unit="YT"
          note={`Collects the xSTRK yield on ${formatRounded(held.yt, 2)} STRK until ${due}`}
        >
          <dl className="facts">
            <Fact term="Yield earned, to claim">
              {formatUnits(held.claimable, 4)} xSTRK
            </Fact>
            <Fact term="Sells now for">{ytOut !== null ? `${formatRounded(ytOut, 4)} xSTRK, ${asStrk(ytOut)} STRK` : noQuote}</Fact>
          </dl>
          {held.yt > 0n && <YieldPace {...p} yt={held.yt} />}
          <div className="position-actions">
            <button
              type="button"
              className={held.claimable > 0n ? 'pill accent' : 'pill'}
              disabled={busy || held.claimable === 0n}
              onClick={() => p.open('claim')}
            >
              Claim yield
            </button>
            {pool && held.yt > 0n && (
              <button type="button" className="pill" disabled={busy || pool.paused} onClick={() => p.open('trade', 'sell')}>
                Sell YT
              </button>
            )}
          </div>
        </PositionCard>
      )}

      {held.lp > 0n && pool && (
        <LpCard {...p} pool={pool} add={() => setSheet('add')} withdraw={() => setSheet('withdraw')} />
      )}

      {hasPosition && (
        <section className="list exit" aria-label="Exit">
          <div className="list-head">
            <h2 className="list-title">Exit to xSTRK</h2>
            <button type="button" className="pill" disabled={busy} onClick={() => setSheet('exit')}>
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

function PositionCard(props: { kind: TokenKind; title: string; amount: bigint; unit: string; note: string; children: ReactNode }) {
  return (
    <section className="list position-card" aria-label={props.title}>
      <div className="position-card-head">
        <TokenMark kind={props.kind} />
        <div className="token-name">
          <span>{props.title}</span>
          <span className="faint">{props.note}</span>
        </div>
        <span className="position-amount num">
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
      At last month's xSTRK pace, {formatRate(pace)} a year, it earns about {formatFloat(perMonth)} STRK a month, or{' '}
      {formatFloat(toMaturity)} STRK by maturity, after the {formatPercent(state.feeRate)} fee.
    </p>
  );
}

function LpCard(p: Props & { pool: PoolState; add: () => void; withdraw: () => void }) {
  const { held, pool, state, pace } = p;
  const lp = held?.lp ?? 0n;
  const out = quoteRemoveLiquidity(pool, lp);
  const earns = lpEarnings(pool, state.rate, now(), pace ?? 0);
  return (
    <PositionCard kind="lp" title="Pool liquidity" amount={lp} unit="LP" note={`${formatPercent((lp * ONE) / pool.totalLp)} of the pool`}>
      <dl className="facts">
        <Fact term="Withdraws for">
          {formatRounded(out.sy, 2)} xSTRK and {formatRounded(out.pt, 2)} PT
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

function PrivateBalance(p: ActionProps) {
  const b = p.privateBalances;
  const [adding, setAdding] = useState(false);
  return (
    <section className="list" aria-label="Private balance">
      <div className="list-head">
        <h2 className="list-title">Private balance</h2>
        <button type="button" className="pill" disabled={p.readingPrivate} onClick={p.showPrivate}>
          {p.readingPrivate ? 'Asking wallet…' : b ? 'Refresh' : 'Show'}
        </button>
      </div>
      <TokenRow kind="strk" name="STRK" amount={b?.strk ?? null} />
      <TokenRow kind="xstrk" name="xSTRK" amount={b?.xstrk ?? null} />
      <p className="fine">
        {b && b.strk + b.xstrk === 0n
          ? 'There is nothing here yet. Add some from your wallet to lock privately.'
          : 'Held as private notes in the STRK20 pool. Your wallet asks before sharing them with Veil.'}
      </p>
      <div className="position-actions">
        <button type="button" className="pill" onClick={() => setAdding(true)}>
          Add from your wallet
        </button>
      </div>
      {adding && (
        <Sheet title="Add to your private balance" onClose={() => setAdding(false)}>
          <AddPrivate {...p} done={() => setAdding(false)} />
        </Sheet>
      )}
    </section>
  );
}

/** Moves STRK or xSTRK from the connected wallet into the privacy pool, where private mode spends it. */
function AddPrivate(p: ActionProps & { done: () => void }) {
  const { market, user } = p;
  const [kind, setKind] = useState<'strk' | 'xstrk'>('strk');
  const [text, setText] = useState('');
  const [wallet, setWallet] = useState<{ strk: bigint; xstrk: bigint } | 'failed' | null>(null);
  const amount = parseUnits(text);

  useEffect(() => {
    if (!user) return;
    let live = true;
    // In private mode the app follows the shadow account, so the wallet's own balance is read here.
    loadBalances(market, user).then(
      ({ strk, xstrk }) => {
        if (live) setWallet({ strk, xstrk });
      },
      () => {
        if (live) setWallet('failed');
      },
    );
    return () => {
      live = false;
    };
  }, [market, user]);

  const has = wallet && wallet !== 'failed' ? wallet[kind] : null;
  const most = has === null ? null : kind === 'strk' ? (has > FEE_RESERVE ? has - FEE_RESERVE : 0n) : has;
  const over = has !== null && amount !== null && amount > has;
  const ready = p.canSign && amount !== null && amount > 0n && !over;

  async function submit() {
    if (amount === null) return;
    const ok = await p.run('Add to private balance', async () => ({ kind: 'private', actions: shield(market[kind], amount) }));
    if (ok) p.done();
  }

  return (
    <>
      <div className="segments" role="group" aria-label="Token">
        {(['strk', 'xstrk'] as const).map((k) => (
          <button key={k} type="button" aria-pressed={k === kind} className={k === kind ? 'segment on' : 'segment'} onClick={() => setKind(k)}>
            {k === 'strk' ? 'STRK' : 'xSTRK'}
          </button>
        ))}
      </div>
      <AmountBox
        label="You add"
        text={text}
        setText={setText}
        side={[
          wallet === 'failed' ? 'Wallet balance not available' : has === null ? 'Reading your wallet…' : `Wallet ${formatUnits(has, 2)}`,
          most !== null ? <MaxButton key="max" onClick={() => setText(toInputText(most))} /> : null,
        ]}
        token={<StaticToken kind={kind} label={kind === 'strk' ? 'STRK' : 'xSTRK'} />}
      />
      {over && <p className="problem">More than your wallet holds.</p>}
      <Primary p={p} label="Add to private balance" typed={text} disabled={!ready} onClick={() => void submit()} />
      <p className="fine">
        This step is public: anyone can see that your wallet put this amount into the privacy pool, and when. To keep the
        link hidden, wait a while and lock a different amount. The wallet takes a fee for private transactions.
      </p>
    </>
  );
}

function TokenRow(props: {
  kind: TokenKind;
  name: string;
  amount: bigint | null;
  worth?: bigint;
  note?: string;
  children?: ReactNode;
}) {
  return (
    <div className="token-row">
      <TokenMark kind={props.kind} />
      <div className="token-name">
        <span>{props.name}</span>
        {props.worth !== undefined && props.amount !== null && props.amount > 0n && (
          <span className="faint">{formatSmall(props.worth)} STRK</span>
        )}
        {props.note && <span className="faint">{props.note}</span>}
      </div>
      <div className="token-side">
        <span className="num">{props.amount === null ? 'Hidden' : formatUnits(props.amount, 4)}</span>
        {props.children}
      </div>
    </div>
  );
}
