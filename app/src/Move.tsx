import { useEffect, useMemo, useState } from 'react';
import type { Call } from 'starknet';
import { Fact, Joint, Primary, QuoteBox, type ActionProps } from './Actions';
import { NETWORK_NAME, RETIRED, SLIPPAGE_BPS } from './config';
import { exitPlan, type ExitPlan } from './Portfolio';
import { less, quoteAddLiquidity, quoteRemoveLiquidity, type PoolState } from './lib/amm';
import { cancelCalls, loadOffers, type Offer } from './lib/board';
import {
  addLiquidityCalls,
  claimCalls,
  loadBalances,
  loadMarketState,
  loadPoolState,
  redeemCalls,
  removeLiquidityCalls,
  sellPtCalls,
  sellYtCalls,
  toAddress,
  unwrapCalls,
  type Balances,
  type Market,
  type MarketState,
} from './lib/chain';
import { Stop, holdTo } from './lib/errors';
import { ONE, formatRounded, formatUnits } from './lib/units';
import { Sheet } from './ui';

/** xSTRK below which a move is not worth its network fee. */
const WORTH_MOVING = ONE / 100n;

const now = () => Math.floor(Date.now() / 1000);

/** What a wallet still holds in the retired deployment. */
type Left = {
  market: Market;
  board: string;
  held: Balances;
  /** The wallet's own open PT offers there. */
  offers: Offer[];
  state: MarketState;
  pool: PoolState;
};

async function loadLeft(current: Market, user: string): Promise<Left | null> {
  if (!RETIRED) return null;
  const { board, ...contracts } = RETIRED;
  // xSTRK, STRK and the maturity are the same in both.
  const market: Market = { ...current, ...contracts };
  const [held, offers] = await Promise.all([loadBalances(market, user), loadOffers(board)]);
  const mine = offers.filter((o) => o.maker === toAddress(user));
  if (mine.length === 0 && held.lp + held.pt + held.yt + held.sy + held.claimable === 0n) return null;
  const [state, pool] = await Promise.all([loadMarketState(market), loadPoolState(contracts.pool)]);
  return { market, board, held, offers: mine, state, pool };
}

type Plan = {
  /** PT that comes back from cancelled offers. */
  offered: bigint;
  /** What the LP withdraws for. */
  out: { sy: bigint; pt: bigint };
  exit: ExitPlan;
  /** xSTRK in the wallet at the end, counting only the least that a sale may pay. */
  total: bigint;
};

/** Cancel offers, withdraw liquidity, redeem PT with YT, claim, unwrap. */
function planMove({ held, offers, state, pool }: Left, at: number): Plan {
  const offered = offers.reduce((sum, o) => sum + o.ptLeft, 0n);
  const out = held.lp > 0n ? quoteRemoveLiquidity(pool, held.lp) : { sy: 0n, pt: 0n };
  // PT or YT without its pair is sold only when none of the pool's liquidity is being withdrawn:
  // the quote is for the pool as it is now.
  const exit = exitPlan({ ...held, pt: held.pt + offered + out.pt }, state, held.lp > 0n ? null : pool, at);
  const sold = less((exit.ptOut ?? 0n) + (exit.ytOut ?? 0n), SLIPPAGE_BPS.sell);
  return { offered, out, exit, total: out.sy + exit.pairsOut + exit.claim + sold + held.sy };
}

/** Everything out of the retired deployment as xSTRK. Each step uses what the ones before it paid. */
function leaveCalls({ market, board, held, offers }: Left, { out, exit }: Plan, user: string): Call[] {
  const calls = offers.flatMap((o) => cancelCalls(o, board));
  if (held.lp > 0n) calls.push(...removeLiquidityCalls(market, user, held.lp, out.sy, out.pt));
  if (exit.pairs > 0n) calls.push(...redeemCalls(market, user, exit.pairs, exit.pairsOut));
  if (exit.claim > 0n) calls.push(...claimCalls(market, user, exit.claim));
  if (exit.ptOut !== null) calls.push(...sellPtCalls(market, user, exit.sellPt, less(exit.ptOut, SLIPPAGE_BPS.sell)));
  if (exit.ytOut !== null) calls.push(...sellYtCalls(market, user, exit.sellYt, less(exit.ytOut, SLIPPAGE_BPS.sell)));
  if (held.sy > 0n) calls.push(...unwrapCalls(market, user, held.sy));
  return calls;
}

/** Shown to a wallet that still holds something in the retired deployment. */
export function MoveNotice(p: ActionProps) {
  const { market, user, mode } = p;
  const [left, setLeft] = useState<Left | null>(null);
  const [open, setOpen] = useState(false);
  // Goes up to read again: when the sheet opens, after a move or a failed try, and after a failed read.
  const [reads, setReads] = useState(0);
  const again = () => setReads((n) => n + 1);

  useEffect(() => {
    if (!user) return;
    let live = true;
    let retry = 0;
    loadLeft(market, user).then(
      (found) => {
        if (live) setLeft(found);
      },
      () => {
        if (live) retry = window.setTimeout(again, 30_000);
      },
    );
    return () => {
      live = false;
      window.clearTimeout(retry);
    };
  }, [market, user, reads]);

  const plan = useMemo(() => (left ? planMove(left, now()) : null), [left]);
  if (mode !== 'public' || !left || !plan || plan.total < WORTH_MOVING) return null;
  return (
    <>
      <div className="banner note">
        <span>
          You still have about {formatRounded((plan.total * left.state.rate) / ONE, 0)} STRK in Veil's first{' '}
          {NETWORK_NAME} pool.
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
        <Sheet title="Move to the new pool" onClose={() => setOpen(false)}>
          <MoveForm
            {...p}
            left={left}
            plan={plan}
            again={again}
            done={() => {
              setOpen(false);
              setLeft(null);
              // Look once more when every node has caught up, in case something stayed behind.
              window.setTimeout(again, 8000);
            }}
          />
        </Sheet>
      )}
    </>
  );
}

function MoveForm(p: ActionProps & { left: Left; plan: Plan; again: () => void; done: () => void }) {
  const { market, state, pool, user, left, plan } = p;
  const { held, offers } = left;
  const { out, exit } = plan;
  const quote = pool ? quoteAddLiquidity(pool, state.index, plan.total) : null;
  let closed: string | null = null;
  if (!pool || state.expired) closed = 'The new pool is not open, so this withdraws to xSTRK.';
  else if (pool.paused) closed = 'The new pool is paused for now, so this withdraws to xSTRK.';
  else if (plan.total > state.capLeft) closed = 'The new pool is near its deposit cap, so this withdraws to xSTRK.';
  // Before maturity PT and YT redeem in pairs, so one of them can be left over.
  const odd = exit.sellPt > 0n && exit.ptOut === null ? exit.sellPt : exit.sellYt > 0n && exit.ytOut === null ? exit.sellYt : 0n;
  const oddName = exit.sellPt > 0n ? 'PT' : 'YT';

  async function submit(add: boolean) {
    if (!user) return;
    const ok = await p.run(add ? 'Move to the new pool' : 'Withdraw from the first pool', async () => {
      const latest = await loadLeft(market, user);
      if (!latest) throw new Stop('Nothing is left in the first pool.');
      const current = planMove(latest, now());
      holdTo(current.total, plan.total, SLIPPAGE_BPS.sell);
      const calls = leaveCalls(latest, current, user);
      if (add && market.pool) {
        const [target, targetState] = await Promise.all([loadPoolState(market.pool), loadMarketState(market)]);
        const { lp } = quoteAddLiquidity(target, targetState.index, current.total);
        holdTo(lp, quote?.lp ?? 0n, SLIPPAGE_BPS.sell);
        calls.push(...addLiquidityCalls(market, user, market.xstrk, current.total, less(lp, SLIPPAGE_BPS.sell)));
      }
      return { kind: 'public', calls };
    });
    if (ok) p.done();
    else p.again();
  }

  return (
    <>
      <p className="sheet-text">
        Veil moved to new contracts on 18 December. One transaction takes what you have out of the first pool
        {closed ? '.' : ' and adds it to the new one.'}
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
        label={closed ? 'You get' : 'Goes into the new pool'}
        amount={plan.total}
        digits={2}
        unit="xSTRK"
        note={`Worth ${formatRounded((plan.total * left.state.rate) / ONE, 2)} STRK today`}
        first
      />
      {!closed && quote && (
        <>
          <Joint />
          <QuoteBox label="You get" amount={quote.lp} digits={2} unit="LP" note={`and ${formatRounded(quote.yt, 2)} YT from the split`} />
        </>
      )}
      {closed && <p className="hint">{closed}</p>}
      {odd > 0n && (
        <p className="hint">
          {formatUnits(odd, 2)} {oddName} stays where it is: there is no {oddName === 'PT' ? 'YT' : 'PT'} left to redeem it with.
        </p>
      )}
      <Primary
        p={p}
        label={closed ? 'Withdraw to xSTRK' : 'Move to the new pool'}
        disabled={!p.canSign}
        onClick={() => void submit(!closed)}
      />
      {!closed && (
        <button type="button" className="text-button second" disabled={!p.canSign} onClick={() => void submit(false)}>
          Withdraw to xSTRK instead
        </button>
      )}
      <p className="fine">If any step fails, none of them happen.</p>
    </>
  );
}
