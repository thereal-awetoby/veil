import { useMemo, useState, type ChangeEvent, type ReactNode } from 'react';
import type { Call, STRK20_ACTION } from 'starknet';
import { FAUCET_URL, FEE_RESERVE, NETWORK_NAME, SIMULATED_APY, SLIPPAGE_BPS } from './config';
import {
  impliedApy,
  less,
  lockedApy,
  ptForSy,
  quoteBuyPt,
  quoteSellPt,
  quoteSellYt,
  roomToLock,
  smallLockApy,
  ytBreakEven,
  ytCost,
  ytForSy,
  type PoolState,
} from './lib/amm';
import {
  buyPtCalls,
  buyYtCalls,
  claimCalls,
  loadMarketState,
  loadPoolState,
  previewStrkDeposit,
  pyFromSy,
  readClaimable,
  redeemCalls,
  sellPtCalls,
  sellYtCalls,
  splitCalls,
  syFromPy,
  toAddress,
  type Balances,
  type Market,
  type MarketState,
  type RatePoint,
} from './lib/chain';
import { fillCost, priceToApy, type Offer } from './lib/board';
import { lockFromPrivate, lockFromShadow, runInShadow, spendInShadow } from './lib/private';
import {
  ONE,
  formatDate,
  formatPercent,
  formatRate,
  formatRounded,
  formatUnits,
  parseUnits,
  suggest,
  toInputText,
} from './lib/units';
import { TakeOffer } from './Offers';
import { IconArrowDown, IconChevron, PairMark, Sheet, TokenMark, type TokenKind } from './ui';

export type Mode = 'public' | 'private';
export type ActionTab = 'lock' | 'trade' | 'redeem' | 'claim';
/** Which side of a tab to open: buy or sell YT, sell PT or redeem. */
export type ActionSub = 'buy' | 'sell' | 'redeem';

export type Tx = { kind: 'public'; calls: Call[] } | { kind: 'private'; actions: STRK20_ACTION[] };
export type Run = (label: string, build: () => Promise<Tx>) => Promise<boolean>;

/** Shielded balances, once the user has let the wallet share them. */
export type PrivateBalances = { strk: bigint; xstrk: bigint };

export type ActionProps = {
  mode: Mode;
  market: Market;
  state: MarketState;
  /** Pool state when the PT/SY pool is set up. */
  pool: PoolState | null;
  /** The connected wallet. */
  user: string | null;
  /** The address that acts: the wallet in public mode, the shadow account in private mode. */
  holder: string | null;
  /** Holdings of `holder`. */
  held: Balances | null;
  privateBalances: PrivateBalances | null;
  /** Connected, on the right network, and nothing in flight. */
  canSign: boolean;
  run: Run;
  connect: () => void;
  /** Asks the wallet to share the private balance. */
  showPrivate: () => void;
  readingPrivate: boolean;
  /** Open PT offers on the board, best rate first. */
  offers: Offer[];
  /** Shows the offer board. */
  showOffers: () => void;
  /** The xSTRK rate over the last month, read once by the app. Null while it loads. */
  month: RatePoint[] | 'failed' | null;
  /** The xSTRK yield over the last month as a yearly rate. Null until it loads, or if it failed. */
  pace: number | null;
  /** Opens the notes on what private mode hides. */
  explainPrivacy: () => void;
};

const now = () => Math.floor(Date.now() / 1000);

export function ActionPanel(
  props: ActionProps & { tab: ActionTab; setTab: (tab: ActionTab) => void; sub: ActionSub | null; visit: number },
) {
  const { tab, setTab, sub, visit, ...rest } = props;
  const tabs: { id: ActionTab; label: string }[] = [
    { id: 'lock', label: 'Lock' },
    ...(rest.pool ? [{ id: 'trade' as const, label: 'Trade' }] : []),
    { id: 'redeem', label: rest.pool && !rest.state.expired ? 'Exit' : 'Redeem' },
    { id: 'claim', label: 'Claim' },
  ];
  const current = tabs.some((t) => t.id === tab) ? tab : 'lock';
  return (
    <div className="panel">
      <div className="segments" role="group" aria-label="Action">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={t.id === current}
            className={t.id === current ? 'segment on' : 'segment'}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {current === 'lock' && <LockForm {...rest} />}
      {current === 'trade' && rest.pool && <TradeForm key={visit} {...rest} pool={rest.pool} initial={sub} />}
      {current === 'redeem' && <ExitForm key={visit} {...rest} initial={sub} />}
      {current === 'claim' && <ClaimForm {...rest} />}
    </div>
  );
}

/* Where the money comes from */

type Source = {
  id: string;
  token: string;
  symbol: 'STRK' | 'xSTRK';
  where: string;
  /** Null when the private balance has not been shared. */
  balance: bigint | null;
  fromShadow: boolean;
};

function sources(p: ActionProps): Source[] {
  const m = p.market;
  if (p.mode === 'public') {
    return [
      { id: 'wallet-strk', token: m.strk, symbol: 'STRK', where: 'Wallet', balance: p.held?.strk ?? null, fromShadow: false },
      { id: 'wallet-xstrk', token: m.xstrk, symbol: 'xSTRK', where: 'Wallet', balance: p.held?.xstrk ?? null, fromShadow: false },
    ];
  }
  const list: Source[] = [
    { id: 'private-strk', token: m.strk, symbol: 'STRK', where: 'Private balance', balance: p.privateBalances?.strk ?? null, fromShadow: false },
    { id: 'private-xstrk', token: m.xstrk, symbol: 'xSTRK', where: 'Private balance', balance: p.privateBalances?.xstrk ?? null, fromShadow: false },
  ];
  if (p.held && p.held.xstrk > 0n) {
    list.push({ id: 'shadow-xstrk', token: m.xstrk, symbol: 'xSTRK', where: 'Shadow account', balance: p.held.xstrk, fromShadow: true });
  }
  return list;
}

/** Spending from a source: picker state, amount, Max, and the SY it wraps into. */
export function useSpend(p: ActionProps) {
  const options = sources(p);
  const [sourceId, setSourceId] = useState(options[0].id);
  const [picking, setPicking] = useState(false);
  const [text, setText] = useState('');
  const source = options.find((o) => o.id === sourceId) ?? options[0];
  const isStrk = source.symbol === 'STRK';
  const amount = parseUnits(text);
  const max =
    source.balance === null ? null : isStrk ? (source.balance > FEE_RESERVE ? source.balance - FEE_RESERVE : 0n) : source.balance;
  // xSTRK wraps 1:1. STRK is staked first: this uses the rate, the vault quote is taken on submit.
  const sy = amount === null ? 0n : isStrk ? (amount * ONE) / p.state.rate : amount;
  const strkValue = amount === null ? 0n : isStrk ? amount : (amount * p.state.rate) / ONE;
  const over = p.user !== null && amount !== null && source.balance !== null && amount > source.balance;

  const box = (label: string) => (
    <AmountBox
      label={label}
      text={text}
      setText={setText}
      side={
        p.user
          ? [
              source.balance === null ? `${source.where} hidden` : `${source.where} ${formatUnits(source.balance, 2)}`,
              source.balance === null && p.mode === 'private' ? (
                <button key="show" type="button" className="text-button" disabled={p.readingPrivate} onClick={p.showPrivate}>
                  Show
                </button>
              ) : null,
              max !== null ? (
                <button key="max" type="button" className="text-button" onClick={() => setText(toInputText(max))}>
                  Max
                </button>
              ) : null,
            ]
          : []
      }
      token={
        <button type="button" className="token-button" onClick={() => setPicking(true)} aria-label={`Pay with ${source.symbol} from ${source.where}. Change`}>
          <TokenMark kind={isStrk ? 'strk' : 'xstrk'} size={24} />
          {source.symbol}
          <IconChevron size={16} />
        </button>
      }
    />
  );

  const sheet = picking && (
    <Sheet title="Pay with" onClose={() => setPicking(false)}>
      <ul className="choices">
        {options.map((o) => (
          <li key={o.id}>
            <button
              type="button"
              className={o.id === source.id ? 'choice on' : 'choice'}
              onClick={() => {
                setSourceId(o.id);
                setPicking(false);
              }}
            >
              <TokenMark kind={o.symbol === 'STRK' ? 'strk' : 'xstrk'} />
              <span className="choice-name">
                {o.symbol}
                <span className="faint">{o.where}</span>
              </span>
              <span className="num">{o.balance === null ? 'Hidden' : formatUnits(o.balance, 2)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  );

  /** SY the deposit will mint, as quoted now. */
  async function exactSy(): Promise<bigint> {
    if (amount === null) return 0n;
    return isStrk ? previewStrkDeposit(p.market, amount) : amount;
  }

  /** Public calls as-is; in private mode the shadow account runs them, funded first. */
  function wrap(holder: string, calls: Call[]): Tx {
    if (p.mode === 'public') return { kind: 'public', calls };
    return { kind: 'private', actions: spendInShadow(holder, source.token, amount ?? 0n, calls, source.fromShadow) };
  }

  /** Types an amount worth `strk` STRK, in the token being paid with. */
  const fill = (strk: bigint) => setText(toInputText(isStrk ? strk : suggest((strk * ONE) / p.state.rate).value));

  return { source, isStrk, amount, sy, strkValue, over, box, sheet, exactSy, wrap, fill, clear: () => setText('') };
}

/* Lock */

const TOO_LARGE = 'Too large for the pool right now.';

function LockForm(p: ActionProps) {
  const { market, state, mode, pool } = p;
  const spend = useSpend(p);
  const live = pool !== null;
  const at = now();

  // With a pool: buy PT outright. Without: split into PT + YT and show a simulated rate.
  const fill = useMemo(() => {
    if (!pool || spend.sy === 0n) return null;
    try {
      const pt = ptForSy(pool, state.index, now(), spend.sy);
      return { pt, used: quoteBuyPt(pool, state.index, now(), pt) };
    } catch {
      return null;
    }
  }, [pool, state.index, spend.sy]);
  // The pool stops selling PT near its limit. Past that, most of the deposit would come back.
  const capped = fill !== null && fill.pt > 0n && fill.used * 1000n < spend.sy * 999n;
  const quote = fill && !capped ? less(fill.pt, SLIPPAGE_BPS.buyPt) : null;
  const smallRate = useMemo(() => {
    if (!pool) return null;
    try {
      return smallLockApy(pool, state.index, state.rate, now());
    } catch {
      return null;
    }
  }, [pool, state.index, state.rate]);

  const lockRate = quote ? lockedApy(spend.strkValue, quote, market.expiry, at) : null;
  // Near its limit the pool sells PT for about 1 STRK, which locks nothing.
  const fits = quote !== null && lockRate !== null && lockRate > 0;

  const pySplit = pyFromSy(spend.sy, state.index);
  const due = live ? (fits ? quote : 0n) : simulatedDue(pySplit, market.expiry, state.feeRate);
  const rate = live ? (fits ? lockRate : null) : SIMULATED_APY;
  const poolApy = pool ? impliedApy(pool) : null;
  // The same trade's rate without the slippage margin, to compare with `smallRate`.
  const tradeRate = fill && fits ? lockedApy(spend.strkValue, fill.pt, market.expiry, at) : null;

  let problem: string | null = null;
  if (state.expired) problem = 'This market has matured. Locking is closed.';
  else if (pool?.paused) problem = 'The pool is paused for now, so locking is closed.';
  else if (spend.amount !== null && spend.amount > 0n) {
    if (spend.over) problem = `More than your ${spend.source.where.toLowerCase()} holds.`;
    else if (spend.sy > state.capLeft) problem = `Over the deposit cap. ${formatUnits(state.capLeft, 2)} xSTRK left.`;
    else if (live && !fits) problem = TOO_LARGE;
  }
  const moved = problem === null && tradeRate !== null && smallRate !== null && smallRate - tradeRate > 0.005;
  // When the pool cannot take the amount, say what it can take at a rate worth having.
  const tooLarge = problem === TOO_LARGE;
  const room = useMemo(() => {
    if (!tooLarge || !pool) return null;
    try {
      const most = roomToLock(pool, state.index, state.rate, now(), SLIPPAGE_BPS.buyPt);
      const amount = suggest(most?.strk ?? 0n);
      return most && amount.value > 0n ? { ...amount, apy: most.apy } : null;
    } catch {
      return null;
    }
  }, [tooLarge, pool, state.index, state.rate]);

  // An offer that locks more than this lock would, or than a small lock with no amount yet.
  const [taking, setTaking] = useState<Offer | null>(null);
  const me = p.holder ? toAddress(p.holder) : null;
  const best = p.offers.find((o) => o.maker !== me) ?? null;
  const bestApy = best ? priceToApy(best.price, market.expiry, at) : null;
  const beatBy = bestApy !== null && live && !state.expired ? bestApy - (rate ?? smallRate ?? Infinity) : null;
  const offerBeats = beatBy !== null && beatBy > 0.0001;
  const ready = p.canSign && !!p.holder && spend.amount !== null && spend.amount > 0n && problem === null;

  async function submit() {
    const holder = p.holder;
    const user = p.user;
    const amount = spend.amount;
    if (!user || !holder || amount === null) return;
    const ok = await p.run('Lock', async () => {
      if (live && market.pool) {
        const [fresh, freshState, sy] = await Promise.all([loadPoolState(market.pool), loadMarketState(market), spend.exactSy()]);
        const ptOut = less(ptForSy(fresh, freshState.index, now(), sy), SLIPPAGE_BPS.buyPt);
        return spend.wrap(holder, buyPtCalls(market, holder, spend.source.token, amount, ptOut));
      }
      if (spend.source.fromShadow) return { kind: 'private', actions: lockFromShadow(market, holder, amount) };
      const shares = await spend.exactSy();
      if (mode === 'private') return { kind: 'private', actions: lockFromPrivate(market, holder, spend.source.token, amount, shares) };
      return { kind: 'public', calls: splitCalls(market, user, spend.source.token, amount, shares) };
    });
    if (ok) spend.clear();
  }

  return (
    <>
      {spend.box('You lock')}
      <Joint />
      <div className="box quiet">
        <div className="box-line">
          <span>Due on {formatDate(market.expiry)}</span>
          {!live && <span className="tag">Simulated</span>}
        </div>
        <div className="quote">
          {formatRounded(due, 2)} <span className="unit">STRK</span>
        </div>
        <div className="box-line">
          <span>{live ? `${formatRounded(due, 2)} PT, 1 STRK each at maturity` : `${formatRounded(pySplit, 2)} PT and ${formatRounded(pySplit, 2)} YT`}</span>
        </div>
      </div>
      <dl className="facts">
        <Fact term="Fixed rate">
          {rate !== null ? `${formatRate(rate)} a year` : spend.amount !== null && spend.amount > 0n ? '–' : 'Enter an amount'}
        </Fact>
        {poolApy !== null ? (
          <Fact term="Pool rate, before fees and size">{formatRate(poolApy)} a year</Fact>
        ) : (
          <Fact term="Fee on yield">{formatPercent(state.feeRate)}</Fact>
        )}
      </dl>
      {problem && <p className="problem">{problem}</p>}
      {room && (
        <p className="hint">
          Up to {room.text} STRK locks {formatRate(room.apy)} a year or more.{' '}
          <button type="button" className="text-button" onClick={() => spend.fill(room.value)}>
            Use {room.text} STRK
          </button>
        </p>
      )}
      {moved && <p className="hint">This amount moves the pool's rate. Smaller amounts lock closer to the pool rate.</p>}
      {FAUCET_URL && mode === 'public' && p.canSign && p.held && p.held.strk === 0n && p.held.xstrk === 0n && (
        <p className="hint">
          This wallet has no {NETWORK_NAME} STRK.{' '}
          <a href={FAUCET_URL} target="_blank" rel="noreferrer">
            Get free test STRK
          </a>
        </p>
      )}
      <Primary p={p} label="Lock this rate" disabled={!ready} onClick={() => void submit()} />
      {!live && p.offers.length > 0 && (
        <button type="button" className="text-button offer-hint" onClick={p.showOffers}>
          PT offers lock up to {formatRate(priceToApy(p.offers[0].price, market.expiry, at))} a year now
        </button>
      )}
      {offerBeats && best && bestApy !== null && (
        <div className="offer-tip">
          <span>
            An offer locks {formatRate(bestApy)} a year, for up to {formatRounded(fillCost(best, best.ptLeft), 2)} STRK.
          </span>
          <button type="button" className="pill" onClick={() => (p.user ? setTaking(best) : p.connect())}>
            Take it
          </button>
        </div>
      )}
      {taking && (
        <Sheet title="Take offer" onClose={() => setTaking(null)}>
          <TakeOffer
            {...p}
            offer={taking}
            initial={spend.isStrk && spend.amount !== null && spend.amount > 0n ? spend.amount : undefined}
            done={() => setTaking(null)}
          />
        </Sheet>
      )}
      <p className="fine">
        {mode === 'private' && 'Paid from your private balance. Your shadow account holds the PT. '}
        {live
          ? 'Hold the PT to maturity to get the full amount, or sell it earlier at the pool price. Anything the pool does not need comes back as xSTRK. Rates are in STRK, not dollars.'
          : 'Simulated rate until the pool is set up. Until then, Lock splits your deposit: PT pays 1 STRK each at maturity and YT collects the xSTRK yield. Rates are in STRK, not dollars.'}
      </p>
      {spend.sheet}
    </>
  );
}

/** STRK due at maturity if xSTRK keeps yielding the simulated rate: PT plus YT's yield after the fee. */
function simulatedDue(py: bigint, expiry: number, feeRate: bigint): bigint {
  const years = Math.max(0, expiry - Date.now() / 1000) / (365 * 86400);
  const growth = BigInt(Math.round((Math.pow(1 + SIMULATED_APY, years) - 1) * 1e12)) * 10n ** 6n;
  return py + (((py * growth) / ONE) * (ONE - feeRate)) / ONE;
}

/* Trade YT */

function TradeForm(p: ActionProps & { pool: PoolState; initial: ActionSub | null }) {
  const [side, setSide] = useState<'buy' | 'sell'>(p.initial === 'sell' ? 'sell' : 'buy');
  return (
    <>
      <div className="subtabs" role="group" aria-label="Buy or sell YT">
        {(['buy', 'sell'] as const).map((s) => (
          <button key={s} type="button" aria-pressed={side === s} className={side === s ? 'subtab on' : 'subtab'} onClick={() => setSide(s)}>
            {s === 'buy' ? 'Buy YT' : 'Sell YT'}
          </button>
        ))}
      </div>
      {side === 'buy' ? <BuyYt {...p} /> : <SellYt {...p} />}
    </>
  );
}

function BuyYt(p: ActionProps & { pool: PoolState }) {
  const { market, state, pool } = p;
  const spend = useSpend(p);
  const fill = useMemo(() => {
    if (spend.sy === 0n) return null;
    try {
      const yt = ytForSy(pool, state.index, now(), spend.sy);
      return { yt, used: ytCost(pool, state.index, now(), yt) };
    } catch {
      return null;
    }
  }, [pool, state.index, spend.sy]);
  // Each YT bought sells a PT into the pool, which stops buying near its limit.
  const capped = fill !== null && fill.yt > 0n && fill.used * 1000n < spend.sy * 999n;
  const quote = fill && !capped ? less(fill.yt, SLIPPAGE_BPS.buyYt) : null;
  // The router mints exactly `quote` YT and sends the rest back, so the YT cost what `quote` costs.
  const breakEven = useMemo(() => {
    if (quote === null || quote === 0n) return null;
    try {
      const cost = (ytCost(pool, state.index, now(), quote) * state.rate) / ONE;
      return ytBreakEven(cost, quote, state.feeRate, market.expiry, now());
    } catch {
      return null;
    }
  }, [pool, state.index, state.rate, state.feeRate, market.expiry, quote]);
  const poolApy = impliedApy(pool);

  let problem: string | null = null;
  if (state.expired) problem = 'This market has matured.';
  else if (pool.paused) problem = 'The pool is paused for now.';
  else if (spend.over) problem = `More than your ${spend.source.where.toLowerCase()} holds.`;
  else if (spend.amount !== null && spend.amount > 0n && quote === null) problem = TOO_LARGE;
  const ready = p.canSign && !!p.holder && !!quote && problem === null;

  async function submit() {
    const holder = p.holder;
    const amount = spend.amount;
    if (!holder || amount === null || !market.pool) return;
    const pool = market.pool;
    const ok = await p.run('Buy YT', async () => {
      const [fresh, freshState, sy] = await Promise.all([loadPoolState(pool), loadMarketState(market), spend.exactSy()]);
      const ytOut = less(ytForSy(fresh, freshState.index, now(), sy), SLIPPAGE_BPS.buyYt);
      return spend.wrap(holder, buyYtCalls(market, holder, spend.source.token, amount, ytOut));
    });
    if (ok) spend.clear();
  }

  return (
    <>
      {spend.box('You pay')}
      <Joint />
      <div className="box quiet">
        <div className="box-line">
          <span>You get</span>
        </div>
        <div className="quote">
          {formatRounded(quote ?? 0n, 2)} <span className="unit">YT</span>
        </div>
        <div className="box-line">
          <span>The xSTRK yield on {formatRounded(quote ?? 0n, 2)} STRK until {formatDate(market.expiry)}</span>
        </div>
      </div>
      <dl className="facts">
        <Fact term="Break-even yield">
          {breakEven !== null ? `${formatRate(breakEven)} a year` : spend.amount !== null && spend.amount > 0n ? '–' : 'Enter an amount'}
        </Fact>
        <Fact term="Pool rate, before fees and size">{formatRate(poolApy)} a year</Fact>
      </dl>
      {problem && <p className="problem">{problem}</p>}
      <Primary p={p} label="Buy YT" disabled={!ready} onClick={() => void submit()} />
      <p className="fine">
        YT gains if xSTRK yields more than the break-even until maturity, and loses if it yields less.
        {state.feeRate > 0n && ` The break-even includes the ${formatPercent(state.feeRate)} fee on yield.`} Unused funds come
        back as xSTRK.
      </p>
      {spend.sheet}
    </>
  );
}

function SellYt(p: ActionProps & { pool: PoolState }) {
  const { market, state, pool, mode } = p;
  const [text, setText] = useState('');
  const [keep, setKeep] = useState(false);
  const amount = parseUnits(text);
  const yt = p.held?.yt ?? 0n;
  const out = useMemo(() => {
    if (amount === null || amount === 0n) return 0n;
    try {
      return quoteSellYt(pool, state.index, now(), amount);
    } catch {
      return null;
    }
  }, [pool, state.index, amount]);

  let problem: string | null = null;
  if (state.expired) problem = 'This market has matured.';
  else if (pool.paused) problem = 'The pool is paused for now.';
  else if (p.user && amount !== null && amount > yt) problem = 'More YT than you hold.';
  else if (out === null) problem = TOO_LARGE;
  const ready = p.canSign && !!p.holder && amount !== null && amount > 0n && !!out && problem === null;

  async function submit() {
    const holder = p.holder;
    const user = p.user;
    if (!holder || !user || amount === null || !market.pool) return;
    const poolAddress = market.pool;
    const ok = await p.run('Sell YT', async () => {
      const [fresh, freshState] = await Promise.all([loadPoolState(poolAddress), loadMarketState(market)]);
      const minOut = less(quoteSellYt(fresh, freshState.index, now(), amount), SLIPPAGE_BPS.sell);
      const calls = sellYtCalls(market, holder, amount, minOut);
      return mode === 'private' ? { kind: 'private', actions: runInShadow(market, user, calls, keep) } : { kind: 'public', calls };
    });
    if (ok) setText('');
  }

  return (
    <>
      <AmountBox
        label="You sell"
        text={text}
        setText={setText}
        side={p.user ? [`Held ${formatUnits(yt, 2)}`, <MaxButton key="max" onClick={() => setText(toInputText(yt))} />] : []}
        token={<StaticToken kind="yt" label="YT" />}
      />
      <Joint />
      <QuoteBox label="You get" amount={out ?? 0n} unit="xSTRK" note={`Worth ${formatRounded(((out ?? 0n) * state.rate) / ONE, 2)} STRK today`} />
      {mode === 'private' && <KeepChoice keep={keep} setKeep={setKeep} />}
      {problem && <p className="problem">{problem}</p>}
      <Primary p={p} label="Sell YT" disabled={!ready} onClick={() => void submit()} />
    </>
  );
}

/* Exit: sell PT to the pool, or redeem */

function ExitForm(p: ActionProps & { initial: ActionSub | null }) {
  const canSell = p.pool !== null && !p.state.expired;
  const [way, setWay] = useState<'sell' | 'redeem'>(p.initial === 'redeem' ? 'redeem' : 'sell');
  if (!canSell) return <RedeemForm {...p} />;
  return (
    <>
      <div className="subtabs" role="group" aria-label="How to exit">
        <button type="button" aria-pressed={way === 'sell'} className={way === 'sell' ? 'subtab on' : 'subtab'} onClick={() => setWay('sell')}>
          Sell PT
        </button>
        <button type="button" aria-pressed={way === 'redeem'} className={way === 'redeem' ? 'subtab on' : 'subtab'} onClick={() => setWay('redeem')}>
          Redeem PT + YT
        </button>
      </div>
      {way === 'sell' && p.pool ? <SellPt {...p} pool={p.pool} /> : <RedeemForm {...p} />}
    </>
  );
}

function SellPt(p: ActionProps & { pool: PoolState }) {
  const { market, state, pool, mode } = p;
  const [text, setText] = useState('');
  const [keep, setKeep] = useState(false);
  const amount = parseUnits(text);
  const pt = p.held?.pt ?? 0n;
  const out = useMemo(() => {
    if (amount === null || amount === 0n) return 0n;
    try {
      return quoteSellPt(pool, state.index, now(), amount);
    } catch {
      return null;
    }
  }, [pool, state.index, amount]);

  let problem: string | null = null;
  if (pool.paused) problem = 'The pool is paused for now. You can still redeem PT + YT.';
  else if (p.user && amount !== null && amount > pt) problem = 'More PT than you hold.';
  else if (out === null) problem = TOO_LARGE;
  const ready = p.canSign && !!p.holder && amount !== null && amount > 0n && !!out && problem === null;

  async function submit() {
    const holder = p.holder;
    const user = p.user;
    if (!holder || !user || amount === null || !market.pool) return;
    const poolAddress = market.pool;
    const ok = await p.run('Sell PT', async () => {
      const [fresh, freshState] = await Promise.all([loadPoolState(poolAddress), loadMarketState(market)]);
      const minOut = less(quoteSellPt(fresh, freshState.index, now(), amount), SLIPPAGE_BPS.sell);
      const calls = sellPtCalls(market, holder, amount, minOut);
      return mode === 'private' ? { kind: 'private', actions: runInShadow(market, user, calls, keep) } : { kind: 'public', calls };
    });
    if (ok) setText('');
  }

  return (
    <>
      <AmountBox
        label="You sell"
        text={text}
        setText={setText}
        side={p.user ? [`Held ${formatUnits(pt, 2)}`, <MaxButton key="max" onClick={() => setText(toInputText(pt))} />] : []}
        token={<StaticToken kind="pt" label="PT" />}
      />
      <Joint />
      <QuoteBox label="You get" amount={out ?? 0n} unit="xSTRK" note={`Worth ${formatRounded(((out ?? 0n) * state.rate) / ONE, 2)} STRK today`} />
      {mode === 'private' && <KeepChoice keep={keep} setKeep={setKeep} />}
      {problem && <p className="problem">{problem}</p>}
      <Primary p={p} label="Sell PT" disabled={!ready} onClick={() => void submit()} />
      <p className="fine">Selling before maturity gives up the fixed rate for the time left.</p>
    </>
  );
}

function RedeemForm(p: ActionProps) {
  const { market, state, mode } = p;
  const [text, setText] = useState('');
  const [keep, setKeep] = useState(false);

  const amount = parseUnits(text);
  const pt = p.held?.pt ?? 0n;
  const yt = p.held?.yt ?? 0n;
  const max = state.expired ? pt : pt < yt ? pt : yt;
  const out = amount === null ? 0n : syFromPy(amount, state.index);

  let problem: string | null = null;
  if (p.user && amount !== null && amount > max) {
    problem = state.expired || pt <= yt ? 'More PT than you hold.' : 'Before maturity, each PT needs one YT.';
  }
  const ready = p.canSign && !!p.holder && amount !== null && amount > 0n && out > 0n && problem === null;

  async function submit() {
    const holder = p.holder;
    const user = p.user;
    if (!user || !holder || amount === null) return;
    const ok = await p.run('Redeem', async () => {
      // Quote at the latest index, so the unwrap matches what redeem_py pays.
      const latest = await loadMarketState(market);
      const calls = redeemCalls(market, holder, amount, syFromPy(amount, latest.index));
      return mode === 'private' ? { kind: 'private', actions: runInShadow(market, user, calls, keep) } : { kind: 'public', calls };
    });
    if (ok) setText('');
  }

  return (
    <>
      <AmountBox
        label={state.expired ? 'You redeem PT' : 'You redeem PT and YT'}
        text={text}
        setText={setText}
        side={p.user ? [`Available ${formatUnits(max, 2)}`, <MaxButton key="max" onClick={() => setText(toInputText(max))} />] : []}
        token={state.expired ? <StaticToken kind="pt" label="PT" /> : <StaticToken pair label="PT + YT" />}
      />
      <Joint />
      <QuoteBox label="You get" amount={out} unit="xSTRK" note={`Worth ${formatRounded((out * state.rate) / ONE, 2)} STRK today`} />
      {mode === 'private' && <KeepChoice keep={keep} setKeep={setKeep} />}
      {problem && <p className="problem">{problem}</p>}
      <Primary p={p} label="Redeem" disabled={!ready} onClick={() => void submit()} />
      <p className="fine">
        {state.expired ? 'After maturity, PT redeems on its own.' : 'Before maturity, each PT redeems together with one YT.'}
      </p>
    </>
  );
}

function ClaimForm(p: ActionProps) {
  const { market, state, mode } = p;
  const [keep, setKeep] = useState(false);
  const claimable = p.held?.claimable ?? 0n;
  const ready = p.canSign && !!p.holder && claimable > 0n;

  async function submit() {
    const holder = p.holder;
    const user = p.user;
    if (!user || !holder) return;
    await p.run('Claim', async () => {
      const calls = claimCalls(market, holder, await readClaimable(market, holder));
      return mode === 'private' ? { kind: 'private', actions: runInShadow(market, user, calls, keep) } : { kind: 'public', calls };
    });
  }

  return (
    <>
      <QuoteBox
        label="Yield to claim"
        amount={claimable}
        digits={4}
        unit="xSTRK"
        note={`Worth ${formatRounded((claimable * state.rate) / ONE, 4)} STRK today`}
        first
      />
      {mode === 'private' && <KeepChoice keep={keep} setKeep={setKeep} />}
      <Primary p={p} label="Claim yield" disabled={!ready} onClick={() => void submit()} />
      <p className="fine">YT earns while the xSTRK rate rises, until maturity. Shown after the {formatPercent(state.feeRate)} fee.</p>
    </>
  );
}

/* Pieces */

export function AmountBox(props: {
  label: string;
  text: string;
  setText: (text: string) => void;
  side: ReactNode[];
  token: ReactNode;
}) {
  return (
    <div className="box">
      <div className="box-line">
        <span>{props.label}</span>
        <span className="faint">{props.side}</span>
      </div>
      <div className="box-entry">
        <input
          className="amount"
          aria-label={props.label}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          value={props.text}
          onChange={(e: ChangeEvent<HTMLInputElement>) => props.setText(e.target.value)}
        />
        {props.token}
      </div>
    </div>
  );
}

export function QuoteBox(props: { label: string; amount: bigint; unit: string; note: string; digits?: number; first?: boolean }) {
  return (
    <div className={props.first ? 'box quiet first' : 'box quiet'}>
      <div className="box-line">
        <span>{props.label}</span>
      </div>
      <div className="quote">
        {formatRounded(props.amount, props.digits ?? 4)} <span className="unit">{props.unit}</span>
      </div>
      <div className="box-line">
        <span>{props.note}</span>
      </div>
    </div>
  );
}

export function StaticToken(props: { kind?: TokenKind; pair?: boolean; label: string }) {
  return (
    <span className="token-static">
      {props.pair ? <PairMark size={24} /> : <TokenMark kind={props.kind ?? 'pt'} size={24} />}
      {props.label}
    </span>
  );
}

export function MaxButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="text-button" onClick={onClick}>
      Max
    </button>
  );
}

export function Joint() {
  return (
    <div className="joint" aria-hidden="true">
      <IconArrowDown size={16} />
    </div>
  );
}

export function KeepChoice(props: { keep: boolean; setKeep: (keep: boolean) => void }) {
  return (
    <label className="check">
      <input type="checkbox" checked={props.keep} onChange={(e: ChangeEvent<HTMLInputElement>) => props.setKeep(e.target.checked)} />
      <span>
        Keep the xSTRK in the shadow account
        <span className="faint">Otherwise it goes back to your private balance.</span>
      </span>
    </label>
  );
}

export function Primary(props: { p: ActionProps; label: string; disabled: boolean; onClick: () => void }) {
  if (!props.p.user) {
    return (
      <button type="button" className="primary" onClick={props.p.connect}>
        Connect wallet
      </button>
    );
  }
  return (
    <button type="button" className="primary" disabled={props.disabled} onClick={props.onClick}>
      {props.label}
    </button>
  );
}

export function Fact(props: { term: string; children: ReactNode }) {
  return (
    <div className="fact">
      <dt>{props.term}</dt>
      <dd>{props.children}</dd>
    </div>
  );
}
