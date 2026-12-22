import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Call } from 'starknet';
import { Fact, KeepChoice, Primary, earnsNothing, underText, type ActionProps, type ActionSub, type ActionTab } from './Actions';
import { EXPLORER_URL, NETWORK_NAME, SLIPPAGE_BPS } from './config';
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
  formatUnits,
} from './lib/units';
import { IconOut, Sheet, TokenMark, type TokenKind } from './ui';

export type Activity = {
  id: number;
  label: string;
  mode: ActionProps['mode'];
  status: 'signing' | 'pending' | 'confirmed' | 'failed';
  hash?: string;
};

type Props = ActionProps & {
  open: (tab: ActionTab, side?: ActionSub | null) => void;
  activity: Activity[];
};

const now = () => Math.floor(Date.now() / 1000);

export function Portfolio(p: Props) {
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
  return (
    <>
      {!p.held && (
        <div className="empty">
          <p className="flush">Reading what {p.mode === 'private' ? 'your shadow account' : 'your wallet'} holds…</p>
        </div>
      )}
      <Summary {...p} />
      <Positions {...p} />
      <Holdings {...p} />
      {p.mode === 'private' && <PrivateBalance {...p} />}
      <ActivityList activity={p.activity} />
    </>
  );
}

/* What each holding is worth now, at the pool's prices, in STRK. */

type Worth = { pt: bigint; yt: bigint; lp: bigint; loose: bigint; claim: bigint; total: bigint };

/** STRK per PT now: 1 at maturity, the pool's price before it, or null with no pool to price it. */
function ptValue(state: MarketState, pool: PoolState | null, at: number): bigint | null {
  if (state.expired) return ONE;
  if (!pool) return null;
  return BigInt(Math.round(ptPrice(pool, at) * 1e9)) * 10n ** 9n;
}

function worth(held: Balances, state: MarketState, pool: PoolState | null, at: number): Worth | null {
  const price = ptValue(state, pool, at);
  if (price === null) return null;
  const asStrk = (sy: bigint) => (sy * state.rate) / ONE;
  const pt = (held.pt * price) / ONE;
  // One PT and one YT redeem for 1 STRK of xSTRK before maturity, so YT is worth the rest.
  const yt = state.expired ? 0n : (held.yt * (ONE - price)) / ONE;
  const lp =
    pool && pool.totalLp > 0n && held.lp > 0n
      ? (held.lp * (asStrk(pool.totalSy) + (pool.totalPt * price) / ONE)) / pool.totalLp
      : 0n;
  const loose = held.strk + asStrk(held.xstrk + held.sy);
  const claim = asStrk(held.claimable);
  return { pt, yt, lp, loose, claim, total: pt + yt + lp + loose + claim };
}

function Summary(p: Props) {
  const { held, state, pool } = p;
  if (!held) return null;
  const w = worth(held, state, pool, now());
  const inShadow = p.mode === 'private';
  return (
    <section className="list summary" aria-label="Worth now">
      <h2 className="list-title">{inShadow ? 'Shadow account, worth now' : 'Worth now'}</h2>
      <div className="hero-figure">
        {w ? formatRounded(w.total, 2) : '–'} <span className="unit">STRK</span>
      </div>
      <p className="fine flush">
        {w ? 'At the pool’s prices, before fees and price impact. Rates are in STRK, not dollars.' : 'PT and YT are priced once the pool is set up.'}
      </p>
      {w && (
        <dl className="facts split">
          {held.pt > 0n && <Fact term="PT">{formatRounded(w.pt, 2)}</Fact>}
          {held.yt > 0n && !state.expired && <Fact term="YT">{formatRounded(w.yt, 2)}</Fact>}
          {held.lp > 0n && <Fact term="Pool liquidity">{formatRounded(w.lp, 2)}</Fact>}
          {held.claimable > 0n && <Fact term="Yield to claim">{formatRounded(w.claim, 4)}</Fact>}
          <Fact term={inShadow ? 'STRK and xSTRK here' : 'STRK and xSTRK'}>{formatRounded(w.loose, 2)}</Fact>
        </dl>
      )}
    </section>
  );
}

/* Positions */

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
  const tradable = !!pool && !pool.paused && !state.expired;
  const ptOut = tradable && held.pt > 0n ? quote(() => quoteSellPt(pool, state.index, at, held.pt)) : null;
  const ytOut = tradable && held.yt > 0n ? quote(() => quoteSellYt(pool, state.index, at, held.yt)) : null;
  const noQuote = pool?.paused ? 'Pool paused' : tradable ? 'Too much for the pool at once' : '–';
  const pairs = state.expired ? held.pt : held.pt < held.yt ? held.pt : held.yt;
  const hasPosition = held.pt > 0n || held.yt > 0n || held.claimable > 0n;

  if (!hasPosition && held.lp === 0n) {
    return (
      <section className="list" aria-label="Positions">
        <h2 className="list-title">Positions</h2>
        <p className="fine flush">
          No PT, YT or pool liquidity yet. Lock a rate to get PT, which pays 1 STRK each on {due}.
        </p>
        <div className="position-actions">
          <button type="button" className="pill accent" onClick={() => p.open('lock')}>
            Lock a rate
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="positions">
      {held.pt > 0n && (
        <PositionCard kind="pt" title="PT" amount={held.pt} unit="PT" note={`Pays 1 STRK each on ${due}`}>
          <dl className="facts">
            <Fact term={state.expired ? 'Redeems now for' : 'Due at maturity'}>
              {state.expired ? `${formatRounded(syFromPy(held.pt, state.index), 2)} xSTRK` : `${formatRounded(held.pt, 2)} STRK`}
            </Fact>
            {!state.expired && (
              <Fact term="Sells now for">
                {ptOut !== null ? `${formatRounded(ptOut, 2)} xSTRK, ${asStrk(ptOut)} STRK` : noQuote}
              </Fact>
            )}
          </dl>
          {state.rate < state.index && (
            <p className="warn">
              The xSTRK rate is below its high of {formatUnits(state.index)} STRK. At today's rate your PT redeems for{' '}
              {formatUnits((held.pt * state.rate) / state.index, 2)} STRK, and YT earns nothing until it recovers.
            </p>
          )}
          <div className="position-actions">
            {!state.expired && pool && (
              <button type="button" className="pill" disabled={busy || pool.paused} onClick={() => p.open('redeem', 'sell')}>
                Sell PT
              </button>
            )}
            {pairs > 0n && (
              <button type="button" className="pill" disabled={busy} onClick={() => p.open('redeem', 'redeem')}>
                Redeem
              </button>
            )}
            {!state.expired && (
              <button type="button" className="pill" onClick={() => p.open('lock')}>
                Lock more
              </button>
            )}
          </div>
        </PositionCard>
      )}

      {(held.yt > 0n || held.claimable > 0n) && (
        <PositionCard
          kind="yt"
          title="YT"
          amount={held.yt}
          unit="YT"
          note={state.expired ? `Matured on ${due}` : `Collects the xSTRK yield on ${formatRounded(held.yt, 2)} STRK until ${due}`}
        >
          <dl className="facts">
            <Fact term="Yield earned, to claim">
              {formatUnits(held.claimable, 4)} xSTRK
            </Fact>
            {!state.expired && (
              <Fact term="Sells now for">
                {ytOut !== null ? `${formatRounded(ytOut, 4)} xSTRK, ${asStrk(ytOut)} STRK` : noQuote}
              </Fact>
            )}
          </dl>
          {!state.expired && held.yt > 0n && <YieldPace {...p} yt={held.yt} />}
          <div className="position-actions">
            <button
              type="button"
              className={held.claimable > 0n ? 'pill accent' : 'pill'}
              disabled={busy || held.claimable === 0n}
              onClick={() => p.open('claim')}
            >
              Claim yield
            </button>
            {!state.expired && pool && held.yt > 0n && (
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
  const earns = state.expired ? null : lpEarnings(pool, state.rate, now(), pace ?? 0);
  return (
    <PositionCard kind="lp" title="Pool liquidity" amount={lp} unit="LP" note={`${formatPercent((lp * ONE) / pool.totalLp)} of the pool`}>
      <dl className="facts">
        <Fact term="Withdraws for">
          {formatRounded(out.sy, 2)} xSTRK and {formatRounded(out.pt, 2)} PT
        </Fact>
        {earns && pace !== null && <Fact term="Earns">About {formatRate(earns.total)} a year + fees</Fact>}
      </dl>
      <div className="position-actions">
        {!state.expired && (
          <button type="button" className="pill" disabled={pool.paused} onClick={p.add}>
            Add
          </button>
        )}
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
      holdTo(current.total, plan.total, SLIPPAGE_BPS.sell);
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
          <Fact term={state.expired ? `Redeem ${formatUnits(plan.pairs, 2)} PT` : `Redeem ${formatUnits(plan.pairs, 2)} PT + YT`}>
            {formatRounded(plan.pairsOut, 4)} xSTRK
          </Fact>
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
        Selling uses a {Number(SLIPPAGE_BPS.sell) / 100}% price limit. Pool liquidity is not touched.
        {state.expired ? '' : ' Selling before maturity gives up the fixed rate for the time left.'}
      </p>
    </>
  );
}

/* Loose tokens */

function Holdings(p: Props) {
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
function useIsTreasury(p: Props, needed: boolean): boolean {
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

function PrivateBalance(p: Props) {
  const b = p.privateBalances;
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
      <p className="fine">Held as private notes in the STRK20 pool. Your wallet asks before sharing them with Veil.</p>
    </section>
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

const STATUS_TEXT: Record<Activity['status'], string> = {
  signing: 'Waiting for wallet',
  pending: 'Waiting for network',
  confirmed: 'Confirmed',
  failed: 'Failed',
};

function ActivityList({ activity }: { activity: Activity[] }) {
  if (activity.length === 0) return null;
  return (
    <section className="list" aria-label="This session">
      <h2 className="list-title">This session</h2>
      {activity.map((a) => (
        <div key={a.id} className="activity-row">
          <span className={`dot ${a.status}`} aria-hidden="true" />
          <div className="token-name">
            <span>{a.label}</span>
            <span className="faint">{a.mode === 'private' ? 'Private' : 'Public'}</span>
          </div>
          <div className="token-side">
            <span className="faint">{STATUS_TEXT[a.status]}</span>
            {a.hash && (
              <a className="icon-link" href={`${EXPLORER_URL}/tx/${a.hash}`} target="_blank" rel="noreferrer">
                Voyager <IconOut size={16} />
              </a>
            )}
          </div>
        </div>
      ))}
    </section>
  );
}
