import { useEffect, useState } from 'react';
import { Fact, Joint, Primary, useSpend, type ActionProps } from './Actions';
import { SIMULATED_APY } from './config';
import { impliedApy, type PoolState } from './lib/amm';
import { isDeployed, loadMarketState, type Market, type MarketState } from './lib/chain';
import { Stop } from './lib/errors';
import { LEAST_LIFE, firstDeposit, openCalls, startingSplit, type Planned } from './lib/open';
import { ONE, daysUntil, formatDate, formatRate, formatRounded } from './lib/units';

const now = () => Math.floor(Date.now() / 1000);

export const hasEnded = (m: Market, state?: MarketState) => state?.expired ?? m.expiry <= now();

/** A row of maturities to choose from, by YT address, with a note under each. */
export function Maturities(props: {
  options: { yt: string; expiry: number; note: string }[];
  current: string;
  choose: (yt: string) => void;
  inSheet?: boolean;
}) {
  return (
    <div className={props.inSheet ? 'markets in-sheet' : 'markets'} role="group" aria-label="Maturity">
      {props.options.map(({ yt, expiry, note }) => (
        <button
          key={yt}
          type="button"
          aria-pressed={yt === props.current}
          className={yt === props.current ? 'market-chip on' : 'market-chip'}
          onClick={() => props.choose(yt)}
        >
          <span>{formatDate(expiry)}</span>
          <span className="market-chip-note num">{note}</span>
        </button>
      ))}
    </div>
  );
}

/** One button for each maturity, with the pool's rate. Shown once there is more than one market. */
export function MarketPicker(props: {
  markets: Market[];
  figures: Record<string, { state: MarketState; pool: PoolState | null }>;
  current: Market;
  choose: (yt: string) => void;
}) {
  const options = props.markets.map((m) => {
    const shown = props.figures[m.yt];
    let note = 'Reading…';
    if (hasEnded(m, shown?.state)) note = 'Ended';
    else if (shown) note = shown.pool ? `${formatRate(impliedApy(shown.pool))} a year` : 'No pool yet';
    return { yt: m.yt, expiry: m.expiry, note };
  });
  return <Maturities options={options} current={props.current.yt} choose={props.choose} />;
}

export const canOpen = (m: Planned) => m.open.expiry - now() > LEAST_LIFE;

/** The first deposit offered: enough for a few small locks. */
const FIRST_DEPOSIT = 100n * ONE;

/** Deploying costs about 1 STRK, and wallets hold more than that back while they send it. */
const DEPLOY_RESERVE = 3n * ONE;

/** For the owner: deploys a market from the settings and makes the first deposit, in one transaction. */
export function OpenMarket(p: ActionProps & { options: Planned[]; done: (yt: string) => void }) {
  const { options, market, state, pool } = p;
  const [chosen, setChosen] = useState(options[0].yt);
  const planned = options.find((o) => o.yt === chosen) ?? options[0];
  const spend = useSpend(p, DEPLOY_RESERVE);
  const { fill } = spend;
  // Starts with an amount in the form, so one look and one press are enough.
  useEffect(() => fill(FIRST_DEPOSIT), []);

  // Start where the pool on screen trades, or at the usual rate when that one has ended.
  const lnRate = Math.log(1 + (pool && !state.expired ? impliedApy(pool) : SIMULATED_APY));
  const { share, apy } = startingSplit(lnRate, planned, now());
  const first = firstDeposit(spend.sy, state.rate, share);
  const some = spend.amount !== null && spend.amount > 0n;
  const ready = p.canSign && some && spend.problem === null && first.pt > 0n && first.rest > 0n;

  async function submit() {
    const user = p.user;
    const amount = spend.amount;
    if (!user || amount === null) return;
    const ok = await p.run('Open the market', async () => {
      if (await isDeployed(planned.yt)) throw new Stop('This market is open already. It will show in a moment.');
      const [fresh, sy] = await Promise.all([loadMarketState(market), spend.exactSy()]);
      const start = startingSplit(lnRate, planned, now());
      const calls = openCalls(planned, user, spend.source.token, amount, sy, firstDeposit(sy, fresh.rate, start.share));
      return { kind: 'public', calls };
    });
    if (ok) p.done(planned.yt);
  }

  return (
    <>
      <Maturities
        options={options.map((o) => ({ yt: o.yt, expiry: o.open.expiry, note: `In ${daysUntil(o.open.expiry)} days` }))}
        current={planned.yt}
        choose={setChosen}
        inSheet
      />
      {spend.box('You put in')}
      <Joint />
      <div className="box quiet">
        <div className="box-line">
          <span>The pool starts at</span>
        </div>
        <div className="quote">
          {formatRate(apy)} <span className="unit">a year</span>
        </div>
        <div className="box-line">
          <span>
            {some ? `With ${formatRounded(first.rest, 2)} xSTRK and ${formatRounded(first.pt, 2)} PT in it` : 'Enter an amount'}
          </span>
        </div>
      </div>
      <dl className="facts">
        <Fact term="You keep">{some ? `${formatRounded(first.pt, 2)} YT and the pool's LP tokens` : '–'}</Fact>
        <Fact term="New contracts">YT, PT, pool, router and offer board</Fact>
      </dl>
      {spend.problem && <p className="problem">{spend.problem}</p>}
      <Primary p={p} label="Open this market" typed={spend.text} disabled={!ready} onClick={() => void submit()} />
      {spend.feeNote}
      <p className="fine">
        One transaction deploys the contracts and makes the first deposit, for about 1 STRK in network fees. If any step
        fails, none of them happen. You own the contracts and can withdraw the liquidity whenever you like.
      </p>
      {spend.sheet}
    </>
  );
}
