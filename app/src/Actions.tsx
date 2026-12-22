import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode, type RefObject } from 'react';
import type { Call, STRK20_ACTION } from 'starknet';
import { FAUCET_URL, FEE_RESERVE, NETWORK_NAME, SIMULATED_APY, SLIPPAGE_BPS } from './config';
import {
  fairSy,
  impliedApy,
  less,
  ptForSy,
  ptToAsk,
  quoteLock,
  quoteSellPt,
  quoteSellYt,
  roomToBuyYt,
  roomToLock,
  roomToSellPt,
  roomToSellYt,
  smallLockApy,
  ytBreakEven,
  ytCost,
  ytForSy,
  type LockQuote,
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
  type Month,
} from './lib/chain';
import { fillCost, priceToApy, type Offer } from './lib/board';
import { holdTo } from './lib/errors';
import { lockFromPrivate, lockFromShadow, runInShadow, spendInShadow } from './lib/private';
import {
  ONE,
  cleanAmount,
  digitsFor,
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
import { MaturityButton, type Choice } from './Markets';
import { PrivateStart, type Added } from './Private';
import { IconArrowDown, IconChevron, PairMark, Sheet, TokenMark, glide, type TokenKind } from './ui';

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
  /** The wallet is on this app's network. */
  onChain: boolean;
  switchChain: () => void;
  /** Asks the wallet to share the private balance. */
  showPrivate: () => void;
  readingPrivate: boolean;
  /** Open PT offers on the board, best rate first. Null until they are read. */
  offers: Offer[] | null;
  /** Shows the offer board. */
  showOffers: () => void;
  showPortfolio: () => void;
  /** The xSTRK rate over the last month, read once by the app. Null while it loads. */
  month: Month | 'failed' | null;
  /** What xSTRK earned over that month as a yearly rate. Null until it loads, or if it failed. */
  floating: number | null;
  /** The same on this network, which is what YT and liquidity here earn: nothing on a testnet. */
  pace: number | null;
  /** The network `month` was read from when that is not this one. */
  elsewhere: string | null;
  /** Opens the notes on what private mode hides. */
  explainPrivacy: () => void;
  /** STRK typed in the Lock form. The list of maturities and the calculator follow it. */
  typed: bigint;
  setTyped: (strk: bigint) => void;
  /** An amount the calculator sent to the Lock form, in STRK, until the form has taken it. */
  sent: bigint | null;
  takeSent: () => void;
  /** Puts an amount of STRK in the Lock form of a market and shows it. */
  lockAmount: (strk: bigint, yt: string) => void;
  /** What this page last added to the private balance. Locking the same amount would show who added it. */
  added: Added | null;
  noteAdded: (added: Added) => void;
  /** Amounts are blurred, for looking at this with others around. */
  hidden: boolean;
  setHidden: (hidden: boolean) => void;
};

const now = () => Math.floor(Date.now() / 1000);

/** Said wherever YT comes up on a testnet, where its yield stays at zero. */
export const earnsNothing = (p: { pace: number | null; elsewhere: string | null }) => p.pace === 0 && p.elsewhere !== null;

export function ActionPanel(
  props: ActionProps & Choice & { tab: ActionTab; setTab: (tab: ActionTab) => void; sub: ActionSub | null; visit: number },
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

const TOO_LARGE = 'Too large for the pool right now.';
const TOO_SMALL = 'Enter a larger amount.';
/** Below this the contracts' rounding is a large part of the amount. */
const DUST = 10n ** 12n;

/* Where the money comes from */

type Source = {
  id: string;
  token: string;
  symbol: 'STRK' | 'xSTRK';
  where: string;
  /** Null until it is read or, for the private balance, shared by the wallet. */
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

/** Spending from a source: picker state, amount, Max, and the SY it wraps into. Max keeps `reserve` STRK for the network fee. */
export function useSpend(p: ActionProps, reserve = FEE_RESERVE) {
  const options = sources(p);
  const [sourceId, setSourceId] = useState(options[0].id);
  const [picking, setPicking] = useState(false);
  const [text, setText] = useState('');
  const source = options.find((o) => o.id === sourceId) ?? options[0];
  const isStrk = source.symbol === 'STRK';
  const amount = parseUnits(text);
  const max =
    source.balance === null ? null : isStrk ? (source.balance > reserve ? source.balance - reserve : 0n) : source.balance;
  // xSTRK wraps 1:1. STRK is staked first: this uses the rate, the vault quote is taken on submit.
  const sy = amount === null ? 0n : isStrk ? (amount * ONE) / p.state.rate : amount;
  const strkValue = amount === null ? 0n : isStrk ? amount : (amount * p.state.rate) / ONE;
  const over = p.user !== null && amount !== null && source.balance !== null && amount > source.balance;
  // Spending every last STRK leaves none for the network fee. With under 1 STRK, Max is nothing at all.
  const tight = isStrk && p.mode === 'public' && !over && amount !== null && max !== null && (max === 0n ? !!source.balance : amount > max);
  const unread = p.mode === 'private' ? `${source.where} hidden` : 'Reading your balance…';
  let problem: string | null = null;
  if (over) problem = `More than your ${source.where.toLowerCase()} holds.`;
  else if (sy > p.state.capLeft) problem = `Over the deposit cap. ${formatUnits(p.state.capLeft, 2)} xSTRK left.`;
  else if (amount !== null && amount > 0n && sy < DUST) problem = TOO_SMALL;

  const box = (label: string) => (
    <AmountBox
      label={label}
      text={text}
      setText={setText}
      side={
        p.user
          ? [
              source.balance === null ? unread : <Owned key="has" text={`${source.where} ${formatUnits(source.balance, 2)}`} />,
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
              <span className="num own">{o.balance !== null ? formatUnits(o.balance, 2) : p.mode === 'private' ? 'Hidden' : p.user ? '…' : ''}</span>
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

  const feeNote = tight && <FeeNote reserve={reserve} />;
  /** Types an amount of the token being paid with. */
  const put = (value: bigint) => setText(toInputText(value));

  return { source, isStrk, text, amount, sy, strkValue, problem, feeNote, box, sheet, exactSy, wrap, fill, put, clear: () => setText('') };
}

/** Said under the button, since the wallet has the last word on the fee. */
export const FeeNote = ({ reserve = FEE_RESERVE }: { reserve?: bigint }) => (
  <p className="hint">This leaves little or no STRK for the network fee. Max keeps {formatUnits(reserve, 0)} STRK back.</p>
);

/* Lock */

/** Within a hundredth of each other. */
const near = (a: bigint, b: bigint) => (a > b ? a - b : b - a) * 100n <= b;

/** An amount to use instead of the one typed. */
function Fits(props: { note: string; label: string; use: () => void }) {
  return (
    <p className="hint">
      {props.note}{' '}
      <button type="button" className="text-button" onClick={props.use}>
        Use {props.label}
      </button>
    </p>
  );
}

/** The rate an amount locks beside the pool's own, and where the difference goes. */
function RateParts({ quote }: { quote: LockQuote }) {
  const [open, setOpen] = useState(false);
  // In hundredths of a percent, as they show. Size takes the rounding, so the lines add up.
  const shown = (v: number) => Math.round(v * 10_000);
  const [pool, apy, fee, held] = [quote.pool, quote.apy, quote.fee, quote.held].map(shown);
  const size = pool - apy - fee - held;
  const text = (v: number) => formatRate(v / 10_000);
  // With the xSTRK rate under its high, PT is cheaper than the pool's rate says. Then there is nothing to take apart.
  const whole = fee >= 0 && held >= 0 && size >= -1;
  const parts = [
    { id: 'size', name: 'Size of this lock', value: Math.max(0, size) },
    { id: 'fee', name: 'Pool fee', value: fee },
    { id: 'held', name: 'Kept back, returned as xSTRK', value: held },
  ];
  return (
    <div className="rate-parts">
      <dl className="facts">
        <Fact term="Fixed rate">{text(apy)} a year</Fact>
      </dl>
      {whole && (
        <>
          <div className="part-bar" aria-hidden="true">
            <span className="part locked" style={{ flexGrow: apy }} />
            {parts.map((part) => part.value > 0 && <span key={part.id} className={`part ${part.id}`} style={{ flexGrow: part.value }} />)}
          </div>
          <div className="part-line">
            <span>Pool rate {text(pool)}</span>
            <button type="button" className="text-button" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? 'Hide' : `Where the other ${text(pool - apy)} goes`}
            </button>
          </div>
          {open && (
            <>
              <dl className="facts parts">
                {parts.map((part) => (
                  <div key={part.id} className="fact">
                    <dt>
                      <span className={`part-dot ${part.id}`} aria-hidden="true" />
                      {part.name}
                    </dt>
                    <dd>{text(part.value)}</dd>
                  </div>
                ))}
              </dl>
              <p className="fine">
                Smaller locks move the price less. A little is kept back so the lock still goes through if the price moves
                while you sign, and what the pool does not need of it comes back to you.
              </p>
            </>
          )}
        </>
      )}
    </div>
  );
}

function LockForm(p: ActionProps & Choice) {
  const { market, state, mode, pool } = p;
  const spend = useSpend(p);
  const { fill, put, strkValue } = spend;
  const live = pool !== null;
  const at = now();

  // The list of maturities and the calculator show what this amount locks, until the form is left.
  useEffect(() => p.setTyped(strkValue), [strkValue]);
  useEffect(() => () => p.setTyped(0n), []);
  useEffect(() => {
    if (p.sent === null) return;
    fill(p.sent);
    p.takeSent();
  }, [p.sent]);

  // With a pool: buy PT outright. Without: split into PT + YT and show a simulated rate.
  const quote = useMemo(
    () => (pool ? quoteLock(pool, state.index, state.rate, now(), spend.sy) : null),
    [pool, state.index, state.rate, spend.sy],
  );
  const smallRate = pool && !state.expired ? smallLockApy(pool, state.index, state.rate, at) : null;

  const pySplit = pyFromSy(spend.sy, state.index);
  const due = live ? (quote?.due ?? 0n) : simulatedDue(pySplit, market.expiry, state.feeRate);
  const rate = live ? (quote?.apy ?? null) : SIMULATED_APY;
  const digits = due > 0n ? digitsFor(due, strkValue) : 2;
  const poolApy = pool ? impliedApy(pool) : null;

  let problem: string | null = null;
  if (state.expired) problem = 'This market has matured. Locking is closed.';
  else if (pool?.paused) problem = 'The pool is paused for now, so locking is closed.';
  else if (spend.amount !== null && spend.amount > 0n) {
    problem = spend.problem;
    if (problem === null && live && !quote) problem = TOO_LARGE;
  }
  // When the pool cannot take the amount, say what it can take at a rate worth having.
  const tooLarge = problem === TOO_LARGE;
  const room = useMemo(() => {
    if (!tooLarge || !pool) return null;
    try {
      const most = roomToLock(pool, state.index, state.rate, now());
      const amount = suggest(most?.strk ?? 0n);
      return most && amount.value > 0n ? { ...amount, apy: most.apy } : null;
    } catch {
      return null;
    }
  }, [tooLarge, pool, state.index, state.rate]);

  // An offer that locks more than this lock would, or than a small lock with no amount yet.
  const [taking, setTaking] = useState<Offer | null>(null);
  const me = p.holder ? toAddress(p.holder) : null;
  const offers = p.offers ?? [];
  const best = offers.find((o) => o.maker !== me) ?? null;
  const bestApy = best ? priceToApy(best.price, market.expiry, at) : null;
  const beatBy = bestApy !== null && live && !state.expired ? bestApy - (rate ?? smallRate ?? Infinity) : null;
  const offerBeats = beatBy !== null && beatBy > 0.0001;
  const ready = p.canSign && !!p.holder && spend.amount !== null && spend.amount > 0n && problem === null;

  // The same amount in and out of the privacy pool points from one to the other.
  const { added } = p;
  const matches =
    mode === 'private' && added !== null && spend.amount !== null && !spend.source.fromShadow && problem === null
      ? toAddress(added.token) === toAddress(spend.source.token) && near(spend.amount, added.amount)
      : false;
  const other = matches && spend.amount !== null ? suggest((spend.amount * 93n) / 100n) : null;

  async function submit() {
    const holder = p.holder;
    const user = p.user;
    const amount = spend.amount;
    if (!user || !holder || amount === null) return;
    const ok = await p.run('Lock', async () => {
      if (live && market.pool) {
        const [fresh, freshState, sy] = await Promise.all([loadPoolState(market.pool), loadMarketState(market), spend.exactSy()]);
        const ptOut = ptToAsk(ptForSy(fresh, freshState.index, now(), sy), market.expiry, now());
        holdTo(ptOut, ptToAsk(quote?.due ?? 0n, market.expiry, now()));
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
      {mode === 'private' && <PrivateStart {...p} />}
      {spend.box('You lock')}
      <Joint />
      <div className="box quiet">
        <div className="box-line">
          <span>Due on {formatDate(market.expiry)}</span>
          {!live && <span className="tag">Simulated</span>}
        </div>
        <Quote text={formatRounded(due, digits)} unit="STRK" side={<MaturityButton {...p} about="lock" />} />
        <div className="box-line">
          <span>{live ? `${formatRounded(due, digits)} PT, 1 STRK each at maturity` : `${formatRounded(pySplit, 2)} PT and ${formatRounded(pySplit, 2)} YT`}</span>
        </div>
      </div>
      {quote && !state.expired ? (
        <RateParts quote={quote} />
      ) : (
        <dl className="facts">
          <Fact term="Fixed rate">
            {rate !== null ? `${formatRate(rate)} a year` : spend.amount !== null && spend.amount > 0n ? '–' : 'Enter an amount'}
          </Fact>
          {poolApy !== null && !state.expired ? (
            <Fact term="Pool rate, before fees and size">{formatRate(poolApy)} a year</Fact>
          ) : (
            <Fact term="Fee on yield">{formatPercent(state.feeRate)}</Fact>
          )}
        </dl>
      )}
      {problem && <p className="problem">{problem}</p>}
      {other && other.value > 0n && (
        <Fits
          note="You just added this amount to your private balance, so the two are easy to match."
          label={`${other.text} ${spend.source.symbol}`}
          use={() => put(other.value)}
        />
      )}
      {state.expired && p.held && p.held.pt + p.held.lp + p.held.claimable > 0n && (
        <p className="hint">
          What you have here is ready.{' '}
          <button type="button" className="text-button" onClick={p.showPortfolio}>
            Take it out or lock it again
          </button>
        </p>
      )}
      {room && (
        <Fits
          note={`Up to ${room.text} STRK locks ${formatRate(room.apy)} a year or more.`}
          label={`${room.text} STRK`}
          use={() => spend.fill(room.value)}
        />
      )}
      {FAUCET_URL && mode === 'public' && p.canSign && p.held && p.held.strk === 0n && p.held.xstrk === 0n && (
        <p className="hint">
          This wallet has no {NETWORK_NAME} STRK.{' '}
          <a href={FAUCET_URL} target="_blank" rel="noreferrer">
            Get free test STRK
          </a>
        </p>
      )}
      <Primary p={p} label="Lock this rate" typed={spend.text} disabled={!ready} onClick={() => void submit()} />
      {spend.feeNote}
      {!live && offers.length > 0 && (
        <button type="button" className="text-button offer-hint" onClick={p.showOffers}>
          PT offers lock up to {formatRate(priceToApy(offers[0].price, market.expiry, at))} a year now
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
            offer={offers.find((o) => o.id === taking.id) ?? taking}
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

function TradeForm(p: ActionProps & Choice & { pool: PoolState; initial: ActionSub | null }) {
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

function BuyYt(p: ActionProps & Choice & { pool: PoolState }) {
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
  const quote = fill && fill.yt > 0n && !capped ? less(fill.yt, SLIPPAGE_BPS.buyYt) : null;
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
  else if (spend.problem) problem = spend.problem;
  else if (spend.amount !== null && spend.amount > 0n && quote === null) problem = TOO_LARGE;
  const ready = p.canSign && !!p.holder && !!quote && problem === null;
  const tooLarge = problem === TOO_LARGE;
  const room = useMemo(() => {
    if (!tooLarge) return null;
    try {
      const amount = suggest((roomToBuyYt(pool, state.index, now()) * state.rate) / ONE);
      return amount.value > 0n ? amount : null;
    } catch {
      return null;
    }
  }, [tooLarge, pool, state.index, state.rate]);

  async function submit() {
    const holder = p.holder;
    const amount = spend.amount;
    if (!holder || amount === null || !market.pool) return;
    const pool = market.pool;
    const ok = await p.run('Buy YT', async () => {
      const [fresh, freshState, sy] = await Promise.all([loadPoolState(pool), loadMarketState(market), spend.exactSy()]);
      const ytOut = less(ytForSy(fresh, freshState.index, now(), sy), SLIPPAGE_BPS.buyYt);
      holdTo(ytOut, less(quote ?? 0n, SLIPPAGE_BPS.buyYt));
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
        <Quote text={formatRounded(quote ?? 0n, 2)} unit="YT" side={<MaturityButton {...p} about="pool" />} />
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
      {room && <Fits note={`Up to ${room.text} STRK fits.`} label={`${room.text} STRK`} use={() => spend.fill(room.value)} />}
      <Primary p={p} label="Buy YT" typed={spend.text} disabled={!ready} onClick={() => void submit()} />
      {spend.feeNote}
      <p className="fine">
        YT gains if xSTRK yields more than the break-even until maturity, and loses if it yields less.
        {earnsNothing(p) && ` On ${NETWORK_NAME} xSTRK earns nothing, so YT earns nothing here.`}
        {state.feeRate > 0n && ` The break-even includes the ${formatPercent(state.feeRate)} fee on yield.`} Unused funds come
        back as xSTRK.
      </p>
      {spend.sheet}
    </>
  );
}

function SellYt(p: ActionProps & Choice & { pool: PoolState }) {
  const { market, state, pool, mode } = p;
  const [text, setText] = useState('');
  const [keep, setKeep] = useState(false);
  const amount = parseUnits(text);
  const yt = p.held?.yt;
  const sale = useSale(pool, state.index, 'yt', amount);
  const { out } = sale;

  let problem: string | null = null;
  if (state.expired) problem = 'This market has matured.';
  else if (pool.paused) problem = 'The pool is paused for now.';
  else if (yt !== undefined && amount !== null && amount > yt) problem = 'More YT than you hold.';
  else problem = sale.problem;
  const ready = p.canSign && !!p.holder && yt !== undefined && amount !== null && amount > 0n && !!out && problem === null;

  async function submit() {
    const holder = p.holder;
    const user = p.user;
    if (!holder || !user || amount === null || !market.pool) return;
    const poolAddress = market.pool;
    const ok = await p.run('Sell YT', async () => {
      const [fresh, freshState] = await Promise.all([loadPoolState(poolAddress), loadMarketState(market)]);
      const got = quoteSellYt(fresh, freshState.index, now(), amount);
      holdTo(got, less(out ?? 0n, SLIPPAGE_BPS.sell));
      const minOut = less(got, SLIPPAGE_BPS.sell);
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
        side={heldSide(p, 'Held', yt, setText)}
        token={<MaturityButton {...p} about="yt" token="yt" />}
      />
      <Joint />
      <QuoteBox label="You get" amount={out ?? 0n} unit="xSTRK" note={`Worth ${formatRounded(((out ?? 0n) * state.rate) / ONE, 2)} STRK today`} />
      {mode === 'private' && <KeepChoice keep={keep} setKeep={setKeep} />}
      {problem && <p className="problem">{problem}</p>}
      {problem === TOO_LARGE && sale.room && (
        <Fits note={`Up to ${sale.room.text} YT fits.`} label={`${sale.room.text} YT`} use={() => setText(toInputText(sale.room!.value))} />
      )}
      <Primary p={p} label="Sell YT" typed={text} disabled={!ready} onClick={() => void submit()} />
      {problem === null && sale.under > 0.1 && <p className="hint">{underText(sale.under)}</p>}
    </>
  );
}

/** A sale to the pool: what it pays, how far that is under the pool's current price, and what fits instead. */
function useSale(pool: PoolState, index: bigint, kind: 'pt' | 'yt', amount: bigint | null) {
  const isPt = kind === 'pt';
  const { out, under } = useMemo(() => {
    if (amount === null || amount === 0n) return { out: 0n, under: 0 };
    try {
      const got = (isPt ? quoteSellPt : quoteSellYt)(pool, index, now(), amount);
      if (got < 0n) return { out: null, under: 0 };
      const fair = fairSy(pool, index, now(), isPt ? amount : 0n, isPt ? 0n : amount);
      return { out: got, under: fair > 0n ? 1 - Number((got * 10000n) / fair) / 10000 : 0 };
    } catch {
      return { out: null, under: 0 };
    }
  }, [pool, index, isPt, amount]);
  const room = useMemo(() => {
    if (out !== null) return null;
    try {
      const most = suggest((isPt ? roomToSellPt : roomToSellYt)(pool, index, now()));
      return most.value > 0n ? most : null;
    } catch {
      return null;
    }
  }, [out, pool, index, isPt]);
  const problem = amount !== null && amount > 0n && amount < DUST ? TOO_SMALL : out === null ? TOO_LARGE : null;
  return { out, under, room, problem };
}

export const underText = (under: number) =>
  `You get ${formatRate(under)} less than at the pool's current price, because this is a lot for the pool.`;

/** Beside a sell amount: what is held, once read, and Max. */
export function heldSide(p: ActionProps, word: string, held: bigint | undefined, setText: (text: string) => void): ReactNode[] {
  if (!p.user) return [];
  if (held === undefined) return ['Reading your balance…'];
  return [<Owned key="has" text={`${word} ${formatUnits(held, 2)}`} />, <MaxButton key="max" onClick={() => setText(toInputText(held))} />];
}

/* Exit: sell PT to the pool, or redeem */

function ExitForm(p: ActionProps & Choice & { initial: ActionSub | null }) {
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

function SellPt(p: ActionProps & Choice & { pool: PoolState }) {
  const { market, state, pool, mode } = p;
  const [text, setText] = useState('');
  const [keep, setKeep] = useState(false);
  const amount = parseUnits(text);
  const pt = p.held?.pt;
  const sale = useSale(pool, state.index, 'pt', amount);
  const { out } = sale;

  let problem: string | null = null;
  if (pool.paused) problem = 'The pool is paused for now. You can still redeem PT + YT.';
  else if (pt !== undefined && amount !== null && amount > pt) problem = 'More PT than you hold.';
  else problem = sale.problem;
  const ready = p.canSign && !!p.holder && pt !== undefined && amount !== null && amount > 0n && !!out && problem === null;

  async function submit() {
    const holder = p.holder;
    const user = p.user;
    if (!holder || !user || amount === null || !market.pool) return;
    const poolAddress = market.pool;
    const ok = await p.run('Sell PT', async () => {
      const [fresh, freshState] = await Promise.all([loadPoolState(poolAddress), loadMarketState(market)]);
      const got = quoteSellPt(fresh, freshState.index, now(), amount);
      holdTo(got, less(out ?? 0n, SLIPPAGE_BPS.sell));
      const minOut = less(got, SLIPPAGE_BPS.sell);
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
        side={heldSide(p, 'Held', pt, setText)}
        token={<MaturityButton {...p} about="pt" token="pt" />}
      />
      <Joint />
      <QuoteBox label="You get" amount={out ?? 0n} unit="xSTRK" note={`Worth ${formatRounded(((out ?? 0n) * state.rate) / ONE, 2)} STRK today`} />
      {mode === 'private' && <KeepChoice keep={keep} setKeep={setKeep} />}
      {problem && <p className="problem">{problem}</p>}
      {problem === TOO_LARGE && sale.room && (
        <Fits note={`Up to ${sale.room.text} PT fits.`} label={`${sale.room.text} PT`} use={() => setText(toInputText(sale.room!.value))} />
      )}
      <Primary p={p} label="Sell PT" typed={text} disabled={!ready} onClick={() => void submit()} />
      {problem === null && sale.under > 0.02 && <p className="hint">{underText(sale.under)}</p>}
      <p className="fine">Selling before maturity gives up the fixed rate for the time left.</p>
    </>
  );
}

function RedeemForm(p: ActionProps & Choice) {
  const { market, state, mode } = p;
  const [text, setText] = useState('');
  const [keep, setKeep] = useState(false);

  const amount = parseUnits(text);
  const held = p.held;
  const max = held ? (state.expired || held.pt < held.yt ? held.pt : held.yt) : undefined;
  const out = amount === null ? 0n : syFromPy(amount, state.index);

  let problem: string | null = null;
  if (held && max !== undefined && amount !== null && amount > max) {
    problem = state.expired || held.pt <= held.yt ? 'More PT than you hold.' : 'Before maturity, each PT needs one YT.';
  }
  const ready = p.canSign && !!p.holder && max !== undefined && amount !== null && amount > 0n && out > 0n && problem === null;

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
        side={heldSide(p, 'Available', max, setText)}
        token={<MaturityButton {...p} about={state.expired ? 'pt' : 'pair'} token={state.expired ? 'pt' : 'pair'} />}
      />
      <Joint />
      <QuoteBox label="You get" amount={out} unit="xSTRK" note={`Worth ${formatRounded((out * state.rate) / ONE, 2)} STRK today`} />
      {mode === 'private' && <KeepChoice keep={keep} setKeep={setKeep} />}
      {problem && <p className="problem">{problem}</p>}
      <Primary p={p} label="Redeem" typed={text} disabled={!ready} onClick={() => void submit()} />
      <p className="fine">
        {state.expired ? 'After maturity, PT redeems on its own.' : 'Before maturity, each PT redeems together with one YT.'}
      </p>
    </>
  );
}

function ClaimForm(p: ActionProps & Choice) {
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
        note={p.user && !p.held ? 'Reading your balance…' : `Worth ${formatRounded((claimable * state.rate) / ONE, 4)} STRK today`}
        side={<MaturityButton {...p} about="claim" />}
        first
      />
      {mode === 'private' && <KeepChoice keep={keep} setKeep={setKeep} />}
      <Primary p={p} label="Claim yield" disabled={!ready} onClick={() => void submit()} />
      <p className="fine">
        YT earns while the xSTRK rate rises, until maturity.
        {earnsNothing(p) && ` On ${NETWORK_NAME} it does not rise, so there is nothing to earn here.`} Shown after the{' '}
        {formatPercent(state.feeRate)} fee.
      </p>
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
        <NumberField label={props.label} text={props.text} setText={props.setText} />
        {props.token}
      </div>
    </div>
  );
}

/** An amount of the person's own, which can be hidden. */
export const Owned = ({ text }: { text: string }) => <span className="own">{text}</span>;

/** A number typed by hand. It always shows the number it is read as, however it was typed or pasted. */
export function NumberField(props: { label: string; text: string; setText: (text: string) => void }) {
  const digits = props.text.length;
  return (
    <input
      className={digits > 14 ? 'amount longer' : digits > 9 ? 'amount long' : 'amount'}
      aria-label={props.label}
      inputMode="decimal"
      enterKeyHint="done"
      autoComplete="off"
      placeholder="0"
      value={props.text}
      onChange={(e: ChangeEvent<HTMLInputElement>) => {
        const next = cleanAmount(e.target.value);
        if (next !== null) props.setText(next);
      }}
      onKeyDown={(e) => {
        // Done on a phone keyboard: close it.
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
    />
  );
}

/** The figure in a box, with the button that decides it. A long one is set smaller to leave the button its room. */
function Quote({ text, unit, side }: { text: string; unit: string; side?: ReactNode }) {
  const long = side && text.length > 8;
  return (
    <div className="quote-line">
      <div className={long ? 'quote long' : 'quote'}>
        {text} <span className="unit">{unit}</span>
      </div>
      {side}
    </div>
  );
}

export function QuoteBox(props: { label: string; amount: bigint; unit: string; note: string; digits?: number; first?: boolean; side?: ReactNode }) {
  return (
    <div className={props.first ? 'box quiet first' : 'box quiet'}>
      <div className="box-line">
        <span>{props.label}</span>
      </div>
      <Quote text={formatRounded(props.amount, props.digits ?? 4)} unit={props.unit} side={props.side} />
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

/**
 * On a phone the tab bar or the keyboard can cover the main button and what is said above it. Each
 * new amount scrolls just far enough to show them: at once, or when the typing is done. Returns
 * what calls that off, for when the button is pressed first.
 */
function useReveal(button: RefObject<HTMLElement | null>, typed: string): () => void {
  const seen = useRef(typed);
  const callOff = useRef(() => {});
  useEffect(() => {
    if (typed === '') seen.current = '';
    if (typed === seen.current || !window.matchMedia('(max-width: 959px)').matches) return;
    const typing = () => document.activeElement?.classList.contains('amount') ?? false;
    const view = window.visualViewport;
    let lowest = view?.height ?? 0;
    let timer = 0;
    const stop = () => {
      window.clearTimeout(timer);
      document.removeEventListener('focusout', left);
      window.removeEventListener('touchmove', stop);
      view?.removeEventListener('resize', grew);
    };
    const bring = () => button.current?.scrollIntoView({ block: 'nearest', behavior: glide() });
    const reveal = () => {
      stop();
      seen.current = typed;
      bring();
      // A closing keyboard can stop the first scroll halfway. The second does nothing if it arrived.
      timer = window.setTimeout(() => {
        stop();
        bring();
      }, 400);
      window.addEventListener('touchmove', stop, { passive: true });
    };
    const left = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => !typing() && reveal(), 120);
    };
    // Some keyboards close without the field letting go: the view grows back instead.
    const grew = () => {
      const height = view?.height ?? 0;
      if (height > lowest + 120) reveal();
      else lowest = Math.min(lowest, height);
    };
    callOff.current = stop;
    if (typing()) {
      document.addEventListener('focusout', left);
      view?.addEventListener('resize', grew);
    } else reveal();
    return stop;
  }, [typed, button]);
  return () => callOff.current();
}

/** The main button of a form. It connects or switches the wallet first when that is what is missing. */
export function Primary(props: {
  p: ActionProps;
  label: string;
  disabled: boolean;
  onClick: () => void;
  /** What is in the form's amount field, if it has one. */
  typed?: string;
}) {
  const { user, onChain, connect, switchChain } = props.p;
  const button = useRef<HTMLButtonElement>(null);
  const stayPut = useReveal(button, props.typed ?? '');
  const [label, act, disabled] = !user
    ? ['Connect wallet', connect, false]
    : !onChain
      ? [`Switch to ${NETWORK_NAME}`, switchChain, false]
      : [props.label, props.onClick, props.disabled];
  return (
    <button
      type="button"
      className="primary"
      ref={button}
      disabled={disabled}
      onClick={() => {
        stayPut();
        act();
      }}
    >
      {label}
    </button>
  );
}

export function Fact(props: { term: ReactNode; children: ReactNode }) {
  return (
    <div className="fact">
      <dt>{props.term}</dt>
      <dd>{props.children}</dd>
    </div>
  );
}
