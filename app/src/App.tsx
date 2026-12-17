import { useCallback, useEffect, useRef, useState } from 'react';
import { APP_NAME, EXPLORER_URL, NETWORK_NAME, YT_ADDRESS } from './config';
import { RedeemForm, SplitForm, YieldForm, type FormProps, type Send } from './Forms';
import {
  loadBalances,
  loadMarket,
  loadMarketState,
  unwrapCalls,
  waitForTx,
  type Balances,
  type Market,
  type MarketState,
} from './lib/chain';
import { daysUntil, formatDate, formatUnits, shortAddress } from './lib/units';
import {
  connectWallet,
  disconnectWallet,
  isOnChain,
  lastWallet,
  rememberWallet,
  rescanWallets,
  switchChain,
  walletStore,
  watchWallet,
  type Account,
  type Wallet,
} from './lib/wallet';

type Tab = 'split' | 'redeem' | 'yield';
const TABS: { id: Tab; label: string }[] = [
  { id: 'split', label: 'Split' },
  { id: 'redeem', label: 'Redeem' },
  { id: 'yield', label: 'Yield' },
];

type Status = { text: string; hash?: string };

export function App() {
  const [wallets, setWallets] = useState<Wallet[]>(() => [...walletStore.getWallets()]);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [onChain, setOnChain] = useState(true);
  const [picking, setPicking] = useState(false);

  const [market, setMarket] = useState<Market | null>(null);
  const [state, setState] = useState<MarketState | null>(null);
  const [balances, setBalances] = useState<Balances | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [tab, setTab] = useState<Tab>('split');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);

  const user = account?.address ?? null;

  useEffect(() => walletStore.subscribe((next) => setWallets([...next])), []);

  useEffect(() => {
    if (!YT_ADDRESS) return;
    loadMarket()
      .then(setMarket)
      .catch((e: unknown) => setLoadError(errorText(e)));
  }, []);

  const refresh = useCallback(async () => {
    if (!market) return;
    try {
      const [nextState, nextBalances] = await Promise.all([
        loadMarketState(market),
        user ? loadBalances(market, user) : Promise.resolve(null),
      ]);
      setState(nextState);
      setBalances(nextBalances);
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, [market, user]);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => void refresh(), 30_000);
    return () => window.clearInterval(id);
  }, [refresh]);

  const clearWallet = useCallback(() => {
    setWallet(null);
    setAccount(null);
    setBalances(null);
  }, []);

  const attach = useCallback(async (w: Wallet, silent: boolean) => {
    try {
      const next = await connectWallet(w, silent);
      setWallet(w);
      setAccount(next);
      setOnChain(await isOnChain(w));
      setPicking(false);
      rememberWallet(w.name);
    } catch (e) {
      if (!silent) setStatus({ text: errorText(e) });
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
  useEffect(() => {
    if (!wallet) return;
    return watchWallet(wallet, () => {
      connectWallet(wallet, true)
        .then(async (next) => {
          setAccount(next);
          setOnChain(await isOnChain(wallet));
        })
        .catch(clearWallet);
    });
  }, [wallet, clearWallet]);

  function openConnect() {
    setStatus(null);
    if (wallets.length === 1) void attach(wallets[0], false);
    else setPicking(true);
  }

  async function disconnect() {
    if (wallet) await disconnectWallet(wallet);
    rememberWallet(null);
    clearWallet();
    setStatus(null);
  }

  async function changeChain() {
    if (!wallet) return;
    try {
      await switchChain(wallet);
      setOnChain(await isOnChain(wallet));
    } catch (e) {
      setStatus({ text: errorText(e) });
    }
  }

  const send: Send = async (label, build) => {
    if (!account) return false;
    setBusy(true);
    setStatus({ text: 'Confirm in your wallet.' });
    let hash: string | undefined;
    try {
      const calls = await build();
      const { transaction_hash } = await account.execute(calls);
      hash = transaction_hash;
      setStatus({ text: `${label} sent. Waiting for confirmation.`, hash });
      await waitForTx(hash);
      setStatus({ text: `${label} confirmed.`, hash });
      await refresh();
      return true;
    } catch (e) {
      setStatus({ text: errorText(e), hash });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const formProps: FormProps | null =
    market && state
      ? {
          market,
          state,
          balances,
          user,
          canSign: !!user && onChain && !busy,
          send,
          connect: openConnect,
        }
      : null;

  return (
    <div className="page">
      <header className="top">
        <div>
          <div className="name">{APP_NAME}</div>
          <div className="muted">{NETWORK_NAME}</div>
        </div>
        {user ? (
          <div className="who">
            <a href={`${EXPLORER_URL}/contract/${user}`} target="_blank" rel="noreferrer">
              {shortAddress(user)}
            </a>
            <button type="button" className="link" onClick={() => void disconnect()}>
              Disconnect
            </button>
          </div>
        ) : (
          <button type="button" className="secondary" onClick={openConnect}>
            Connect
          </button>
        )}
      </header>

      {picking && !user && (
        <section className="block">
          {wallets.length === 0 ? (
            <p>No Starknet wallet found in this browser. On a phone, open this page in your wallet app's browser.</p>
          ) : (
            <ul className="wallets">
              {wallets.map((w) => (
                <li key={w.name}>
                  <button type="button" className="wallet" onClick={() => void attach(w, false)}>
                    <img src={w.icon} alt="" width={24} height={24} />
                    {w.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="actions">
            {wallets.length === 0 && (
              <button type="button" className="secondary" onClick={rescanWallets}>
                Look again
              </button>
            )}
            <button type="button" className="link" onClick={() => setPicking(false)}>
              Close
            </button>
          </div>
        </section>
      )}

      {user && !onChain && (
        <section className="block">
          <p>Your wallet is on another network.</p>
          <button type="button" className="secondary" onClick={() => void changeChain()}>
            Switch to {NETWORK_NAME}
          </button>
        </section>
      )}

      {!YT_ADDRESS ? (
        <p className="note">Set YT_ADDRESS in src/config.ts to the deployed YT contract.</p>
      ) : (
        <>
          <section className="block">
            <div className="row">
              <span>Maturity</span>
              <span className="value">
                {market ? formatDate(market.expiry) : '…'}
                {market && state && (state.expired ? ' · matured' : ` · ${daysUntil(market.expiry)} days`)}
              </span>
            </div>
            <div className="row">
              <span>xSTRK rate</span>
              <span className="value">{state ? `1 xSTRK = ${formatUnits(state.rate)} STRK` : '…'}</span>
            </div>
            {state && state.rate < state.index && (
              <p className="note">
                The xSTRK rate is below its high of {formatUnits(state.index)} STRK. Until it recovers, each PT redeems
                for less than 1 STRK and YT earns nothing.
              </p>
            )}
          </section>

          {user && balances && market && state && (
            <section className="block">
              <div className="row">
                <span>STRK</span>
                <span className="value">{formatUnits(balances.strk)}</span>
              </div>
              <div className="row">
                <span>xSTRK</span>
                <span className="value">{formatUnits(balances.xstrk)}</span>
              </div>
              <div className="row">
                <span>PT</span>
                <span className="value">{formatUnits(balances.pt)}</span>
              </div>
              <div className="row">
                <span>YT</span>
                <span className="value">{formatUnits(balances.yt)}</span>
              </div>
              {balances.sy > 0n && (
                <div className="row">
                  <span>SY</span>
                  <span className="value">
                    {formatUnits(balances.sy)}{' '}
                    <button
                      type="button"
                      className="link"
                      disabled={busy || !onChain}
                      onClick={() => void send('Unwrap', async () => unwrapCalls(market, user, balances.sy))}
                    >
                      Unwrap
                    </button>
                  </span>
                </div>
              )}
              {balances.pt > 0n && (
                <p className="note">
                  {state.rate >= state.index
                    ? `Your PT redeems for ${formatUnits(balances.pt, 2)} STRK at maturity.`
                    : `Your PT redeems for ${formatUnits((balances.pt * state.rate) / state.index, 2)} STRK at today's xSTRK rate.`}
                </p>
              )}
            </section>
          )}

          {formProps && (
            <section className="block">
              <nav className="tabs">
                {TABS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={t.id === tab ? 'tab active' : 'tab'}
                    onClick={() => setTab(t.id)}
                  >
                    {t.label}
                  </button>
                ))}
              </nav>
              {tab === 'split' && <SplitForm {...formProps} />}
              {tab === 'redeem' && <RedeemForm {...formProps} />}
              {tab === 'yield' && <YieldForm {...formProps} />}
            </section>
          )}

          {loadError && <p className="problem">Could not read the market: {loadError}</p>}
        </>
      )}

      {status && (
        <p className="status">
          {status.text}{' '}
          {status.hash && (
            <a href={`${EXPLORER_URL}/tx/${status.hash}`} target="_blank" rel="noreferrer">
              View
            </a>
          )}
        </p>
      )}
    </div>
  );
}

function errorText(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  if (/reject|refus|abort|cancel|denied/i.test(text)) return 'Cancelled in the wallet.';
  const reason = text.match(/'((?:SY|PT|YT|ERC20): [^']+)'/);
  if (reason) return `${reason[1]}.`;
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}
