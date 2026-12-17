import { useState, type ChangeEvent, type ReactNode } from 'react';
import type { Call, STRK20_ACTION } from 'starknet';
import { FEE_RESERVE, SIMULATED_APY } from './config';
import {
  claimCalls,
  loadMarketState,
  previewStrkDeposit,
  pyFromSy,
  readClaimable,
  redeemCalls,
  splitCalls,
  syFromPy,
  type Balances,
  type Market,
  type MarketState,
} from './lib/chain';
import { lockFromPrivate, lockFromShadow, runInShadow } from './lib/private';
import { ONE, formatDate, formatPercent, formatRate, formatRounded, formatUnits, parseUnits, toInputText } from './lib/units';
import { IconArrowDown, IconChevron, PairMark, Sheet, TokenMark } from './ui';

export type Mode = 'public' | 'private';
export type ActionTab = 'lock' | 'redeem' | 'claim';

export type Tx = { kind: 'public'; calls: Call[] } | { kind: 'private'; actions: STRK20_ACTION[] };
export type Run = (label: string, build: () => Promise<Tx>) => Promise<boolean>;

/** Shielded balances, once the user has let the wallet share them. */
export type PrivateBalances = { strk: bigint; xstrk: bigint };

export type ActionProps = {
  mode: Mode;
  market: Market;
  state: MarketState;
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
};

const TABS: { id: ActionTab; label: string }[] = [
  { id: 'lock', label: 'Lock' },
  { id: 'redeem', label: 'Redeem' },
  { id: 'claim', label: 'Claim' },
];

export function ActionPanel(props: ActionProps & { tab: ActionTab; setTab: (tab: ActionTab) => void }) {
  const { tab, setTab, ...rest } = props;
  return (
    <div className="panel">
      <div className="segments" role="group" aria-label="Action">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-pressed={t.id === tab}
            className={t.id === tab ? 'segment on' : 'segment'}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'lock' && <LockForm {...rest} />}
      {tab === 'redeem' && <RedeemForm {...rest} />}
      {tab === 'claim' && <ClaimForm {...rest} />}
    </div>
  );
}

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

/** STRK due at maturity if xSTRK keeps yielding the simulated rate: PT plus YT's yield after the fee. */
function simulatedDue(py: bigint, expiry: number, feeRate: bigint): bigint {
  const years = Math.max(0, expiry - Date.now() / 1000) / (365 * 86400);
  const growth = BigInt(Math.round((Math.pow(1 + SIMULATED_APY, years) - 1) * 1e12)) * 10n ** 6n;
  return py + (((py * growth) / ONE) * (ONE - feeRate)) / ONE;
}

function LockForm(p: ActionProps) {
  const { market, state, mode } = p;
  const options = sources(p);
  const [sourceId, setSourceId] = useState(options[0].id);
  const [picking, setPicking] = useState(false);
  const [text, setText] = useState('');

  const source = options.find((o) => o.id === sourceId) ?? options[0];
  const isStrk = source.symbol === 'STRK';
  const amount = parseUnits(text);
  const max = source.balance === null ? null : isStrk ? (source.balance > FEE_RESERVE ? source.balance - FEE_RESERVE : 0n) : source.balance;

  // xSTRK wraps 1:1. STRK is staked first: this estimate uses the rate, the exact quote is taken on submit.
  const sy = amount === null ? 0n : isStrk ? (amount * ONE) / state.rate : amount;
  const py = pyFromSy(sy, state.index);
  const due = simulatedDue(py, market.expiry, state.feeRate);

  let problem: string | null = null;
  if (state.expired) problem = 'This market has matured. Locking is closed.';
  else if (amount !== null && amount > 0n) {
    if (p.user && source.balance !== null && amount > source.balance) problem = `More than your ${source.where.toLowerCase()} holds.`;
    else if (sy > state.capLeft) problem = `Over the deposit cap. ${formatUnits(state.capLeft, 2)} xSTRK left.`;
  }
  const ready = p.canSign && !!p.holder && amount !== null && amount > 0n && problem === null;

  async function submit() {
    const holder = p.holder;
    if (!p.user || !holder || amount === null) return;
    const user = p.user;
    const ok = await p.run('Lock', async () => {
      if (source.fromShadow) return { kind: 'private', actions: lockFromShadow(market, holder, amount) };
      const shares = isStrk ? await previewStrkDeposit(market, amount) : amount;
      if (mode === 'private') return { kind: 'private', actions: lockFromPrivate(market, holder, source.token, amount, shares) };
      return { kind: 'public', calls: splitCalls(market, user, source.token, amount, shares) };
    });
    if (ok) setText('');
  }

  return (
    <>
      <div className="box">
        <div className="box-line">
          <span>You lock</span>
          <span className="faint">
            {p.user && (source.balance === null ? `${source.where} hidden` : `${source.where} ${formatUnits(source.balance, 2)}`)}
            {p.user && source.balance === null && mode === 'private' && (
              <button type="button" className="text-button" disabled={p.readingPrivate} onClick={p.showPrivate}>
                Show
              </button>
            )}
            {p.user && max !== null && (
              <button type="button" className="text-button" onClick={() => setText(toInputText(max))}>
                Max
              </button>
            )}
          </span>
        </div>
        <div className="box-entry">
          <AmountInput label="Amount to lock" value={text} onChange={setText} />
          <button
            type="button"
            className="token-button"
            onClick={() => setPicking(true)}
            aria-label={`Lock ${source.symbol} from ${source.where}. Change`}
          >
            <TokenMark kind={isStrk ? 'strk' : 'xstrk'} size={24} />
            {source.symbol}
            <IconChevron size={16} />
          </button>
        </div>
      </div>

      <div className="joint" aria-hidden="true">
        <IconArrowDown size={16} />
      </div>

      <div className="box quiet">
        <div className="box-line">
          <span>Due on {formatDate(market.expiry)}</span>
          <span className="tag">Simulated</span>
        </div>
        <div className="quote">
          {formatRounded(due, 2)} <span className="unit">STRK</span>
        </div>
        <div className="box-line">
          <span>
            {formatRounded(py, 2)} PT and {formatRounded(py, 2)} YT
          </span>
        </div>
      </div>

      <dl className="facts">
        <Fact term="Fixed rate">{formatRate(SIMULATED_APY)} a year</Fact>
        <Fact term="Fee on yield">{formatPercent(state.feeRate)}</Fact>
      </dl>

      {problem && <p className="problem">{problem}</p>}
      <Primary p={p} label="Lock this rate" disabled={!ready} onClick={() => void submit()} />
      <p className="fine">
        {mode === 'private'
          ? 'Funds go from your private balance to your shadow account, which holds the PT and YT. '
          : ''}
        The rate is simulated until the PT pool opens. Until then, Lock splits your deposit: PT pays 1 STRK each
        at maturity and YT collects the xSTRK yield.
      </p>

      {picking && (
        <Sheet title="Lock from" onClose={() => setPicking(false)}>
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
      )}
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
    if (!p.user || !holder || amount === null) return;
    const user = p.user;
    const ok = await p.run('Redeem', async () => {
      // Quote at the latest index, so the unwrap matches what redeem_py pays.
      const latest = await loadMarketState(market);
      const calls = redeemCalls(market, holder, amount, syFromPy(amount, latest.index));
      return mode === 'private'
        ? { kind: 'private', actions: runInShadow(market, user, calls, keep) }
        : { kind: 'public', calls };
    });
    if (ok) setText('');
  }

  return (
    <>
      <div className="box">
        <div className="box-line">
          <span>{state.expired ? 'You redeem PT' : 'You redeem PT and YT'}</span>
          <span className="faint">
            Available {formatUnits(max, 2)}
            {p.user && (
              <button type="button" className="text-button" onClick={() => setText(toInputText(max))}>
                Max
              </button>
            )}
          </span>
        </div>
        <div className="box-entry">
          <AmountInput label="Amount to redeem" value={text} onChange={setText} />
          <span className="token-static">
            {state.expired ? <TokenMark kind="pt" size={24} /> : <PairMark size={24} />}
            {state.expired ? 'PT' : 'PT + YT'}
          </span>
        </div>
      </div>

      <div className="joint" aria-hidden="true">
        <IconArrowDown size={16} />
      </div>

      <div className="box quiet">
        <div className="box-line">
          <span>You get</span>
        </div>
        <div className="quote">
          {formatRounded(out, 4)} <span className="unit">xSTRK</span>
        </div>
        <div className="box-line">
          <span>Worth {formatRounded((out * state.rate) / ONE, 2)} STRK today</span>
        </div>
      </div>

      {mode === 'private' && <KeepChoice keep={keep} setKeep={setKeep} />}
      {problem && <p className="problem">{problem}</p>}
      <Primary p={p} label="Redeem" disabled={!ready} onClick={() => void submit()} />
      <p className="fine">
        {state.expired
          ? 'After maturity, PT redeems on its own.'
          : 'Before maturity, each PT redeems together with one YT.'}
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
    if (!p.user || !holder) return;
    const user = p.user;
    await p.run('Claim', async () => {
      const calls = claimCalls(market, holder, await readClaimable(market, holder));
      return mode === 'private'
        ? { kind: 'private', actions: runInShadow(market, user, calls, keep) }
        : { kind: 'public', calls };
    });
  }

  return (
    <>
      <div className="box quiet">
        <div className="box-line">
          <span>Yield to claim</span>
        </div>
        <div className="quote">
          {formatUnits(claimable, 4)} <span className="unit">xSTRK</span>
        </div>
        <div className="box-line">
          <span>Worth {formatRounded((claimable * state.rate) / ONE, 4)} STRK today</span>
        </div>
      </div>
      {mode === 'private' && <KeepChoice keep={keep} setKeep={setKeep} />}
      <Primary p={p} label="Claim yield" disabled={!ready} onClick={() => void submit()} />
      <p className="fine">
        YT earns while the xSTRK rate rises, until maturity. Shown after the {formatPercent(state.feeRate)} fee.
      </p>
    </>
  );
}

function KeepChoice(props: { keep: boolean; setKeep: (keep: boolean) => void }) {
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

function AmountInput(props: { label: string; value: string; onChange: (text: string) => void }) {
  return (
    <input
      className="amount"
      aria-label={props.label}
      inputMode="decimal"
      autoComplete="off"
      placeholder="0"
      value={props.value}
      onChange={(e: ChangeEvent<HTMLInputElement>) => props.onChange(e.target.value)}
    />
  );
}

function Primary(props: { p: ActionProps; label: string; disabled: boolean; onClick: () => void }) {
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
