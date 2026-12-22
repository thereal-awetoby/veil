import { useEffect, useState, type ReactNode } from 'react';
import { AmountBox, MaxButton, Owned, Primary, StaticToken, type ActionProps } from './Actions';
import { FEE_RESERVE } from './config';
import { loadBalances } from './lib/chain';
import { shield, unshield } from './lib/private';
import { formatUnits, parseUnits, toInputText } from './lib/units';
import { IconCheck, Sheet, TokenMark } from './ui';

/** An amount this page moved from the wallet into the privacy pool. */
export type Added = { token: string; amount: bigint };

type Direction = 'in' | 'out';

/**
 * Above the Lock form in private mode: the steps until there is something to lock from, and after
 * that the private balance itself.
 */
export function PrivateStart(p: ActionProps) {
  const { privateBalances: b, held } = p;
  const [adding, setAdding] = useState(false);
  const some = b !== null && b.strk + b.xstrk > 0n;
  const sheet = adding && (
    <Sheet title="Add to your private balance" onClose={() => setAdding(false)}>
      <MovePrivate {...p} direction="in" done={() => setAdding(false)} />
    </Sheet>
  );
  if (some) {
    return (
      <div className="private-strip">
        <div>
          <span className="faint">Private balance</span>
          <span className="num own">
            {[b.strk > 0n && `${formatUnits(b.strk, 2)} STRK`, b.xstrk > 0n && `${formatUnits(b.xstrk, 2)} xSTRK`].filter(Boolean).join(', ')}
          </span>
        </div>
        <button type="button" className="pill" disabled={!p.canSign} onClick={() => setAdding(true)}>
          Add
        </button>
        {sheet}
      </div>
    );
  }
  // Exits can be kept in the shadow account, and locked again from there.
  const inShadow = (held?.xstrk ?? 0n) > 0n;
  return (
    <ol className="private-steps" aria-label="Before a private lock">
      <li className="done">
        <span className="step-mark" aria-hidden="true">
          <IconCheck size={14} />
        </span>
        <span className="step-text">Shadow account ready</span>
      </li>
      <li className={b ? 'done' : 'now'}>
        <span className="step-mark" aria-hidden="true">
          {b ? <IconCheck size={14} /> : 2}
        </span>
        <span className="step-text">
          {b ? 'Private balance: nothing in it yet' : 'Show your private balance'}
          {!b && <span className="faint">Your wallet asks before it shares it with this page.</span>}
        </span>
        <button type="button" className={b ? 'pill' : 'pill accent'} disabled={p.readingPrivate} onClick={p.showPrivate}>
          {p.readingPrivate ? 'Asking…' : b ? 'Look again' : 'Show'}
        </button>
      </li>
      <li className={b ? 'now' : ''}>
        <span className="step-mark" aria-hidden="true">
          3
        </span>
        <span className="step-text">
          Add STRK from your wallet
          <span className="faint">{inShadow ? 'Or lock the xSTRK your shadow account holds.' : 'Only if there is nothing in it.'}</span>
        </span>
        <button type="button" className={b ? 'pill accent' : 'pill'} disabled={!p.canSign} onClick={() => setAdding(true)}>
          Add
        </button>
        {sheet}
      </li>
    </ol>
  );
}

/** The private balance in the Portfolio, with ways in and out of it. */
export function PrivateBalance(p: ActionProps) {
  const b = p.privateBalances;
  const [moving, setMoving] = useState<Direction | null>(null);
  return (
    <section className="list" aria-label="Private balance">
      <div className="list-head">
        <h2 className="list-title">Private balance</h2>
        <button type="button" className="pill" disabled={p.readingPrivate} onClick={p.showPrivate}>
          {p.readingPrivate ? 'Asking wallet…' : b ? 'Refresh' : 'Show'}
        </button>
      </div>
      {(['strk', 'xstrk'] as const).map((kind) => (
        <div key={kind} className="token-row">
          <TokenMark kind={kind} />
          <div className="token-name">
            <span>{kind === 'strk' ? 'STRK' : 'xSTRK'}</span>
          </div>
          <div className="token-side">
            <span className="num own">{b ? formatUnits(b[kind], 4) : 'Hidden'}</span>
          </div>
        </div>
      ))}
      <p className="fine">
        {b && b.strk + b.xstrk === 0n
          ? 'There is nothing here yet. Add some from your wallet to lock privately.'
          : 'Held as private notes in the STRK20 pool. Your wallet asks before sharing them with Veil.'}
      </p>
      <div className="position-actions">
        <button type="button" className="pill" onClick={() => setMoving('in')}>
          Add from your wallet
        </button>
        <button type="button" className="pill" onClick={() => setMoving('out')}>
          Send to your wallet
        </button>
      </div>
      {moving && (
        <Sheet title={moving === 'in' ? 'Add to your private balance' : 'Send to your wallet'} onClose={() => setMoving(null)}>
          <MovePrivate {...p} direction={moving} done={() => setMoving(null)} />
        </Sheet>
      )}
    </section>
  );
}

/** Moves STRK or xSTRK between the connected wallet and the privacy pool, where private mode spends it. */
function MovePrivate(p: ActionProps & { direction: Direction; done: () => void }) {
  const { market, user, direction } = p;
  const into = direction === 'in';
  const [kind, setKind] = useState<'strk' | 'xstrk'>('strk');
  const [text, setText] = useState('');
  const [wallet, setWallet] = useState<{ strk: bigint; xstrk: bigint } | 'failed' | null>(null);
  const amount = parseUnits(text);

  useEffect(() => {
    if (!user || !into) return;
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
  }, [market, user, into]);

  const from = into ? (wallet === 'failed' ? null : wallet) : p.privateBalances;
  const has = from ? from[kind] : null;
  // The wallet pays the network fee in STRK, and takes its own for a private transaction.
  const most = has === null ? null : kind === 'strk' ? (has > FEE_RESERVE ? has - FEE_RESERVE : 0n) : has;
  const over = has !== null && amount !== null && amount > has;
  const ready = p.canSign && user !== null && amount !== null && amount > 0n && !over;

  async function submit() {
    if (amount === null || !user) return;
    const token = market[kind];
    const ok = await p.run(into ? 'Add to private balance' : 'Send to your wallet', async () => ({
      kind: 'private',
      actions: into ? shield(token, amount) : unshield(token, amount, user),
    }));
    if (!ok) return;
    if (into) p.noteAdded({ token, amount });
    p.done();
  }

  let balance: ReactNode = into ? 'Reading your wallet…' : 'Private balance hidden';
  if (into && wallet === 'failed') balance = 'Wallet balance not available';
  else if (has !== null) balance = <Owned key="has" text={`${into ? 'Wallet' : 'Private balance'} ${formatUnits(has, 2)}`} />;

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
        label={into ? 'You add' : 'You send'}
        text={text}
        setText={setText}
        side={[
          balance,
          !into && has === null ? (
            <button key="show" type="button" className="text-button" disabled={p.readingPrivate} onClick={p.showPrivate}>
              Show
            </button>
          ) : null,
          most !== null ? <MaxButton key="max" onClick={() => setText(toInputText(most))} /> : null,
        ]}
        token={<StaticToken kind={kind} label={kind === 'strk' ? 'STRK' : 'xSTRK'} />}
      />
      {over && <p className="problem">More than your {into ? 'wallet' : 'private balance'} holds.</p>}
      <Primary p={p} label={into ? 'Add to private balance' : 'Send to your wallet'} typed={text} disabled={!ready} onClick={() => void submit()} />
      <p className="fine">
        {into
          ? 'This step is public: anyone can see that your wallet put this amount into the privacy pool, and when. To keep the link hidden, wait a while and lock a different amount.'
          : 'This step is public: anyone can see this amount arrive in your wallet from the privacy pool, and when. To keep the link hidden, wait a while after an exit and send a different amount.'}{' '}
        The wallet takes a fee for private transactions.
      </p>
    </>
  );
}
