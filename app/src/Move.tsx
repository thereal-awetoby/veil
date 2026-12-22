import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Call } from 'starknet';
import { Fact, Joint, Primary, QuoteBox, type ActionProps } from './Actions';
import { NETWORK_NAME, OPENING, RETIRED, SIMULATED_APY, SLIPPAGE_BPS } from './config';
import { MarketChoices, canOpen, isLong } from './Markets';
import { impliedApy, less, quoteAddLiquidity } from './lib/amm';
import { addLiquidityCalls, isDeployed, loadMarketState, loadPoolState, toAddress, type Market } from './lib/chain';
import { Stop, holdTo } from './lib/errors';
import { leaveCalls, loadLeft, planLeave, type LeavePlan, type Left } from './lib/leave';
import { firstDeposit, openCalls, shareOut, startingSplit, type Planned } from './lib/open';
import { ONE, formatRate, formatRounded, formatUnits } from './lib/units';
import { Sheet } from './ui';

/** xSTRK below which a move is not worth its network fee. */
const WORTH_MOVING = ONE / 100n;

const now = () => Math.floor(Date.now() / 1000);

/** What `holder` still has in the retired deployment. xSTRK, STRK and the maturity are the same there. */
const loadRetired = (current: Market, holder: string) =>
  RETIRED ? loadLeft({ ...current, ...RETIRED }, holder) : Promise.resolve(null);

export type Retired = {
  /** Null when nothing is left there, and until it has been read. */
  left: Left | null;
  plan: LeavePlan | null;
  /** What it would pay now, in STRK. Null until it has been read. */
  worth: bigint | null;
  /** Reads it again. */
  again: () => void;
  /** Counts it as empty until the next read. */
  clear: () => void;
};

/** What the acting address still has in the retired deployment. */
export function useRetired(current: Market | null, holder: string | null): Retired {
  // By address, so one account's never shows for another.
  const [found, setFound] = useState<Record<string, Left | null>>({});
  // Goes up to read again: when the sheet opens, after a move or a failed try, and after a failed read.
  const [reads, setReads] = useState(0);
  const again = useCallback(() => setReads((n) => n + 1), []);

  useEffect(() => {
    if (!RETIRED || !current || !holder) return;
    let live = true;
    let retry = 0;
    loadRetired(current, holder).then(
      (left) => {
        if (live) setFound((all) => ({ ...all, [holder]: left }));
      },
      () => {
        if (live) retry = window.setTimeout(again, 30_000);
      },
    );
    return () => {
      live = false;
      window.clearTimeout(retry);
    };
  }, [current, holder, reads, again]);

  const left = (holder && found[holder]) || null;
  const plan = useMemo(() => (left ? planLeave(left, now()) : null), [left]);
  const read = !RETIRED || (holder !== null && found[holder] !== undefined);
  return {
    left,
    plan,
    worth: left && plan ? (plan.total * left.state.rate) / ONE : read ? 0n : null,
    again,
    clear: () => holder && setFound((all) => ({ ...all, [holder]: null })),
  };
}

/** Where it can go: the pools that are open and, for the owner, markets to open on the way. */
type Targets = { every: ActionProps[]; unopened: Planned[] };

/** Shown to a wallet that still holds something in the retired deployment. */
export function MoveNotice({ retired, ...p }: ActionProps & Targets & { retired: Retired }) {
  const { left, plan, again } = retired;
  const [open, setOpen] = useState(false);
  if (p.mode !== 'public' || !left || !plan || plan.total < WORTH_MOVING) return null;
  return (
    <>
      <div className="banner note">
        <span>
          You still have <span className="own">about {formatRounded((plan.total * left.state.rate) / ONE, 0)} STRK</span> in Veil's
          first {NETWORK_NAME} pool.
        </span>
        <button
          type="button"
          className="pill accent"
          onClick={() => {
            setOpen(true);
            again();
          }}
        >
          Move it
        </button>
      </div>
      {open && (
        <Sheet title="Move your liquidity" onClose={() => setOpen(false)}>
          <MoveForm
            {...p}
            left={left}
            plan={plan}
            again={again}
            done={() => {
              setOpen(false);
              retired.clear();
              // Look once more when every node has caught up, in case something stayed behind.
              window.setTimeout(again, 8000);
            }}
          />
        </Sheet>
      )}
    </>
  );
}

function MoveForm(p: ActionProps & Targets & { left: Left; plan: LeavePlan; again: () => void; done: () => void }) {
  const { market, state, pool, user, left, plan, every } = p;
  const { held, offers } = left;
  const { out, exit } = plan;
  const total = plan.total;

  const pools = every.flatMap((m) => (m.pool && !m.pool.paused && !m.state.expired && total <= m.state.capLeft ? [{ ...m, pool: m.pool }] : []));
  const owner = user !== null && toAddress(OPENING.owner) === toAddress(user) && toAddress(OPENING.sy) === market.sy;
  const planned = owner && pools.length > 0 ? p.unopened.filter(canOpen) : [];
  const [chosen, setChosen] = useState(() => [
    ...pools.filter((m) => pools.length === 1 || isLong(m.market.expiry)).map((m) => m.market.yt),
    ...planned.filter((m) => isLong(m.open.expiry)).map((m) => m.yt),
  ]);
  const into = pools.filter((m) => chosen.includes(m.market.yt));
  const opening = planned.filter((m) => chosen.includes(m.yt));
  const count = into.length + opening.length;
  // The open pools first, then the ones to open.
  const roots = [...into.map((m) => m.pool.scalarRoot), ...opening.map(() => OPENING.scalarRoot)];
  const parts = shareOut(total, roots);
  const gets = new Map([...into.map((m) => m.market.yt), ...opening.map((m) => m.yt)].map((yt, i) => [yt, (parts[i] * state.rate) / ONE]));

  let closed: string | null = null;
  if (pools.length === 0) {
    if (pool?.paused) closed = 'The new pool is paused for now, so this withdraws to xSTRK.';
    else if (pool && !state.expired) closed = 'The new pool is near its deposit cap, so this withdraws to xSTRK.';
    else closed = 'The new pool is not open, so this withdraws to xSTRK.';
  }
  // Before maturity PT and YT redeem in pairs, so one of them can be left over.
  const odd = exit.sellPt > 0n && exit.ptOut === null ? exit.sellPt : exit.sellYt > 0n && exit.ytOut === null ? exit.sellYt : 0n;
  const oddName = exit.sellPt > 0n ? 'PT' : 'YT';

  // New pools start where this market's own trades.
  const lnRate = Math.log(1 + (pool && !state.expired ? impliedApy(pool) : SIMULATED_APY));
  const seed = (m: Planned, sy: bigint, rate: bigint) => firstDeposit(sy, rate, startingSplit(lnRate, m, now()).share);
  const added = into.map((m, i) => quoteAddLiquidity(m.pool, m.state.index, parts[i]));
  const yt = added.reduce((sum, q) => sum + q.yt, 0n) + opening.reduce((sum, m, i) => sum + seed(m, parts[into.length + i], state.rate).pt, 0n);
  let label = count > 1 ? `Move to ${count} pools` : 'Move to the new pool';
  if (opening.length > 0) label = `Move and open ${opening.length} ${opening.length === 1 ? 'market' : 'markets'}`;
  let ending = ' and adds it to the new one.';
  if (closed) ending = '.';
  else if (opening.length > 0) ending = ', opens the markets you choose and shares it between the pools.';
  else if (count > 1) ending = ' and shares it between the ones you choose.';

  async function submit(add: boolean) {
    if (!user) return;
    const ok = await p.run(add ? label : 'Withdraw from the first pool', async () => {
      const latest = await loadRetired(market, user);
      if (!latest) throw new Stop('Nothing is left in the first pool.');
      const current = planLeave(latest, now());
      holdTo(current.total, less(total, SLIPPAGE_BPS.sell));
      const calls: Call[] = leaveCalls(latest, current, user);
      if (!add) return { kind: 'public', calls };
      const there = await Promise.all(opening.map((m) => isDeployed(m.yt)));
      if (there.some(Boolean)) throw new Stop('One of these markets is open already. It will show in a moment.');
      const shares = shareOut(current.total, roots);
      const fresh = await Promise.all(
        into.map(async (m) => {
          const [latestPool, latestState] = await Promise.all([loadPoolState(m.market.pool ?? ''), loadMarketState(m.market)]);
          return { pool: latestPool, state: latestState };
        }),
      );
      into.forEach((m, i) => {
        const { lp } = quoteAddLiquidity(fresh[i].pool, fresh[i].state.index, shares[i]);
        holdTo(lp, less(added[i].lp, SLIPPAGE_BPS.sell));
        calls.push(...addLiquidityCalls(m.market, user, market.xstrk, shares[i], less(lp, SLIPPAGE_BPS.sell)));
      });
      if (opening.length > 0) {
        const rest = shares.slice(into.length);
        const sum = rest.reduce((all, v) => all + v, 0n);
        const { rate } = fresh[0]?.state ?? (await loadMarketState(market));
        calls.push(...openCalls(opening, user, market.xstrk, sum, sum, opening.map((m, i) => seed(m, rest[i], rate))));
      }
      return { kind: 'public', calls };
    });
    if (ok) p.done();
    else p.again();
  }

  return (
    <>
      <p className="sheet-text">
        Veil moved to new contracts on 18 December. One transaction takes what you have out of the first pool{ending}
      </p>
      <dl className="facts steps">
        {offers.length > 0 && (
          <Fact term={offers.length === 1 ? 'Cancel your PT offer' : `Cancel your ${offers.length} PT offers`}>
            {formatUnits(plan.offered, 2)} PT back
          </Fact>
        )}
        {held.lp > 0n && (
          <Fact term={`Withdraw ${formatUnits(held.lp, 2)} LP`}>
            {formatRounded(out.sy, 2)} xSTRK, {formatRounded(out.pt, 2)} PT
          </Fact>
        )}
        {exit.pairs > 0n && (
          <Fact term={left.state.expired ? `Redeem ${formatUnits(exit.pairs, 2)} PT` : `Redeem ${formatUnits(exit.pairs, 2)} PT + YT`}>
            {formatRounded(exit.pairsOut, 2)} xSTRK
          </Fact>
        )}
        {exit.claim > 0n && <Fact term="Claim the yield">{formatRounded(exit.claim, 4)} xSTRK</Fact>}
        {exit.ptOut !== null && <Fact term={`Sell ${formatUnits(exit.sellPt, 2)} PT`}>{formatRounded(exit.ptOut, 2)} xSTRK</Fact>}
        {exit.ytOut !== null && <Fact term={`Sell ${formatUnits(exit.sellYt, 2)} YT`}>{formatRounded(exit.ytOut, 4)} xSTRK</Fact>}
        {held.sy > 0n && <Fact term="Unwrap SY">{formatRounded(held.sy, 4)} xSTRK</Fact>}
      </dl>
      <QuoteBox
        label={closed ? 'You get' : count > 1 ? 'Goes into the new pools' : 'Goes into the new pool'}
        amount={total}
        digits={2}
        unit="xSTRK"
        note={`Worth ${formatRounded((total * left.state.rate) / ONE, 2)} STRK today`}
        first
      />
      {!closed && pools.length + planned.length > 1 && (
        <MarketChoices
          options={[
            ...pools.map((m) => ({ yt: m.market.yt, expiry: m.market.expiry, note: `Open, ${formatRate(impliedApy(m.pool))}` })),
            ...planned.map((m) => ({ yt: m.yt, expiry: m.open.expiry, note: `Opens at ${formatRate(startingSplit(lnRate, m, now()).apy)}` })),
          ].map((o) => ({ ...o, gets: gets.get(o.yt) ?? null }))}
          chosen={chosen}
          setChosen={setChosen}
        />
      )}
      {!closed && count > 0 && (
        <>
          {pools.length + planned.length > 1 ? (
            <dl className="facts">
              <Fact term="You keep">{formatRounded(yt, 2)} YT and the LP tokens</Fact>
              {opening.length > 0 && <Fact term="Network fee">About {opening.length} STRK</Fact>}
            </dl>
          ) : (
            <>
              <Joint />
              <QuoteBox label="You get" amount={added[0]?.lp ?? 0n} digits={2} unit="LP" note={`and ${formatRounded(yt, 2)} YT from the split`} />
            </>
          )}
        </>
      )}
      {!closed && count === 0 && <p className="problem">Choose at least one maturity.</p>}
      {closed && <p className="hint">{closed}</p>}
      {odd > 0n && (
        <p className="hint">
          {formatUnits(odd, 2)} {oddName} stays where it is: there is no {oddName === 'PT' ? 'YT' : 'PT'} left to redeem it with.
        </p>
      )}
      <Primary
        p={p}
        label={closed ? 'Withdraw to xSTRK' : label}
        disabled={!p.canSign || (!closed && count === 0)}
        onClick={() => void submit(!closed)}
      />
      {!closed && (
        <button type="button" className="text-button second" disabled={!p.canSign} onClick={() => void submit(false)}>
          Withdraw to xSTRK instead
        </button>
      )}
      <p className="fine">
        {count > 1 && 'It is shared so that the same lock moves every pool’s rate alike. '}If any step fails, none of them happen.
      </p>
    </>
  );
}
