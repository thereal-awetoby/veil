import { useEffect, useMemo, useState } from 'react';
import { Fact, Primary, useSpend, type ActionProps } from './Actions';
import { OPENING, SIMULATED_APY } from './config';
import { impliedApy, quoteLock, type PoolState } from './lib/amm';
import { isDeployed, loadMarketState, type Balances, type Market, type MarketState } from './lib/chain';
import { Stop } from './lib/errors';
import { leaveCalls, planLeave, type Left } from './lib/leave';
import { LEAST_LIFE, firstDeposit, openCalls, shareOut, startingSplit, type Planned } from './lib/open';
import { ONE, daysUntil, formatDate, formatPlain, formatRate, formatRounded, formatSpan, suggest, termName } from './lib/units';

const now = () => Math.floor(Date.now() / 1000);

export const hasEnded = (m: Market, state?: MarketState) => state?.expired ?? m.expiry <= now();

/** A row of maturities to choose from, by YT address, soonest first, with a note under each. */
export function Maturities(props: {
  options: { yt: string; expiry: number; ended?: boolean; note: string }[];
  current: string;
  choose: (yt: string) => void;
  /** Shows the date as well, where nothing else on screen does. */
  dated?: boolean;
}) {
  const options = [...props.options].sort((a, b) => a.expiry - b.expiry);
  return (
    <div className={props.dated ? 'markets in-sheet' : 'markets'} role="group" aria-label="Maturity">
      {options.map(({ yt, expiry, ended, note }) => (
        <button
          key={yt}
          type="button"
          aria-pressed={yt === props.current}
          aria-label={`${ended ? '' : `${formatSpan(expiry)}, until `}${formatDate(expiry)}: ${note}`}
          className={yt === props.current ? 'market-chip on' : 'market-chip'}
          onClick={() => props.choose(yt)}
        >
          <span>{ended ? formatDate(expiry) : formatSpan(expiry)}</span>
          {props.dated && !ended && <span className="market-chip-note">{formatDate(expiry)}</span>}
          <span className="market-chip-note num">{note}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * One button for each maturity, with the rate it locks: for the amount typed in the form, or the
 * pool's own rate before there is one. Shown once there is more than one market.
 */
export function MarketPicker(props: {
  markets: Market[];
  figures: Record<string, { state: MarketState; pool: PoolState | null }>;
  current: Market;
  choose: (yt: string) => void;
  /** STRK typed in the form. */
  amount: bigint;
}) {
  const { markets, figures, amount } = props;
  const options = useMemo(
    () =>
      markets.map((m) => {
        const shown = figures[m.yt];
        const ended = hasEnded(m, shown?.state);
        let note = 'Reading…';
        if (ended) note = 'Ended';
        else if (shown && !shown.pool) note = 'No pool yet';
        else if (shown?.pool?.paused) note = 'Paused';
        else if (shown?.pool) {
          const { pool, state } = shown;
          const quote = amount > 0n ? quoteLock(pool, state.index, state.rate, now(), (amount * ONE) / state.rate) : null;
          note = amount === 0n ? formatRate(impliedApy(pool)) : quote ? formatRate(quote.apy) : 'Too large';
        }
        return { yt: m.yt, expiry: m.expiry, ended, note };
      }),
    [markets, figures, amount],
  );
  return (
    <>
      <Maturities options={options} current={props.current.yt} choose={props.choose} />
      <p className="picker-note">
        {amount > 0n ? `Yearly rate that ${formatPlain(amount)} STRK locks, after fees and size` : 'Yearly pool rate, before fees and size'}
      </p>
    </>
  );
}

export const canOpen = (m: Planned) => m.open.expiry - now() > LEAST_LIFE;

/** Maturities worth putting money in by default. Shorter ones are for trying what happens at the end, and come last. */
export const isLong = (expiry: number) => daysUntil(expiry) >= 50;
const longFirst = (a: { expiry: number }, b: { expiry: number }) =>
  Number(isLong(b.expiry)) - Number(isLong(a.expiry)) || a.expiry - b.expiry;

/** The first deposit offered for each market: enough for a few small locks. */
const FIRST_DEPOSIT = 100n * ONE;

/** Deploying a market costs about 1 STRK, and wallets hold more than that back while they send it. */
const DEPLOY_RESERVE = 3n * ONE;

/** Markets to put liquidity in, to tick on and off. */
export function MarketChoices(props: {
  options: { yt: string; expiry: number; note: string; gets: bigint | null }[];
  chosen: string[];
  setChosen: (chosen: string[]) => void;
}) {
  const { chosen, setChosen } = props;
  const options = [...props.options].sort(longFirst);
  return (
    <ul className="choices ticks" aria-label="Maturities">
      {options.map(({ yt, expiry, note, gets }) => {
        const on = chosen.includes(yt);
        return (
          <li key={yt}>
            <label className={on ? 'choice tick on' : 'choice tick'}>
              <input type="checkbox" checked={on} onChange={() => setChosen(on ? chosen.filter((c) => c !== yt) : [...chosen, yt])} />
              <span className="choice-name">
                {formatSpan(expiry)}
                <span className="faint">{formatDate(expiry)}</span>
              </span>
              <span className="term-value">
                <span className="num">{on && gets !== null ? `${formatRounded(gets, 2)} STRK` : '–'}</span>
                <span className="faint num">{note}</span>
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

/** Part of someone's liquidity in a pool, to take out as xSTRK. The PT that comes out is redeemed with their YT. */
function partOf(p: ActionProps, held: Balances, lp: bigint): Left {
  return {
    market: p.market,
    held: { ...held, strk: 0n, xstrk: 0n, sy: 0n, pt: 0n, claimable: 0n, lp },
    offers: [],
    state: p.state,
    pool: p.pool,
  };
}

/** For the owner: deploys markets from the settings and makes the first deposit in each, in one transaction. */
export function OpenMarkets(p: ActionProps & { options: Planned[]; done: (yt: string) => void }) {
  const { options, market, state, pool, held } = p;
  const [chosen, setChosen] = useState(() => {
    const long = options.filter((o) => isLong(o.open.expiry));
    return (long.length > 0 ? long : options.slice(0, 1)).map((o) => o.yt);
  });
  const opening = options.filter((o) => chosen.includes(o.yt));
  const count = opening.length;
  const [fromPool, setFromPool] = useState(false);
  const spend = useSpend(p, DEPLOY_RESERVE * BigInt(Math.max(1, count)));
  const { fill } = spend;

  // Starts with an amount in the form, so one look and one press are enough.
  const [touched, setTouched] = useState(false);
  const most = held ? held.strk - DEPLOY_RESERVE * BigInt(count) : 0n;
  const start = FIRST_DEPOSIT * BigInt(count);
  useEffect(() => {
    if (!touched && count > 0) fill(most > 0n && most < start ? suggest(most).value : start);
  }, [count, most > 0n]);

  // Taken out of the pool on screen, it is shared so that pool and the new ones end up alike.
  const roots = opening.map(() => OPENING.scalarRoot);
  const share = held && pool && count > 0 ? held.lp - shareOut(held.lp, [pool.scalarRoot, ...roots])[0] : 0n;
  const taking = useMemo(() => {
    if (!held || !pool || state.expired || share === 0n) return null;
    const left = partOf(p, held, share);
    return { left, plan: planLeave(left, now()) };
  }, [held, pool, state, share]);
  const canTake = taking !== null && taking.plan.total > ONE;
  const usesPool = fromPool && canTake;

  // Start where the pool on screen trades, or at the usual rate when that one has ended.
  const lnRate = Math.log(1 + (pool && !state.expired ? impliedApy(pool) : SIMULATED_APY));
  const sy = usesPool ? taking.plan.total : spend.sy;
  const each = shareOut(sy, roots);
  const first = opening.map((m, i) => firstDeposit(each[i], state.rate, startingSplit(lnRate, m, now()).share));
  const some = sy > 0n && (usesPool || (spend.amount !== null && spend.amount > 0n));
  const problem = count === 0 ? 'Choose at least one maturity.' : usesPool ? null : spend.problem;
  const ready = p.canSign && some && problem === null && first.every((f) => f.pt > 0n && f.rest > 0n);
  const strk = (v: bigint) => (v * state.rate) / ONE;

  async function submit() {
    const { user } = p;
    if (!user || count === 0) return;
    const ok = await p.run(count > 1 ? `Open ${count} markets` : 'Open the market', async () => {
      const there = await Promise.all(opening.map((m) => isDeployed(m.yt)));
      if (there.some(Boolean)) throw new Stop('One of these markets is open already. It will show in a moment.');
      const fresh = await loadMarketState(market);
      const amount = usesPool ? taking.plan.total : (spend.amount ?? 0n);
      const wrapped = usesPool ? amount : await spend.exactSy();
      const parts = shareOut(wrapped, roots);
      return {
        kind: 'public',
        calls: [
          ...(usesPool ? leaveCalls(taking.left, taking.plan, user) : []),
          ...openCalls(
            opening,
            user,
            usesPool ? market.xstrk : spend.source.token,
            amount,
            wrapped,
            opening.map((m, i) => firstDeposit(parts[i], fresh.rate, startingSplit(lnRate, m, now()).share)),
          ),
        ],
      };
    });
    if (ok) p.done(opening[0].yt);
  }

  return (
    <>
      <MarketChoices
        options={options.map((o) => ({
          yt: o.yt,
          expiry: o.open.expiry,
          note: `Starts at ${formatRate(startingSplit(lnRate, o, now()).apy)}`,
          gets: some && each.length > 0 ? strk(each[0]) : null,
        }))}
        chosen={chosen}
        setChosen={setChosen}
      />
      {canTake && (
        <div className="segments first" role="group" aria-label="Where the deposit comes from">
          <button type="button" aria-pressed={!usesPool} className={usesPool ? 'segment' : 'segment on'} onClick={() => setFromPool(false)}>
            From your wallet
          </button>
          <button type="button" aria-pressed={usesPool} className={usesPool ? 'segment on' : 'segment'} onClick={() => setFromPool(true)}>
            From the {termName(market.expiry)} pool
          </button>
        </div>
      )}
      {usesPool ? (
        <div className="box">
          <div className="box-line">
            <span>Taken out of the pool that ends {formatDate(market.expiry)}</span>
          </div>
          <div className="quote">
            {formatRounded(strk(taking.plan.total), 2)} <span className="unit">STRK</span>
          </div>
          <div className="box-line">
            <span>
              {held && held.lp > 0n ? Number((share * 100n) / held.lp) : 0}% of your liquidity there, so the same lock moves every pool's rate alike
            </span>
          </div>
        </div>
      ) : (
        <div onInput={() => setTouched(true)} onClick={() => setTouched(true)}>
          {spend.box(count > 1 ? 'You put in, for all of them' : 'You put in')}
        </div>
      )}
      <dl className="facts">
        <Fact term="You keep">
          {some && count > 0 ? `${formatRounded(first.reduce((sum, f) => sum + f.pt, 0n), 2)} YT and the LP tokens` : '–'}
        </Fact>
        <Fact term="Network fee">About {Math.max(1, count)} STRK</Fact>
      </dl>
      {problem && <p className="problem">{problem}</p>}
      <Primary
        p={p}
        label={count > 1 ? `Open ${count} markets` : 'Open this market'}
        typed={spend.text}
        disabled={!ready}
        onClick={() => void submit()}
      />
      {!usesPool && spend.feeNote}
      <p className="fine">
        One transaction deploys the contracts and makes the first deposits. If any step fails, none of them happen. You
        own the contracts and can withdraw the liquidity whenever you like.
      </p>
      {spend.sheet}
    </>
  );
}
