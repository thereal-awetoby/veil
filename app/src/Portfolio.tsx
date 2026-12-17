import { useState, type ReactNode } from 'react';
import type { ActionTab, Mode, PrivateBalances, Run } from './Actions';
import { EXPLORER_URL } from './config';
import type { PoolState } from './lib/amm';
import { syFromPy, unwrapCalls, type Balances, type Market, type MarketState } from './lib/chain';
import { moveToPrivate, runInShadow } from './lib/private';
import { ONE, daysUntil, formatDate, formatPercent, formatUnits } from './lib/units';
import { IconChevron, IconOut, PairMark, TokenMark, type TokenKind } from './ui';

export type Activity = {
  id: number;
  label: string;
  mode: Mode;
  status: 'signing' | 'pending' | 'confirmed' | 'failed';
  hash?: string;
};

type Props = {
  mode: Mode;
  market: Market;
  state: MarketState;
  pool: PoolState | null;
  user: string | null;
  holder: string | null;
  held: Balances | null;
  privateBalances: PrivateBalances | null;
  readingPrivate: boolean;
  showPrivate: () => void;
  canSign: boolean;
  run: Run;
  open: (tab: ActionTab) => void;
  connect: () => void;
  activity: Activity[];
};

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
      <PositionRow {...p} />
      <Holdings {...p} />
      {p.mode === 'private' && <PrivateBalance {...p} />}
      <ActivityList activity={p.activity} />
    </>
  );
}

function PositionRow(p: Props) {
  const [open, setOpen] = useState(true);
  const { market, state } = p;
  const pt = p.held?.pt ?? 0n;
  const yt = p.held?.yt ?? 0n;
  const claimable = p.held?.claimable ?? 0n;
  const pairs = state.expired ? pt : pt < yt ? pt : yt;
  const redeemable = syFromPy(pairs, state.index);

  return (
    <section className={open ? 'position open' : 'position'} aria-label="Fixed rate position">
      <div className="position-head">
        <PairMark />
        <div className="position-title">
          <span>xSTRK fixed rate</span>
          <span className="faint">
            {state.expired ? `Matured ${formatDate(market.expiry)}` : `Matures ${formatDate(market.expiry)}, in ${daysUntil(market.expiry)} days`}
          </span>
        </div>
        <dl className="position-cols">
          <div>
            <dt>PT</dt>
            <dd className="num">{formatUnits(pt, 2)}</dd>
          </div>
          <div>
            <dt>YT</dt>
            <dd className="num">{formatUnits(yt, 2)}</dd>
          </div>
          <div>
            <dt>Yield</dt>
            <dd className="num">{formatUnits(claimable, 4)}</dd>
          </div>
        </dl>
        <button
          type="button"
          className={claimable > 0n ? 'pill accent' : 'pill'}
          disabled={claimable === 0n}
          onClick={() => p.open('claim')}
        >
          Claim
        </button>
        <button
          type="button"
          className="icon-button turn"
          aria-expanded={open}
          aria-label={open ? 'Hide details' : 'Show details'}
          onClick={() => setOpen(!open)}
        >
          <IconChevron />
        </button>
      </div>
      {open && (
        <div className="position-body">
          <dl className="position-stats">
            <div>
              <dt>Due at maturity</dt>
              <dd>
                {formatUnits(pt, 2)} <span className="unit">STRK</span>
              </dd>
            </div>
            <div>
              <dt>{state.expired ? 'Redeems now for' : 'Pairs redeem now for'}</dt>
              <dd>
                {formatUnits(redeemable, 2)} <span className="unit">xSTRK</span>
              </dd>
            </div>
            <div>
              <dt>Yield to claim</dt>
              <dd>
                {formatUnits(claimable, 4)} <span className="unit">xSTRK</span>
              </dd>
            </div>
          </dl>
          {state.rate < state.index && pt > 0n && (
            <p className="warn">
              The xSTRK rate is below its high of {formatUnits(state.index)} STRK. At today's rate your PT redeems for{' '}
              {formatUnits((pt * state.rate) / state.index, 2)} STRK, and YT earns nothing until it recovers.
            </p>
          )}
          <div className="position-actions">
            <button type="button" className="pill" onClick={() => p.open('lock')}>
              {pt > 0n ? 'Lock more' : 'Lock'}
            </button>
            <button type="button" className="pill" disabled={pairs === 0n} onClick={() => p.open('redeem')}>
              Redeem
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function Holdings(p: Props) {
  const { market, state, held, mode } = p;
  if (!held) return null;
  const inShadow = mode === 'private';
  const busy = !p.canSign;

  function unwrap() {
    const holder = p.holder;
    const user = p.user;
    if (!held || !holder || !user) return;
    void p.run('Unwrap', async () => {
      const calls = unwrapCalls(market, holder, held.sy);
      return inShadow
        ? { kind: 'private', actions: runInShadow(market, user, calls, false) }
        : { kind: 'public', calls };
    });
  }

  function sweep(token: string) {
    const holder = p.holder;
    const user = p.user;
    if (!holder || !user) return;
    void p.run('Move to private balance', async () => ({ kind: 'private', actions: moveToPrivate(token, user, holder) }));
  }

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
      {held.lp > 0n && p.pool && (
        <TokenRow kind="lp" name="Pool LP" amount={held.lp} note={`${formatPercent((held.lp * ONE) / p.pool.totalLp)} of the pool`} />
      )}
      {held.sy > 0n && (
        <TokenRow kind="sy" name="SY" amount={held.sy} worth={(held.sy * state.rate) / ONE}>
          <button type="button" className="pill" disabled={busy} onClick={unwrap}>
            Unwrap to xSTRK
          </button>
        </TokenRow>
      )}
      {inShadow && (
        <p className="fine">
          Anyone can see this account's balances and activity. What stays hidden is that it belongs to your wallet.
        </p>
      )}
    </section>
  );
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
          <span className="faint">{formatUnits(props.worth, 2)} STRK</span>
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
