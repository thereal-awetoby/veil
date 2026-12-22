import { useCallback, useEffect, useRef, useState } from 'react';
import { ActionPanel, Fact, type ActionProps, type ActionSub, type ActionTab, type Mode, type PrivateBalances, type Run } from './Actions';
import { EXPLORER_URL, FAUCET_URL, MARKETS, NETWORK_NAME, PRIVATE_WALLET_API, SIMULATED_APY } from './config';
import { Calculator } from './Calculator';
import type { Activity } from './History';
import { Market } from './Market';
import { MarketPicker } from './Markets';
import { MoveNotice, useRetired } from './Move';
import { Portfolio } from './Portfolio';
import { impliedApy, type PoolState } from './lib/amm';
import { loadOffers, worthShowing, type Offer } from './lib/board';
import {
  Reverted,
  findMarkets,
  loadBalances,
  loadMarketState,
  loadMonth,
  loadPoolState,
  toAddress,
  waitForTx,
  type Balances,
  type Market as MarketInfo,
  type MarketState,
  type Month,
} from './lib/chain';
import { CANCELLED, Stop, answered, errorText, rawText } from './lib/errors';
import { isPlanned } from './lib/open';
import { offersPrivate, readPrivateBalances, resolveShadow, walletApi, type Shadow } from './lib/private';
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
import { CopyButton, IconChart, IconClose, IconEye, IconLock, IconOut, IconStack, IconVeil, Logo, Sheet, glide } from './ui';

type View = 'lock' | 'portfolio' | 'market';
const VIEWS: { id: View; label: string; Icon: typeof IconLock }[] = [
  { id: 'lock', label: 'Lock', Icon: IconLock },
  { id: 'portfolio', label: 'Portfolio', Icon: IconStack },
  { id: 'market', label: 'Market', Icon: IconChart },
];

/** How long the forms wait for the network before they are free again. */
const SLOW_AFTER = 120_000;

/** Markets that are not on screen are read again after this long, or sooner when something changed. */
const OTHERS_EVERY = 110_000;

type Figures = { state: MarketState; pool: PoolState | null };

/** The market that opens by default: the first in the settings that has not matured. */
const firstOpen = (markets: MarketInfo[]) => markets.find((m) => m.expiry * 1000 > Date.now()) ?? markets[0] ?? null;

/** A transaction in flight: waiting on the wallet (which builds the proof in private mode), then the network. */
type Flow = {
  label: string;
  mode: Mode;
  stage: 'wallet' | 'network';
  started: number;
  /** Stops waiting for the wallet and frees the forms. */
  drop: () => void;
};
type Status = {
  text: string;
  tone: 'info' | 'ok' | 'error';
  hash?: string;
  flow?: Flow;
  /** What to send along when asking for help: the wallet and the error in its own words. */
  details?: string;
};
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

  const [markets, setMarkets] = useState<MarketInfo[]>([]);
  /** The YT address of the market picked to be on screen, if any. */
  const [picked, setPicked] = useState<string | null>(null);
  /* All by the market's YT address. */
  const [figures, setFigures] = useState<Record<string, Figures>>({});
  const [offers, setOffers] = useState<Record<string, Offer[]>>({});
  /** By market and address, so one account's never show under another. */
  const [balances, setBalances] = useState<Record<string, Balances>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Goes up to read the contracts' addresses, and the last month of the rate, once more. */
  const [tries, setTries] = useState({ market: 0, month: 0 });
  const [month, setMonth] = useState<Month | 'failed' | null>(null);

  const [mode, setMode] = useState<Mode>('public');
  /** The Wallet API versions the wallet speaks. Null until it has said. */
  const [api, setApi] = useState<string[] | null>(null);
  const [shadow, setShadow] = useState<Shadow | null>(null);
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

  // Confirmations and cancellations clear themselves; errors and pending notes stay until dismissed.
  useEffect(() => {
    if (status?.tone !== 'ok' && status?.text !== CANCELLED) return;
    const id = window.setTimeout(() => setStatus((s) => (s === status ? null : s)), 6000);
    return () => window.clearTimeout(id);
  }, [status]);

  const user = account?.address ?? null;
  const holder = mode === 'private' ? (shadow?.address ?? null) : user;
  const market = markets.find((m) => m.yt === picked) ?? firstOpen(markets);
  // The retired deployment moves to the market that opens by default, whichever is on screen.
  const home = firstOpen(markets);
  const retired = useRetired(home, holder);

  useEffect(() => walletStore.subscribe((next) => setWallets([...next])), []);

  // The contracts' addresses. Nothing can show without them, so a failed read is tried again.
  const found = markets.length > 0;
  useEffect(() => {
    if (found) return;
    let live = true;
    let timer = 0;
    findMarkets().then(
      (all) => {
        if (live) setMarkets(all);
      },
      (e: unknown) => {
        if (!live) return;
        setLoadError(errorText(e));
        timer = window.setTimeout(() => setTries((t) => ({ ...t, market: t.market + 1 })), 10_000);
      },
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [found, tries.market]);

  /** Looks for markets opened since the page loaded. The ones already known keep their identity. */
  const lookForMarkets = useCallback(async () => {
    if (markets.length === 0 || markets.length === MARKETS.length) return;
    const more = await findMarkets(markets).catch(() => []);
    if (more.length === 0) return;
    const order = (m: MarketInfo) => MARKETS.findIndex((c) => c.yt === m.yt);
    setMarkets((all) =>
      [...all, ...more.filter((m) => !all.some((k) => k.yt === m.yt))].sort((x, y) => order(x) - order(y)),
    );
  }, [markets]);

  // A month of the xSTRK rate: the Market chart, the floating yield and the calculator all use it.
  const xstrk = market?.xstrk;
  useEffect(() => {
    if (!xstrk) return;
    let live = true;
    let timer = 0;
    loadMonth(xstrk).then(
      (loaded) => {
        if (live) setMonth(loaded);
      },
      () => {
        if (!live) return;
        setMonth('failed');
        timer = window.setTimeout(() => setTries((t) => ({ ...t, month: t.month + 1 })), 30_000);
      },
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [xstrk, tries.month]);
  const lastMonth = month === 'failed' ? null : month;

  // Only the acting address is polled, so the node is not asked about both together every 30 seconds.
  const reads = useRef({ started: 0, shown: new Map<string, number>(), offers: new Map<string, number>(), others: 0 });
  const readMarket = useCallback(
    async (m: MarketInfo) => {
      const turn = ++reads.current.started;
      const { shown, offers: listed } = reads.current;
      if (m.board) {
        // Offers are an extra: nothing waits for them, and when they cannot be read the last ones stay.
        loadOffers(m.board).then(
          (open) => {
            if (turn < (listed.get(m.yt) ?? 0)) return;
            listed.set(m.yt, turn);
            setOffers((all) => ({ ...all, [m.yt]: open }));
          },
          () => undefined,
        );
      }
      const [state, pool, held] = await Promise.all([
        loadMarketState(m),
        m.pool ? loadPoolState(m.pool) : Promise.resolve(null),
        holder ? loadBalances(m, holder) : Promise.resolve(null),
      ]);
      // An older read that took longer must not undo a newer one.
      if (turn < (shown.get(m.yt) ?? 0)) return;
      shown.set(m.yt, turn);
      // An empty pool cannot quote; treat it as not set up.
      setFigures((all) => ({ ...all, [m.yt]: { state, pool: pool && pool.totalLp > 0n ? pool : null } }));
      if (holder && held) setBalances((all) => ({ ...all, [`${m.yt}:${holder}`]: held }));
    },
    [holder],
  );
  const refresh = useCallback(
    async (everything = false) => {
      if (!market) return;
      const turn = reads.current.started + 1;
      const main = readMarket(market);
      if (everything || Date.now() - reads.current.others > OTHERS_EVERY) {
        // The first time around, the search for markets has only just finished.
        if (reads.current.others > 0) void lookForMarkets();
        reads.current.others = Date.now();
        // A failed read of these shows nowhere. Their last figures stay until the next one.
        for (const m of markets) if (m !== market) readMarket(m).catch(() => undefined);
      }
      try {
        await main;
        setLoadError(null);
      } catch (e) {
        if (turn >= (reads.current.shown.get(market.yt) ?? 0)) setLoadError(errorText(e));
      }
    },
    [market, markets, readMarket, lookForMarkets],
  );
  const latestRefresh = useRef(refresh);
  latestRefresh.current = refresh;

  // After a failed read the figures are old, so the next try comes sooner than the usual 30 seconds.
  useEffect(() => {
    if (!loadError || !market) return;
    const id = window.setTimeout(() => void latestRefresh.current(), 8000);
    return () => window.clearTimeout(id);
  }, [loadError, market]);

  // Every market at first, for another account and when one opens. After that, the one on screen.
  const readFor = useRef<{ markets: MarketInfo[]; holder: string | null } | null>(null);
  useEffect(() => {
    const before = readFor.current;
    readFor.current = { markets, holder };
    void refresh(before?.markets !== markets || before.holder !== holder);
  }, [refresh, markets, holder]);

  const again = useCallback(() => {
    if (market) void refresh();
    else setTries((t) => ({ ...t, market: t.market + 1 }));
  }, [market, refresh]);

  useEffect(() => {
    let last = 0;
    const look = () => {
      // Coming back from the wallet app fires several of these at once. One read is enough.
      if (document.visibilityState !== 'visible' || Date.now() - last < 2000) return;
      last = Date.now();
      again();
    };
    // Until the first read is in, that one keeps its own time: starting it over would only delay it.
    const id = window.setInterval(() => market && look(), 30_000);
    document.addEventListener('visibilitychange', look);
    window.addEventListener('focus', look);
    window.addEventListener('online', look);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', look);
      window.removeEventListener('focus', look);
      window.removeEventListener('online', look);
    };
  }, [market, again]);

  /** The request for the shadow account that is still wanted. Choosing Public drops it. */
  const asking = useRef<object | null>(null);

  /** Private state belongs to one account on one network. */
  const forgetPrivate = useCallback(() => {
    asking.current = null;
    setResolving(false);
    setMode('public');
    setShadow(null);
    setPrivateBalances(null);
  }, []);

  const clearWallet = useCallback(() => {
    setWallet(null);
    setAccount(null);
    setBalances({});
    setApi(null);
    setDialog((open) => (open === 'account' ? null : open));
    forgetPrivate();
  }, [forgetPrivate]);

  const attach = useCallback(async (w: Wallet, silent: boolean) => {
    try {
      const next = await connectWallet(w, silent);
      // Before the account shows, so nothing can be sent on another network in between.
      showChain(await walletChain(w));
      setWallet(w);
      setAccount(next);
      setApi(null);
      setDialog((open) => (open === 'wallets' ? null : open));
      rememberWallet(w.name);
      setApi(await walletApi(w));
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
      toTop();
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

  /** An error with the wallet it came from, to copy. Your own addresses are taken out, so it links nothing by itself. */
  function report(what: string, e: unknown): string {
    const mine = new Map([user, shadow?.address].flatMap((a, i) => (a ? [[BigInt(a), i === 0 ? '(my wallet)' : '(my shadow account)']] : [])));
    return [
      `Veil on ${NETWORK_NAME}, ${new Date().toISOString()}`,
      `${what}, ${mode} mode`,
      ...walletFacts().map(([name, value]) => `${name}: ${value}`),
      rawText(e).replace(/0x[0-9a-f]+/gi, (hex) => mine.get(BigInt(hex)) ?? hex),
    ].join('\n');
  }

  function walletFacts(): [string, string][] {
    return [
      ['Wallet', wallet?.name ?? 'None'],
      ['Wallet API', api === null ? 'Not read yet' : api.length > 0 ? api.join(', ') : 'It does not say'],
      ['Network', onChain ? NETWORK_NAME : (otherChain ?? 'Another network')],
    ];
  }

  async function chooseMode(next: Mode) {
    if (next === 'public') {
      if (resolving) setStatus(null);
      asking.current = null;
      setResolving(false);
      setMode('public');
      return;
    }
    if (mode === 'private') return;
    if (!account || !wallet) return openConnect();
    const turn = {};
    asking.current = turn;
    const wanted = () => asking.current === turn;
    setResolving(true);
    try {
      // Right after connecting, the wallet may still be saying what it supports.
      const versions = api ?? (await answered(walletApi(wallet)));
      if (!wanted()) return;
      if (api === null) setApi(versions);
      if (!offersPrivate(versions)) return setDialog('no-private');
      if (!onChain) return setStatus({ tone: 'error', text: `Switch your wallet to ${NETWORK_NAME} first.` });
      if (!shadow) {
        setStatus({ tone: 'info', text: 'Getting your shadow account from your wallet.' });
        const found = await answered(resolveShadow(account));
        if (!wanted()) return;
        setShadow(found);
        setStatus(null);
      }
      setMode('private');
    } catch (e) {
      if (wanted()) setStatus({ tone: 'error', text: errorText(e), details: report('Opening private mode', e) });
    } finally {
      if (wanted()) setResolving(false);
    }
  }

  async function showPrivate() {
    if (!account || !market) return;
    setReadingPrivate(true);
    try {
      const found = await answered(readPrivateBalances(account, [market.strk, market.xstrk]));
      setPrivateBalances({
        strk: found.get(toAddress(market.strk)) ?? 0n,
        xstrk: found.get(toAddress(market.xstrk)) ?? 0n,
      });
    } catch (e) {
      setStatus({ tone: 'error', text: errorText(e), details: report('Reading the private balance', e) });
    } finally {
      setReadingPrivate(false);
    }
  }

  // The transaction the forms are waiting for. An older one that is still open no longer holds them.
  const holding = useRef(0);

  const run: Run = async (label, build) => {
    if (!account) return false;
    const txMode = mode;
    const id = nextId.current++;
    holding.current = id;
    setBusy(true);
    const holds = () => holding.current === id;
    const letGo = () => {
      if (!holds()) return;
      holding.current = 0;
      setBusy(false);
    };
    const note = (change: Partial<Activity>) =>
      setActivity((list) =>
        list.some((a) => a.id === id)
          ? list.map((a) => (a.id === id ? { ...a, ...change } : a))
          : [{ id, label, mode: txMode, status: 'signing' as const, ...change }, ...list].slice(0, 8),
      );
    const forget = () => setActivity((list) => list.filter((a) => a.id !== id));
    const drop = () => {
      forget();
      letGo();
    };
    note({});
    const flow: Flow = { label, mode: txMode, stage: 'wallet', started: Date.now(), drop };
    setStatus({ tone: 'info', text: `${label}: confirm in your wallet.`, flow });

    let hash: string;
    try {
      const tx = await build();
      if (!holds()) return false;
      const sent = tx.kind === 'private' ? await account.strk20InvokeTransaction(tx.actions) : await account.execute(tx.calls);
      hash = sent.transaction_hash;
    } catch (e) {
      // Closed while the wallet was still deciding: there is nobody left to tell.
      if (!holds()) return false;
      const text = errorText(e);
      if (text === CANCELLED || e instanceof Stop) forget();
      else note({ status: 'failed' });
      setStatus({ tone: 'error', text, details: text === CANCELLED || e instanceof Stop ? undefined : report(label, e) });
      letGo();
      // The figures on screen were out of date.
      if (e instanceof Stop) void latestRefresh.current();
      return false;
    }

    note({ status: 'pending', hash });
    setStatus({ tone: 'info', text: `${label} sent. Waiting for the network.`, hash, flow: { ...flow, stage: 'network' } });
    // Sent from here on: forms clear unless it is known to have failed, so it is not sent twice.
    const landed = waitForTx(hash).then(
      async () => {
        note({ status: 'confirmed' });
        setStatus({ tone: 'ok', text: `${label} confirmed.`, hash });
        // Private notes changed: hide the old figures until the wallet shares them again.
        if (txMode === 'private') setPrivateBalances(null);
        await latestRefresh.current(true);
        // Public nodes can run a block or two behind the one that confirmed it.
        window.setTimeout(() => void latestRefresh.current(true), 6000);
        return true;
      },
      (e: unknown) => {
        if (e instanceof Reverted) {
          note({ status: 'failed' });
          setStatus({ tone: 'error', text: `${label} failed. ${errorText(e)}`, hash, details: report(label, e) });
          return false;
        }
        setStatus({ tone: 'info', text: `${label} is still waiting for the network. Check it on Voyager.`, hash });
        return true;
      },
    );
    let timer = 0;
    const slow = new Promise<true>((done) => {
      timer = window.setTimeout(() => {
        setStatus({ tone: 'info', text: `${label} is taking longer than usual. It will show here when it is confirmed.`, hash });
        done(true);
      }, SLOW_AFTER);
    });
    const ok = await Promise.race([landed, slow]);
    window.clearTimeout(timer);
    letGo();
    return ok;
  };

  function toTop(behavior = glide()) {
    window.scrollTo({ top: 0, behavior });
  }

  /** Each section opens at its top. Tapping the one on screen scrolls back up to it. */
  function show(next: View) {
    setView(next);
    toTop(next === view ? glide() : 'instant');
  }

  function openAction(next: ActionTab, side: ActionSub | null = null, yt: string | null = null) {
    if (yt) setPicked(yt);
    setTab(next);
    setSub(side);
    setVisit((v) => v + 1);
    setView('lock');
    toTop();
  }

  const canSign = !!user && onChain && !busy;
  /** What the screens need to show one market and act in it. Null until its figures are read. */
  function propsFor(m: MarketInfo): ActionProps | null {
    const shown = figures[m.yt];
    if (!shown) return null;
    return {
      mode,
      market: m,
      state: shown.state,
      pool: shown.pool,
      user,
      holder,
      held: holder ? (balances[`${m.yt}:${holder}`] ?? null) : null,
      privateBalances,
      canSign,
      run,
      connect: openConnect,
      onChain,
      switchChain: () => void changeChain(),
      showPrivate: () => void showPrivate(),
      readingPrivate,
      offers: offers[m.yt]?.filter((o) => worthShowing(o, holder ? toAddress(holder) : null)) ?? null,
      showOffers: () => {
        setPicked(m.yt);
        setView('market');
        window.setTimeout(() => document.querySelector('.offers')?.scrollIntoView({ behavior: glide() }), 50);
      },
      showPortfolio: () => show('portfolio'),
      month,
      floating: lastMonth?.yearly ?? null,
      pace: lastMonth?.here ?? null,
      elsewhere: lastMonth?.elsewhere ?? null,
      explainPrivacy: () => setDialog('privacy'),
    };
  }
  const every = markets.flatMap((m) => propsFor(m) ?? []);
  const shared = every.find((p) => p.market === market) ?? null;
  const pool = shared?.pool ?? null;
  const atHome = every.find((p) => p.market === home);

  return (
    <div className="app" data-mode={mode}>
      <header className="top">
        <div className="brand">
          <Logo />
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
              <span>Your wallet did not switch. Change it to {NETWORK_NAME} in the wallet itself, then come back.</span>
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

      {atHome && onChain && <MoveNotice key={user ?? ''} {...atHome} retired={retired} />}

      {!shared ? (
        <div className="setup" role="status">
          <p>{loadError ? `Could not read the market. ${loadError}` : 'Reading the market…'}</p>
          {loadError && (
            <button
              type="button"
              className="pill"
              onClick={() => {
                setLoadError(null);
                again();
              }}
            >
              Try again
            </button>
          )}
        </div>
      ) : (
        <main className="grid" data-view={view}>
          {markets.length > 1 && (
            <div className="area in-lock in-market area-picker">
              <MarketPicker markets={markets} figures={figures} current={shared.market} choose={setPicked} />
            </div>
          )}
          <div className="area in-lock area-identity">
            <Identity
              mode={mode}
              market={shared.market}
              pool={pool}
              holder={holder}
              held={shared.held}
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
            <Portfolio {...shared} every={every} retired={retired.worth} open={openAction} activity={activity} />
          </div>
          <div className="area in-market area-market">
            <Market
              {...shared}
              unopened={MARKETS.filter(isPlanned).filter((c) => !markets.some((m) => m.yt === c.yt))}
              opened={setPicked}
            />
          </div>
          {loadError && (
            <p className="problem area-note">
              Could not refresh. {loadError}{' '}
              <button type="button" className="text-button" onClick={again}>
                Try now
              </button>
            </p>
          )}
        </main>
      )}

      <nav className="tabbar" aria-label="Sections">
        {VIEWS.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            className={view === id ? 'tabbar-item on' : 'tabbar-item'}
            aria-current={view === id ? 'page' : undefined}
            onClick={() => show(id)}
          >
            <Icon size={22} />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {status?.flow && (
        <Progress
          flow={status.flow}
          hash={status.hash}
          onDismiss={() => {
            if (status.flow?.stage === 'wallet') status.flow.drop();
            setStatus(null);
          }}
        />
      )}
      {status && !status.flow && (
        <div className={`toast ${status.tone}`} role="status">
          <span>
            {status.text}
            {status.details && <CopyButton plain text={status.details} label="Copy details" done="Copied" />}
          </span>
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
          <dl className="facts wallet-facts">
            <Fact term="Network">{onChain ? NETWORK_NAME : (otherChain ?? 'Another network')}</Fact>
            <Fact term="Private mode">{api === null ? 'Checking…' : offersPrivate(api) ? 'Supported' : 'Not in this wallet yet'}</Fact>
          </dl>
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
          <dl className="facts wallet-facts">
            {walletFacts().map(([name, value]) => (
              <Fact key={name} term={name}>
                {value}
              </Fact>
            ))}
            <Fact term="Needed">{PRIVATE_WALLET_API} or later</Fact>
          </dl>
          <CopyButton
            text={[`Veil on ${NETWORK_NAME}, private mode`, ...walletFacts().map(([name, value]) => `${name}: ${value}`)].join('\n')}
            label="Copy these details"
            done="Copied"
          />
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
              <span>
                {!props.connected
                  ? `Connect a wallet to lock it${FAUCET_URL ? ' on testnet' : ''}.`
                  : held
                    ? 'Nothing locked yet.'
                    : 'Reading your balance…'}
              </span>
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
        {flow.stage === 'wallet' && !proving && seconds > 30 && (
          <p className="progress-note">Nothing in your wallet? Close this and try again.</p>
        )}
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
        {phone && <CopyButton text={window.location.href} label="Copy link" done="Link copied" />}
        <button type="button" className="pill" onClick={rescanWallets}>
          Look again
        </button>
      </div>
    </>
  );
}

function AccountDetails({ address }: { address: string }) {
  return (
    <div className="account">
      <span className="account-address">{address}</span>
      <div className="account-actions">
        <CopyButton text={address} label="Copy" done="Copied" />
        <a className="pill" href={`${EXPLORER_URL}/contract/${address}`} target="_blank" rel="noreferrer">
          Voyager <IconOut size={16} />
        </a>
      </div>
    </div>
  );
}
