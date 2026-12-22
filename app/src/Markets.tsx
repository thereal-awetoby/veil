import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Fact, Owned, Primary, StaticToken, useSpend, type ActionProps } from './Actions';
import { OPENING, SIMULATED_APY } from './config';
import { impliedApy, quoteLock } from './lib/amm';
import { isDeployed, loadMarketState, type Balances } from './lib/chain';
import { Stop } from './lib/errors';
import { leaveCalls, planLeave, type Left } from './lib/leave';
import { LEAST_LIFE, firstDeposit, openCalls, shareOut, startingSplit, type Planned } from './lib/open';
import { ONE, daysUntil, formatDate, formatPlain, formatRate, formatRounded, formatSpan, formatUnits, suggest, termName } from './lib/units';
import { IconChevron, PairMark, Sheet, TokenMark } from './ui';

const now = () => Math.floor(Date.now() / 1000);

/** The maturities there are, and how to change to one. */
export type Choice = { every: ActionProps[]; choose: (yt: string) => void };

/** What the list says beside each maturity: what an amount locks, the pool's own rate, or what is held there. */
export type About = 'lock' | 'pool' | 'pt' | 'yt' | 'pair' | 'claim';

export type Term = { yt: string; expiry: number; ended?: boolean; main: ReactNode; detail?: ReactNode };

/** Maturities to choose one from, soonest first. */
export function Maturities(props: { options: Term[]; current: string; choose: (yt: string) => void; live?: boolean }) {
  const options = [...props.options].sort((a, b) => a.expiry - b.expiry);
  return (
    <ul className="choices terms" aria-label="Maturities" aria-live={props.live ? 'polite' : undefined}>
      {options.map(({ yt, expiry, ended, main, detail }) => {
        const on = yt === props.current;
        return (
          <li key={yt}>
            <button type="button" aria-pressed={on} className={on ? 'choice on' : 'choice'} onClick={() => props.choose(yt)}>
              <span className="choice-name">
                {ended ? 'Ended' : formatSpan(expiry)}
                <span className="faint">{formatDate(expiry)}</span>
              </span>
              <span className="term-value">
                <span className="num">{main}</span>
                {detail && <span className="faint num">{detail}</span>}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function termOf(m: ActionProps, about: About, strk: bigint): Term {
  const { market, state, pool, held } = m;
  const term = (main: ReactNode, detail?: ReactNode): Term => ({ yt: market.yt, expiry: market.expiry, ended: state.expired, main, detail });
  if (about === 'lock' || about === 'pool') {
    if (state.expired) return term('–');
    if (!pool) return term('–', 'No pool yet');
    if (pool.paused) return term('–', 'Paused');
    if (about === 'pool' || strk === 0n) return term(`${formatRate(impliedApy(pool))} a year`);
    const quote = quoteLock(pool, state.index, state.rate, now(), (strk * ONE) / state.rate);
    return quote
      ? term(`${formatRate(quote.apy)} a year`, `${formatRounded(quote.due, 2)} STRK, +${formatRounded(quote.due - strk, 2)}`)
      : term('–', 'Too large');
  }
  if (!held) return term('–');
  const owns = {
    pt: [held.pt, `${formatUnits(held.pt, 2)} PT`],
    yt: [held.yt, `${formatUnits(held.yt, 2)} YT`],
    pair: [held.pt < held.yt ? held.pt : held.yt, `${formatUnits(held.pt < held.yt ? held.pt : held.yt, 2)} of each`],
    claim: [held.claimable, `${formatUnits(held.claimable, 4)} xSTRK`],
  } as const;
  const [amount, text] = owns[about];
  return term(amount > 0n ? <Owned text={text} /> : <span className="faint">Nothing here</span>);
}

/**
 * The maturity a form works with, as a small button beside the figure it decides, which opens the
 * list of them. With nothing else to choose only the token shows, if the form has one.
 */
export function MaturityButton(p: ActionProps & Choice & { about: About; token?: 'pt' | 'yt' | 'pair' }) {
  const { market, state, every, about, token } = p;
  const [open, setOpen] = useState(false);
  // One that has ended is only of use to someone with something left in it.
  const options = every.filter(
    (m) => !m.state.expired || m.market.yt === market.yt || (m.held !== null && m.held.pt + m.held.lp + m.held.claimable > 0n),
  );
  if (options.length < 2) {
    if (!token) return null;
    return token === 'pair' ? <StaticToken pair label="PT + YT" /> : <StaticToken kind={token} label={token.toUpperCase()} />;
  }
  const strk = p.typed;
  const span = state.expired ? 'Ended' : formatSpan(market.expiry);
  return (
    <>
      <button
        type="button"
        className={token ? 'token-button' : 'token-button plain'}
        onClick={() => setOpen(true)}
        aria-label={`${span}${state.expired ? '' : ', until'} ${formatDate(market.expiry)}. Change the maturity`}
      >
        {token && (token === 'pair' ? <PairMark size={24} /> : <TokenMark kind={token} size={24} />)}
        {span}
        <IconChevron size={16} />
      </button>
      {open && (
        <Sheet title="Maturity" onClose={() => setOpen(false)}>
          {about === 'lock' && (
            <p className="sheet-text">
              {strk > 0n ? `What ${formatPlain(strk)} STRK locks at each, after fees and size.` : 'Each has its own pool and rate. These are before fees and size.'}
            </p>
          )}
          <Maturities
            options={options.map((m) => termOf(m, about, strk))}
            current={market.yt}
            choose={(yt) => {
              setOpen(false);
              p.choose(yt);
            }}
          />
        </Sheet>
      )}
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
