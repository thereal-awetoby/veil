import { useCallback, useEffect, useRef, useState } from 'react';
import { ActionPanel, type ActionSub, type ActionTab, type Mode, type PrivateBalances, type Run } from './Actions';
import { APP_NAME, EXPLORER_URL, FAUCET_URL, NETWORK_NAME, PRIVATE_WALLET_API, SIMULATED_APY, YT_ADDRESS } from './config';
import { Calculator } from './Calculator';
import { Market } from './Market';
import { MoveNotice } from './Move';
import { Portfolio, type Activity } from './Portfolio';
import { impliedApy, type PoolState } from './lib/amm';
import { boardEnabled, loadOffers, type Offer } from './lib/board';
import {
  Reverted,
  loadBalances,
  loadMarket,
  loadMarketState,
  loadPoolState,
  loadRateHistory,
  rateGrowth,
  toAddress,
  waitForTx,
  type Balances,
  type Market as MarketInfo,
  type MarketState,
  type RatePoint,
} from './lib/chain';
import { readPrivateBalances, resolveShadow, supportsPrivate, type Shadow } from './lib/private';
import { formatDate, formatRate, formatUnits, shortAddress } from './lib/units';
import {
  connectWallet,
  disconnectWallet,
  chainName,
  isOurChain,
  walletChain,
  lastWallet,
  onPhone,
  rememberWallet,
  rescanWallets,
  switchChain,
  walletStore,
  watchWallet,
  xverseBrowserLink,
  type Account,
  type Wallet,
} from './lib/wallet';
import { IconChart, IconClose, IconCopy, IconEye, IconLock, IconOut, IconStack, IconVeil, Sheet, copyText } from './ui';

type View = 'lock' | 'portfolio' | 'market';
const VIEWS: { id: View; label: string; Icon: typeof IconLock }[] = [
  { id: 'lock', label: 'Lock', Icon: IconLock },
  { id: 'portfolio', label: 'Portfolio', Icon: IconStack },
  { id: 'market', label: 'Market', Icon: IconChart },
];

/** A transaction in flight: waiting on the wallet (which builds the proof in private mode), then the network. */
type Flow = { label: string; mode: Mode; stage: 'wallet' | 'network'; started: number };
type Status = { text: string; tone: 'info' | 'ok' | 'error'; hash?: string; flow?: Flow };
type Dialog = 'wallets' | 'account' | 'no-private' | 'about' | 'privacy' | null;

export function App() {
  const [wallets, setWallets] = useState<Wallet[]>(() => [...walletStore.getWallets()]);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [onChain, setOnChain] = useState(true);
  // The wallet's network when it is not ours, and whether asking it to switch failed.
  const [otherChain, setOtherChain] = useState<string | null>(null);
  const [switchFailed, setSwitchFailed] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);

  const [market, setMarket] = useState<MarketInfo | null>(null);
  const [state, setState] = useState<MarketState | null>(null);
  const [pool, setPool] = useState<PoolState | null>(null);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [balances, setBalances] = useState<Balances | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [month, setMonth] = useState<RatePoint[] | 'failed' | null>(null);

  const [mode, setMode] = useState<Mode>('public');
  const [privateApi, setPrivateApi] = useState<boolean | null>(null);
  const [shadow, setShadow] = useState<Shadow | null>(null);
  const [shadowBalances, setShadowBalances] = useState<Balances | null>(null);
  const [resolving, setResolving] = useState(false);
  const [privateBalances, setPrivateBalances] = useState<PrivateBalances | null>(null);
  const [readingPrivate, setReadingPrivate] = useState(false);

  const [view, setView] = useState<View>('lock');
  const [tab, setTab] = useState<ActionTab>('lock');
  // Set when another view opens a tab on one side, such as Sell YT. `visit` resets the form.
  const [sub, setSub] = useState<ActionSub | null>(null);
  const [visit, setVisit] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [activity, setActivity] = useState<Activity[]>([]);
  const nextId = useRef(1);

  // Confirmations clear themselves; errors and pending notes stay until dismissed.
  useEffect(() => {
    if (status?.tone !== 'ok') return;
    const id = window.setTimeout(() => setStatus((s) => (s === status ? null : s)), 6000);
    return () => window.clearTimeout(id);
  }, [status]);

  const user = account?.address ?? null;
  const holder = mode === 'private' ? (shadow?.address ?? null) : user;
  const held = mode === 'private' ? shadowBalances : balances;

  useEffect(() => walletStore.subscribe((next) => setWallets([...next])), []);

  useEffect(() => {
    if (!YT_ADDRESS) return;
    loadMarket()
      .then(setMarket)
      .catch((e: unknown) => setLoadError(errorText(e)));
  }, []);

  // A month of the xSTRK rate: the Market chart, the floating yield and the calculator all use it.
  useEffect(() => {
    if (!market) return;
    let live = true;
    loadRateHistory(market.xstrk, 30)
      .then((points) => (points.length >= 2 ? points : ('failed' as const)))
      .catch(() => 'failed' as const)
      .then((loaded) => {
        if (live) setMonth(loaded);
      });
    return () => {
      live = false;
    };
  }, [market]);
  const pace = Array.isArray(month) ? (rateGrowth(month)?.yearly ?? null) : null;

  // Only the acting address is polled, so the node is not asked about both together every 30 seconds.
  const shadowAddress = shadow?.address ?? null;
  const refresh = useCallback(async () => {
    if (!market) return;
    try {
      const [nextState, nextPool, nextOffers, nextBalances, nextShadow] = await Promise.all([
        loadMarketState(market),
        market.pool ? loadPoolState(market.pool) : Promise.resolve(null),
        boardEnabled() ? loadOffers() : Promise.resolve([]),
        user && mode === 'public' ? loadBalances(market, user) : Promise.resolve(undefined),
        shadowAddress && mode === 'private' ? loadBalances(market, shadowAddress) : Promise.resolve(undefined),
      ]);
      setState(nextState);
      // An empty pool cannot quote; treat it as not set up.
      setPool(nextPool && nextPool.totalLp > 0n ? nextPool : null);
      setOffers(nextOffers);
      if (nextBalances) setBalances(nextBalances);
      if (nextShadow) setShadowBalances(nextShadow);
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, [market, user, shadowAddress, mode]);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => void refresh(), 30_000);
    // Coming back from the wallet app or another tab: read again rather than wait for the next tick.
    const back = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('focus', back);
    };
  }, [refresh]);

  /** Private state belongs to one account on one network. */
  const forgetPrivate = useCallback(() => {
    setMode('public');
    setShadow(null);
    setShadowBalances(null);
    setPrivateBalances(null);
  }, []);

  const clearWallet = useCallback(() => {
    setWallet(null);
    setAccount(null);
    setBalances(null);
    setPrivateApi(null);
    forgetPrivate();
  }, [forgetPrivate]);

  const attach = useCallback(async (w: Wallet, silent: boolean) => {
    try {
      const next = await connectWallet(w, silent);
      setWallet(w);
      setAccount(next);
      await readChain(w);
      setDialog(null);
      rememberWallet(w.name);
      setPrivateApi(await supportsPrivate(w));
    } catch (e) {
      if (!silent) setStatus({ tone: 'error', text: errorText(e) });
    }
  }, []);

  // Reconnect without a prompt to the wallet used last time, once it shows up.
  const triedSilent = useRef(false);
  useEffect(() => {
    if (triedSilent.current || wallet) return;
    const name = lastWallet();
    const found = name ? wallets.find((w) => w.name === name) : undefined;
    if (!found) return;
    triedSilent.current = true;
    void attach(found, true);
  }, [wallets, wallet, attach]);

  // Follow account and network changes made in the wallet.
  const seen = useRef({ address: user, onChain });
  seen.current = { address: user, onChain };
  useEffect(() => {
    if (!wallet) return;
    return watchWallet(wallet, () => {
      connectWallet(wallet, true)
        .then(async (next) => {
          const id = await walletChain(wallet);
          const chain = isOurChain(id);
          if (next.address !== seen.current.address || chain !== seen.current.onChain) forgetPrivate();
          setAccount(next);
          showChain(id);
        })
        .catch(clearWallet);
    });
  }, [wallet, clearWallet, forgetPrivate]);

  // On phones the network is switched in the wallet app, which may not tell the page. Look again on return.
  useEffect(() => {
    if (!wallet || onChain) return;
    const look = () => {
      if (document.visibilityState === 'visible') walletChain(wallet).then(showChain, () => undefined);
    };
    document.addEventListener('visibilitychange', look);
    window.addEventListener('focus', look);
    return () => {
      document.removeEventListener('visibilitychange', look);
      window.removeEventListener('focus', look);
    };
  }, [wallet, onChain]);

  function openConnect() {
    setStatus(null);
    if (wallets.length === 1) void attach(wallets[0], false);
    else setDialog('wallets');
  }

  async function disconnect() {
    if (wallet) await disconnectWallet(wallet);
    rememberWallet(null);
    clearWallet();
    setDialog(null);
    setStatus(null);
  }

  function showChain(id: bigint) {
    const ours = isOurChain(id);
    setOnChain(ours);
    setOtherChain(ours ? null : chainName(id));
    if (ours) setSwitchFailed(false);
  }

  async function readChain(w: Wallet) {
    showChain(await walletChain(w));
  }

  async function changeChain() {
    if (!wallet) return;
    try {
      await switchChain(wallet);
      await readChain(wallet);
    } catch {
      // Some wallets, like Braavos on phones, cannot switch for a page. The banner says what to do.
      setSwitchFailed(true);
    }
  }

  async function checkChain() {
    if (!wallet) return;
    try {
      await readChain(wallet);
    } catch (e) {
      setStatus({ tone: 'error', text: errorText(e) });
    }
  }

  async function chooseMode(next: Mode) {
    if (next === mode) return;
    if (next === 'public') {
      setMode('public');
      return;
    }
    if (!account) return openConnect();
    if (!privateApi) return setDialog('no-private');
    if (!onChain) {
      setStatus({ tone: 'error', text: `Switch your wallet to ${NETWORK_NAME} first.` });
      return;
    }
    if (shadow) return setMode('private');
    setResolving(true);
    setStatus({ tone: 'info', text: 'Getting your shadow account from your wallet.' });
    try {
      const found = await resolveShadow(account);
      setShadow(found);
      setMode('private');
      setStatus(null);
    } catch (e) {
      setStatus({ tone: 'error', text: errorText(e) });
    } finally {
      setResolving(false);
    }
  }

  async function showPrivate() {
    if (!account || !market) return;
    setReadingPrivate(true);
    try {
      const found = await readPrivateBalances(account, [market.strk, market.xstrk]);
      setPrivateBalances({
        strk: found.get(toAddress(market.strk)) ?? 0n,
        xstrk: found.get(toAddress(market.xstrk)) ?? 0n,
      });
    } catch (e) {
      setStatus({ tone: 'error', text: errorText(e) });
    } finally {
      setReadingPrivate(false);
    }
  }

  const track = (id: number, change: Partial<Activity>) =>
    setActivity((list) => list.map((a) => (a.id === id ? { ...a, ...change } : a)));

  const run: Run = async (label, build) => {
    if (!account) return false;
    const txMode = mode;
    const id = nextId.current++;
    setBusy(true);
    const entry: Activity = { id, label, mode: txMode, status: 'signing' };
    setActivity((list) => [entry, ...list].slice(0, 8));
    const flow: Flow = { label, mode: txMode, stage: 'wallet', started: Date.now() };
    setStatus({ tone: 'info', text: `${label}: confirm in your wallet.`, flow });
    let hash: string | undefined;
    try {
      const tx = await build();
      const sent = tx.kind === 'private' ? await account.strk20InvokeTransaction(tx.actions) : await account.execute(tx.calls);
      hash = sent.transaction_hash;
      track(id, { status: 'pending', hash });
      setStatus({ tone: 'info', text: `${label} sent. Waiting for the network.`, hash, flow: { ...flow, stage: 'network' } });
      await waitForTx(hash);
      track(id, { status: 'confirmed' });
      setStatus({ tone: 'ok', text: `${label} confirmed.`, hash });
      // Private notes changed: hide the old figures until the wallet shares them again.
      if (txMode === 'private') setPrivateBalances(null);
      await refresh();
      return true;
    } catch (e) {
      const text = errorText(e);
      if (!hash) {
        if (text === CANCELLED) setActivity((list) => list.filter((a) => a.id !== id));
        else track(id, { status: 'failed' });
        setStatus({ tone: 'error', text });
      } else if (e instanceof Reverted) {
        track(id, { status: 'failed' });
        setStatus({ tone: 'error', text: `${label} failed. ${text}`, hash });
      } else {
        setStatus({ tone: 'info', text: `${label} is still waiting for the network. Check it on Voyager.`, hash });
      }
      return false;
    } finally {
      setBusy(false);
    }
  };

  function openAction(next: ActionTab, side: ActionSub | null = null) {
    setTab(next);
    setSub(side);
    setVisit((v) => v + 1);
    setView('lock');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  const canSign = !!user && onChain && !busy && !resolving;
  const shared =
    market && state
      ? {
          mode,
          market,
          state,
          pool,
          user,
          holder,
          held,
          privateBalances,
          canSign,
          run,
          connect: openConnect,
          showPrivate: () => void showPrivate(),
          readingPrivate,
          offers,
          showOffers: () => {
            setView('market');
            window.setTimeout(() => document.querySelector('.offers')?.scrollIntoView({ behavior: 'smooth' }), 50);
          },
          month,
          pace,
          explainPrivacy: () => setDialog('privacy'),
        }
      : null;

  return (
    <div className="app" data-mode={mode}>
      <header className="top">
        <div className="brand">
          <span className="wordmark">{APP_NAME}</span>
          <span className="network">{NETWORK_NAME}</span>
        </div>
        <div className="mode" role="group" aria-label="Mode">
          <button
            type="button"
            aria-pressed={mode === 'public'}
            className={mode === 'public' ? 'mode-option on' : 'mode-option'}
            onClick={() => void chooseMode('public')}
          >
            <IconEye size={18} />
            <span>Public</span>
          </button>
          <button
            type="button"
            aria-pressed={mode === 'private'}
            className={mode === 'private' ? 'mode-option on' : 'mode-option'}
            disabled={resolving}
            onClick={() => void chooseMode('private')}
          >
            <IconVeil size={18} />
            <span>{resolving ? 'Opening…' : 'Private'}</span>
          </button>
        </div>
        {user && wallet ? (
          <button type="button" className="wallet-chip" onClick={() => setDialog('account')} aria-label="Wallet">
            <img src={wallet.icon} alt="" width={22} height={22} />
            <span className="wallet-address">{shortAddress(user)}</span>
          </button>
        ) : (
          <button type="button" className="pill accent" onClick={openConnect}>
            Connect
          </button>
        )}
      </header>

      {user && !onChain && (
        <div className="banner">
          {switchFailed ? (
            <>
              <span>
                Your wallet can't switch from here. Switch it to {NETWORK_NAME} in the wallet, then come back.
              </span>
              <button type="button" className="pill" onClick={() => void checkChain()}>
                Check again
              </button>
            </>
          ) : (
            <>
              <span>Your wallet is on {otherChain ?? 'another network'}.</span>
              <button type="button" className="pill" onClick={() => void changeChain()}>
                Switch to {NETWORK_NAME}
              </button>
            </>
          )}
        </div>
      )}

      {shared && onChain && <MoveNotice key={user ?? ''} {...shared} />}

      {!YT_ADDRESS ? (
        <p className="setup">Set YT_ADDRESS in src/config.ts to the deployed YT contract.</p>
      ) : !shared ? (
        <p className="setup">{loadError ? `Could not read the market: ${loadError}` : 'Reading the market…'}</p>
      ) : (
        <main className="grid" data-view={view}>
          <div className="area in-lock area-identity">
            <Identity
              mode={mode}
              market={shared.market}
              pool={pool}
              holder={holder}
              held={held}
              connected={!!user}
              about={() => setDialog('about')}
              privacy={() => setDialog('privacy')}
            />
          </div>
          <div className="area in-lock area-action">
            <ActionPanel {...shared} tab={tab} setTab={setTab} sub={sub} visit={visit} />
          </div>
          <div className="area in-lock area-calc">
            <Calculator {...shared} />
          </div>
          <div className="area in-portfolio area-portfolio">
            <Portfolio {...shared} open={openAction} activity={activity} showMarket={() => setView('market')} />
          </div>
          <div className="area in-market area-market">
            <Market {...shared} />
          </div>
          {loadError && <p className="problem area-note">Could not refresh: {loadError}</p>}
        </main>
      )}

      <nav className="tabbar" aria-label="Sections">
        {VIEWS.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            className={view === id ? 'tabbar-item on' : 'tabbar-item'}
            aria-current={view === id ? 'page' : undefined}
            onClick={() => setView(id)}
          >
            <Icon size={22} />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {status?.flow && (
        <Progress flow={status.flow} hash={status.hash} onDismiss={() => setStatus(null)} />
      )}
      {status && !status.flow && (
        <div className={`toast ${status.tone}`} role="status">
          <span>{status.text}</span>
          {status.hash && (
            <a className="icon-link" href={`${EXPLORER_URL}/tx/${status.hash}`} target="_blank" rel="noreferrer">
              Voyager <IconOut size={16} />
            </a>
          )}
          <button type="button" className="icon-button" aria-label="Dismiss" onClick={() => setStatus(null)}>
            <IconClose size={18} />
          </button>
        </div>
      )}

      {dialog === 'wallets' && (
        <Sheet title="Connect a wallet" onClose={() => setDialog(null)}>
          {wallets.length === 0 ? (
            <NoWallet />
          ) : (
            <ul className="choices">
              {wallets.map((w) => (
                <li key={w.name}>
                  <button type="button" className="choice" onClick={() => void attach(w, false)}>
                    <img src={w.icon} alt="" width={32} height={32} />
                    <span className="choice-name">{w.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Sheet>
      )}

      {dialog === 'account' && wallet && user && (
        <Sheet title={wallet.name} onClose={() => setDialog(null)}>
          <AccountDetails address={user} />
          <p className="sheet-text">{onChain ? `Connected on ${NETWORK_NAME}.` : `On ${otherChain ?? 'another network'}.`}</p>
          <button type="button" className="pill" onClick={() => void disconnect()}>
            Disconnect
          </button>
        </Sheet>
      )}

      {dialog === 'about' && (
        <Sheet title="How Veil works" onClose={() => setDialog(null)}>
          <About expiry={market?.expiry ?? null} live={pool !== null} />
        </Sheet>
      )}

      {dialog === 'no-private' && (
        <Sheet title="Private mode" onClose={() => setDialog(null)}>
          <p className="sheet-text">
            Private mode needs a wallet with Starknet Wallet API {PRIVATE_WALLET_API}, such as Ready or Xverse.
            {wallet ? ` ${wallet.name} does not offer it yet.` : ''}
          </p>
          <Privacy />
        </Sheet>
      )}

      {dialog === 'privacy' && (
        <Sheet title="What stays private" onClose={() => setDialog(null)}>
          <Privacy />
        </Sheet>
      )}
    </div>
  );
}

function Identity(props: {
  mode: Mode;
  market: MarketInfo;
  pool: PoolState | null;
  holder: string | null;
  held: Balances | null;
  connected: boolean;
  about: () => void;
  privacy: () => void;
}) {
  const { mode, market, holder, held } = props;
  const pt = held?.pt ?? 0n;
  const yt = held?.yt ?? 0n;
  const lp = held?.lp ?? 0n;
  const claimable = held?.claimable ?? 0n;
  const privateMode = mode === 'private';

  return (
    <section className="identity" aria-label={privateMode ? 'Acting as your shadow account' : 'Acting as your wallet'}>
      <div className="identity-who">
        <span>{privateMode ? 'Shadow account' : props.connected ? 'Your wallet' : 'No wallet connected'}</span>
        {holder && (
          <a href={`${EXPLORER_URL}/contract/${holder}`} target="_blank" rel="noreferrer" className="identity-address">
            {shortAddress(holder)}
          </a>
        )}
      </div>

      {pt > 0n ? (
        <>
          <div className="identity-label">Due on {formatDate(market.expiry)}</div>
          <div className="identity-figure">
            {formatUnits(pt, 2)} <span className="unit">STRK</span>
          </div>
          <div className="identity-meta">
            <span>
              {formatUnits(pt, 2)} PT, {formatUnits(yt, 2)} YT
            </span>
            <span>Yield {formatUnits(claimable, 4)} xSTRK</span>
            {props.pool?.paused && <span className="tag">Pool paused</span>}
          </div>
        </>
      ) : (
        <>
          <div className="identity-label">Fixed until {formatDate(market.expiry)}</div>
          <div className="identity-figure">
            {formatRate(props.pool ? impliedApy(props.pool) : SIMULATED_APY)} <span className="unit">a year</span>
          </div>
          <div className="identity-meta">
            {!props.pool && <span className="tag">Simulated</span>}
            {props.pool?.paused && <span className="tag">Pool paused</span>}
            {yt > 0n || lp > 0n ? (
              <>
                <span>
                  You hold {[yt > 0n && `${formatUnits(yt, 2)} YT`, lp > 0n && `${formatUnits(lp, 2)} LP`].filter(Boolean).join(' and ')}
                </span>
                {claimable > 0n && <span>Yield {formatUnits(claimable, 4)} xSTRK</span>}
              </>
            ) : (
              <span>{props.connected ? 'Nothing locked yet.' : 'Connect a wallet to lock it.'}</span>
            )}
          </div>
        </>
      )}

      {privateMode && (
        <p className="identity-note">Not linked to your wallet on-chain. Its balances and activity are public.</p>
      )}
      <div className="identity-links">
        <button type="button" className="text-button" onClick={props.about}>
          How Veil works
        </button>
        {privateMode && (
          <button type="button" className="text-button" onClick={props.privacy}>
            What stays private
          </button>
        )}
      </div>
    </section>
  );
}

/** What private mode hides and what it does not, in plain terms. */
function Privacy() {
  return (
    <>
      <p className="sheet-text">
        In private mode a shadow account makes the calls for you. Your wallet controls it through the STRK20 privacy
        pool, funding it from your private balance and taking exits back there.
      </p>
      <div className="privacy">
        <div>
          <h3 className="privacy-head">Stays private</h3>
          <ul>
            <li>That the shadow account is yours.</li>
            <li>Your private balance in the privacy pool.</li>
            <li>Which deposit into the pool paid for what the shadow account does.</li>
          </ul>
        </div>
        <div>
          <h3 className="privacy-head">Public</h3>
          <ul>
            <li>The shadow account's address, balances, positions and trades.</li>
            <li>Amounts moved into and out of the shadow account, and when.</li>
            <li>Deposits into the privacy pool from your wallet, with their amounts and times.</li>
          </ul>
        </div>
      </div>
      <h3 className="privacy-head">Keeping the link hidden</h3>
      <ul className="privacy-tips">
        <li>Do not move the exact amount you just deposited into the privacy pool.</li>
        <li>Leave time between a deposit and using private mode.</li>
        <li>Send exits back to your private balance, not straight to your wallet.</li>
      </ul>
    </>
  );
}

/** Steps of a transaction in flight, with the time spent on it. A private proof takes about 30 seconds. */
function Progress({ flow, hash, onDismiss }: { flow: Flow; hash?: string; onDismiss: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const seconds = Math.max(0, Math.floor((now - flow.started) / 1000));
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const proving = flow.mode === 'private' && flow.stage === 'wallet';
  const steps =
    flow.mode === 'private'
      ? ['Confirm in your wallet', 'Your wallet builds a private proof, about 30 seconds', 'The network confirms it']
      : ['Confirm in your wallet', 'The network confirms it'];
  const current = flow.stage === 'wallet' ? 0 : steps.length - 1;
  // While the wallet works, both of its steps are current: the page cannot tell them apart.
  const isCurrent = (i: number) => i === current || (proving && i === 1);
  const fill = proving ? Math.min(0.92, seconds / 40) : null;
  return (
    <div className="toast info progress" role="status">
      <div className="progress-body">
        <div className="progress-head">
          <strong>{flow.label}</strong>
          <span className="faint num" aria-hidden="true">
            {clock}
          </span>
        </div>
        <ol className="progress-steps">
          {steps.map((s, i) => (
            <li key={s} className={i < current ? 'done' : isCurrent(i) ? 'now' : ''}>
              {s}
            </li>
          ))}
        </ol>
        {fill !== null && (
          <div className="progress-track" aria-hidden="true">
            <div className="progress-fill" style={{ width: `${fill * 100}%` }} />
          </div>
        )}
        {proving && seconds > 60 && <p className="progress-note">Still working. Proofs can take longer on a phone.</p>}
        {hash && (
          <a className="icon-link" href={`${EXPLORER_URL}/tx/${hash}`} target="_blank" rel="noreferrer">
            Voyager <IconOut size={16} />
          </a>
        )}
      </div>
      <button type="button" className="icon-button" aria-label="Dismiss" onClick={onDismiss}>
        <IconClose size={18} />
      </button>
    </div>
  );
}

/** A plain account of Veil for someone opening it for the first time. */
function About({ expiry, live }: { expiry: number | null; live: boolean }) {
  return (
    <>
      <p className="sheet-text">
        <strong>Lock a rate.</strong> Pay STRK or xSTRK and get PT. Each PT is worth 1 STRK at maturity
        {expiry ? `, on ${formatDate(expiry)},` : ','} paid in xSTRK. Buying it for less than 1 STRK now gives you a
        fixed rate.{live ? '' : ' Until the pool is set up, the rate shown is simulated.'}
      </p>
      <p className="sheet-text">
        <strong>Or keep the yield.</strong> YT collects the xSTRK staking yield until maturity. You can buy and sell PT
        and YT in the pool before then.
      </p>
      <p className="sheet-text">
        <strong>Supply liquidity.</strong> The pool holds xSTRK and PT. Suppliers earn the xSTRK yield, the fixed rate on
        the PT, and swap fees.
      </p>
      <p className="sheet-text">
        <strong>Private mode.</strong> A shadow account funded from your private balance makes the same calls. Nothing
        on-chain links it to your wallet, but its balances and activity are public.
      </p>
      <p className="sheet-text">
        <strong>Rates are in STRK, not dollars.</strong> What you get back is fixed in STRK. Its dollar value moves with
        the STRK price.
      </p>
      {FAUCET_URL && (
        <>
          <p className="sheet-text">
            <strong>Testnet only.</strong> Veil runs on Starknet {NETWORK_NAME} and its contracts are not audited. To try
            it, get free test STRK from the Starknet faucet.
          </p>
          <a className="pill accent" href={FAUCET_URL} target="_blank" rel="noreferrer">
            Get {NETWORK_NAME} STRK
          </a>
        </>
      )}
    </>
  );
}

/** Shown when no wallet announced itself. On a phone, wallets are apps with their own browser. */
function NoWallet() {
  const [copied, setCopied] = useState(false);
  const phone = onPhone();
  return (
    <>
      <p className="sheet-text">
        {phone
          ? "No wallet in this browser. Open this page in your wallet app's browser: Xverse can open it from here, and in Ready or Braavos you can paste the link."
          : 'No Starknet wallet found in this browser. Install a wallet extension such as Ready or Braavos, then look again.'}
      </p>
      <div className="sheet-actions">
        {phone && (
          <a className="pill accent" href={xverseBrowserLink()}>
            Open in Xverse
          </a>
        )}
        {phone && (
          <button type="button" className="pill" onClick={() => void copyText(window.location.href).then(setCopied)}>
            <IconCopy size={16} /> {copied ? 'Link copied' : 'Copy link'}
          </button>
        )}
        <button type="button" className="pill" onClick={rescanWallets}>
          Look again
        </button>
      </div>
    </>
  );
}

function AccountDetails({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="account">
      <span className="account-address">{address}</span>
      <div className="account-actions">
        <button
          type="button"
          className="pill"
          onClick={() => void copyText(address).then((ok) => setCopied(ok))}
        >
          <IconCopy size={16} /> {copied ? 'Copied' : 'Copy'}
        </button>
        <a className="pill" href={`${EXPLORER_URL}/contract/${address}`} target="_blank" rel="noreferrer">
          Voyager <IconOut size={16} />
        </a>
      </div>
    </div>
  );
}

const CANCELLED = 'Cancelled in the wallet.';

const KNOWN_ERRORS: [RegExp, string][] = [
  [/ZERO_BALANCE/, 'There was nothing to move to your private balance.'],
  [/NEGATIVE_DIFF/, 'This step took xSTRK out of the shadow account, so nothing went back to your private balance.'],
  [/INSUFFICIENT_BALANCE/, 'The shadow account does not hold enough for this.'],
  [/Market: paused/, 'The pool is paused for now. Withdrawing liquidity still works.'],
  [/(?:Market|Router|Board): slippage/, 'The price moved past your limit. Try again.'],
];

function errorText(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  if (/reject|refus|abort|cancel|denied/i.test(text)) return CANCELLED;
  for (const [pattern, message] of KNOWN_ERRORS) if (pattern.test(text)) return message;
  const reason = text.match(/'((?:SY|PT|YT|ERC20|Market|Router|Board): [^']+)'/);
  if (reason) return `${reason[1]}.`;
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}
