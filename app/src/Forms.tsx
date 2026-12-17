import { useState, type ChangeEvent } from 'react';
import type { Call } from 'starknet';
import { FEE_RESERVE } from './config';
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
import { ONE, formatPercent, formatUnits, parseUnits, toInputText } from './lib/units';

export type Send = (label: string, build: () => Promise<Call[]>) => Promise<boolean>;

export type FormProps = {
  market: Market;
  state: MarketState;
  balances: Balances | null;
  user: string | null;
  /** Connected, on the right network and no transaction in flight. */
  canSign: boolean;
  send: Send;
  connect: () => void;
};

function AmountField(props: { value: string; onChange: (text: string) => void; onMax?: () => void }) {
  return (
    <div className="field">
      <input
        inputMode="decimal"
        autoComplete="off"
        placeholder="0.0"
        value={props.value}
        onChange={(e: ChangeEvent<HTMLInputElement>) => props.onChange(e.target.value)}
      />
      {props.onMax && (
        <button type="button" className="link" onClick={props.onMax}>
          Max
        </button>
      )}
    </div>
  );
}

function Action(props: { user: string | null; label: string; disabled: boolean; onClick: () => void; connect: () => void }) {
  if (!props.user) {
    return (
      <button type="button" className="primary" onClick={props.connect}>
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

export function SplitForm({ market, state, balances, user, canSign, send, connect }: FormProps) {
  const [fromStrk, setFromStrk] = useState(false);
  const [text, setText] = useState('');

  const amount = parseUnits(text);
  const tokenIn = fromStrk ? market.strk : market.xstrk;
  const balance = balances ? (fromStrk ? balances.strk : balances.xstrk) : 0n;
  const max = fromStrk ? (balance > FEE_RESERVE ? balance - FEE_RESERVE : 0n) : balance;

  // xSTRK wraps 1:1. STRK is staked first; this estimate uses the rate, the exact quote is taken on submit.
  const estimatedSy = amount === null ? 0n : fromStrk ? (amount * ONE) / state.rate : amount;
  const estimatedPy = pyFromSy(estimatedSy, state.index);

  let problem: string | null = null;
  if (state.expired) problem = 'This market has matured. Splitting is closed.';
  else if (amount !== null && amount > 0n) {
    if (user && amount > balance) problem = 'More than your balance.';
    else if (estimatedSy > state.capLeft) problem = `Over the deposit cap. ${formatUnits(state.capLeft, 2)} xSTRK left.`;
  }
  const ready = canSign && amount !== null && amount > 0n && problem === null;

  async function submit() {
    if (!user || amount === null) return;
    const ok = await send('Split', async () => {
      const shares = fromStrk ? await previewStrkDeposit(market, amount) : amount;
      return splitCalls(market, user, tokenIn, amount, shares);
    });
    if (ok) setText('');
  }

  return (
    <div>
      <div className="choice">
        <button type="button" className={fromStrk ? 'tab' : 'tab active'} onClick={() => setFromStrk(false)}>
          From xSTRK
        </button>
        <button type="button" className={fromStrk ? 'tab active' : 'tab'} onClick={() => setFromStrk(true)}>
          From STRK
        </button>
      </div>
      <AmountField value={text} onChange={setText} onMax={user ? () => setText(toInputText(max)) : undefined} />
      {user && <p className="note">Balance {formatUnits(balance)} {fromStrk ? 'STRK' : 'xSTRK'}</p>}
      <div className="rows">
        <div className="row">
          <span>You get</span>
          <span className="value">
            {formatUnits(estimatedPy)} PT + {formatUnits(estimatedPy)} YT
          </span>
        </div>
        <div className="row">
          <span>PT at maturity</span>
          <span className="value">{formatUnits(estimatedPy)} STRK</span>
        </div>
      </div>
      <p className="note">Each PT redeems for 1 STRK worth of xSTRK at maturity. YT earns the xSTRK yield until then.</p>
      {problem && <p className="problem">{problem}</p>}
      <Action user={user} label="Split" disabled={!ready} onClick={() => void submit()} connect={connect} />
    </div>
  );
}

export function RedeemForm({ market, state, balances, user, canSign, send, connect }: FormProps) {
  const [text, setText] = useState('');

  const amount = parseUnits(text);
  const pt = balances?.pt ?? 0n;
  const yt = balances?.yt ?? 0n;
  const max = state.expired ? pt : pt < yt ? pt : yt;
  const out = amount === null ? 0n : syFromPy(amount, state.index);

  let problem: string | null = null;
  if (user && amount !== null && amount > max) {
    problem = state.expired || pt <= yt ? 'More PT than you hold.' : 'Before maturity, each PT needs one YT.';
  }
  const ready = canSign && amount !== null && amount > 0n && out > 0n && problem === null;

  async function submit() {
    if (!user || amount === null) return;
    const ok = await send('Redeem', async () => {
      // Quote at the latest index, so the unwrap matches what redeem_py pays.
      const latest = await loadMarketState(market);
      return redeemCalls(market, user, amount, syFromPy(amount, latest.index));
    });
    if (ok) setText('');
  }

  return (
    <div>
      <p className="note">
        {state.expired ? 'PT redeems on its own after maturity.' : 'Before maturity, redeem PT and YT together.'}
      </p>
      <AmountField value={text} onChange={setText} onMax={user ? () => setText(toInputText(max)) : undefined} />
      {user && (
        <p className="note">
          {state.expired ? `PT ${formatUnits(pt)}` : `PT ${formatUnits(pt)} · YT ${formatUnits(yt)}`}
        </p>
      )}
      <div className="rows">
        <div className="row">
          <span>You get</span>
          <span className="value">{formatUnits(out)} xSTRK</span>
        </div>
      </div>
      {problem && <p className="problem">{problem}</p>}
      <Action user={user} label="Redeem" disabled={!ready} onClick={() => void submit()} connect={connect} />
    </div>
  );
}

export function YieldForm({ market, state, balances, user, canSign, send, connect }: FormProps) {
  const claimable = balances?.claimable ?? 0n;
  const ready = canSign && claimable > 0n;

  async function submit() {
    if (!user) return;
    await send('Claim', async () => claimCalls(market, user, await readClaimable(market, user)));
  }

  return (
    <div>
      <div className="rows">
        <div className="row">
          <span>Yield to claim</span>
          <span className="value">{formatUnits(claimable)} xSTRK</span>
        </div>
      </div>
      <p className="note">
        YT earns while the xSTRK rate rises, until maturity. Shown after the {formatPercent(state.feeRate)} fee.
      </p>
      <Action user={user} label="Claim" disabled={!ready} onClick={() => void submit()} connect={connect} />
    </div>
  );
}
