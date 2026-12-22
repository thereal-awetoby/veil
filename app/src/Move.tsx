import { useCallback, useEffect, useMemo, useState } from 'react';
import { Fact, Joint, Primary, QuoteBox, type ActionProps } from './Actions';
import { NETWORK_NAME, RETIRED, SLIPPAGE_BPS } from './config';
import { less, quoteAddLiquidity } from './lib/amm';
import { addLiquidityCalls, loadMarketState, loadPoolState, type Market } from './lib/chain';
import { Stop, holdTo } from './lib/errors';
import { leaveCalls, loadLeft, planLeave, type LeavePlan, type Left } from './lib/leave';
import { ONE, formatRounded, formatUnits } from './lib/units';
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

/** Shown to a wallet that still holds something in the retired deployment. */
export function MoveNotice({ retired, ...p }: ActionProps & { retired: Retired }) {
  const { left, plan, again } = retired;
  const [open, setOpen] = useState(false);
  if (p.mode !== 'public' || !left || !plan || plan.total < WORTH_MOVING) return null;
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

function MoveForm(p: ActionProps & { left: Left; plan: LeavePlan; again: () => void; done: () => void }) {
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
      const latest = await loadRetired(market, user);
      if (!latest) throw new Stop('Nothing is left in the first pool.');
      const current = planLeave(latest, now());
      holdTo(current.total, less(plan.total, SLIPPAGE_BPS.sell));
      const calls = leaveCalls(latest, current, user);
      if (add && market.pool) {
        const [target, targetState] = await Promise.all([loadPoolState(market.pool), loadMarketState(market)]);
        const { lp } = quoteAddLiquidity(target, targetState.index, current.total);
        holdTo(lp, less(quote?.lp ?? 0n, SLIPPAGE_BPS.sell));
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
