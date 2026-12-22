import { useMemo, useState } from 'react';
import { Fact, Joint, KeepChoice, Primary, QuoteBox, type ActionProps } from './Actions';
import { SLIPPAGE_BPS } from './config';
import { Maturities } from './Markets';
import { impliedApy, less, lockedApy, ptForSy, ptToAsk, roomToLock } from './lib/amm';
import { buyPtCalls, loadMarketState, loadPoolState, toAddress } from './lib/chain';
import { Stop, holdTo } from './lib/errors';
import { leaveCalls, loadLeft, planLeave, type LeavePlan, type Left } from './lib/leave';
import { runInShadow } from './lib/private';
import { ONE, digitsFor, formatDate, formatRate, formatRounded, formatUnits } from './lib/units';
import { Sheet } from './ui';

const now = () => Math.floor(Date.now() / 1000);

/** What the acting address has in a market that has matured. YT is worth nothing by then, so it does not count. */
function leftIn(p: ActionProps): Left | null {
  if (!p.held) return null;
  const me = p.holder ? toAddress(p.holder) : null;
  const offers = (p.offers ?? []).filter((o) => o.maker === me);
  // Loose SY is the same token in every market. The wallet's list of tokens takes care of it.
  const held = { ...p.held, sy: 0n, yt: 0n };
  if (offers.length === 0 && held.pt + held.lp + held.claimable === 0n) return null;
  return { market: p.market, held, offers, state: p.state, pool: p.pool };
}

export const paysOut = (p: ActionProps) => leftIn(p) !== null;

/** A market that has matured: what it pays, and what to do with it. */
export function EndedCard(p: ActionProps & { running: ActionProps[] }) {
  const { market, state, held, offers } = p;
  const [sheet, setSheet] = useState<'again' | 'out' | null>(null);
  const left = useMemo(() => leftIn(p), [market, state, held, offers, p.pool, p.holder]);
  const plan = useMemo(() => (left ? planLeave(left, now()) : null), [left]);
  if (!left || !plan) return null;
  const targets = p.running.filter((t) => t.pool !== null && !t.pool.paused && !t.state.expired);
  const strk = (sy: bigint) => (sy * state.rate) / ONE;
  const loose = left.held.pt + plan.offered;
  return (
    <section className="list ended" aria-label={`Ended ${formatDate(market.expiry)}`}>
      <h2 className="list-title">Ended {formatDate(market.expiry)}</h2>
      <p className="fine flush">This is ready to take out, or to lock again.</p>
      <div className="hero-figure">
        {formatRounded(strk(plan.total), 2)} <span className="unit">STRK</span>
      </div>
      <dl className="facts">
        {loose > 0n && <Fact term={`${formatUnits(loose, 2)} PT`}>{formatRounded(strk((loose * ONE) / state.index), 2)} STRK</Fact>}
        {left.held.lp > 0n && (
          <Fact term="Pool liquidity">{formatRounded(strk(plan.out.sy + (plan.out.pt * ONE) / state.index), 2)} STRK</Fact>
        )}
        {left.held.claimable > 0n && <Fact term="Yield to claim">{formatRounded(strk(left.held.claimable), 4)} STRK</Fact>}
        <Fact term="Paid as">{formatRounded(plan.total, 4)} xSTRK</Fact>
      </dl>
      <div className="position-actions">
        {targets.length > 0 && (
          <button type="button" className="pill accent" onClick={() => setSheet('again')}>
            Lock again
          </button>
        )}
        <button type="button" className={targets.length > 0 ? 'pill' : 'pill accent'} onClick={() => setSheet('out')}>
          Take it out
        </button>
      </div>
      {sheet === 'again' && (
        <Sheet title="Lock again" onClose={() => setSheet(null)}>
          <LockAgain {...p} left={left} plan={plan} targets={targets} done={() => setSheet(null)} />
        </Sheet>
      )}
      {sheet === 'out' && (
        <Sheet title="Take it out" onClose={() => setSheet(null)}>
          <TakeOut {...p} left={left} plan={plan} done={() => setSheet(null)} />
        </Sheet>
      )}
    </section>
  );
}

type FormProps = ActionProps & { left: Left; plan: LeavePlan; done: () => void };

/** Reads the market again and plans the exit from that. Stops if there is nothing left, or less than was shown. */
async function freshPlan({ market, holder, plan }: FormProps): Promise<{ left: Left; plan: LeavePlan }> {
  const latest = holder ? await loadLeft(market, holder) : null;
  if (!latest) throw new Stop('Nothing is left in this market.');
  const left = { ...latest, held: { ...latest.held, sy: 0n, yt: 0n } };
  const current = planLeave(left, now());
  holdTo(current.total, less(plan.total, SLIPPAGE_BPS.sell));
  return { left, plan: current };
}

function Steps({ left, plan }: { left: Left; plan: LeavePlan }) {
  const { held, offers } = left;
  return (
    <dl className="facts steps">
      {offers.length > 0 && (
        <Fact term={offers.length === 1 ? 'Cancel your PT offer' : `Cancel your ${offers.length} PT offers`}>
          {formatUnits(plan.offered, 2)} PT back
        </Fact>
      )}
      {held.lp > 0n && (
        <Fact term={`Withdraw ${formatUnits(held.lp, 2)} LP`}>
          {formatRounded(plan.out.sy, 2)} xSTRK, {formatRounded(plan.out.pt, 2)} PT
        </Fact>
      )}
      {plan.exit.pairs > 0n && (
        <Fact term={`Redeem ${formatUnits(plan.exit.pairs, 2)} PT`}>{formatRounded(plan.exit.pairsOut, 4)} xSTRK</Fact>
      )}
      {plan.exit.claim > 0n && <Fact term="Claim the yield">{formatRounded(plan.exit.claim, 4)} xSTRK</Fact>}
    </dl>
  );
}

function TakeOut(p: FormProps) {
  const { mode, market, state, left, plan } = p;
  const [keep, setKeep] = useState(false);

  async function submit() {
    const { holder, user } = p;
    if (!holder || !user) return;
    const ok = await p.run('Take it out', async () => {
      const fresh = await freshPlan(p);
      const calls = leaveCalls(fresh.left, fresh.plan, holder);
      return mode === 'private' ? { kind: 'private', actions: runInShadow(market, user, calls, keep) } : { kind: 'public', calls };
    });
    if (ok) p.done();
  }

  return (
    <>
      <Steps left={left} plan={plan} />
      <QuoteBox label="You get" amount={plan.total} unit="xSTRK" note={`Worth ${formatRounded((plan.total * state.rate) / ONE, 2)} STRK today`} first />
      {mode === 'private' && <KeepChoice keep={keep} setKeep={setKeep} />}
      <Primary p={p} label="Take it out" disabled={!p.canSign || plan.total === 0n} onClick={() => void submit()} />
      <p className="fine">One transaction. If any step fails, none of them happen.</p>
    </>
  );
}

/** Takes everything out of the market that ended and buys PT with it in one that is running, in one transaction. */
function LockAgain(p: FormProps & { targets: ActionProps[] }) {
  const { mode, market, left, plan, targets } = p;
  const [chosen, setChosen] = useState(targets[0].market.yt);
  const target = targets.find((t) => t.market.yt === chosen) ?? targets[0];
  const { state, pool } = target;
  const { expiry } = target.market;

  const quote = useMemo(() => {
    if (!pool) return null;
    const at = now();
    try {
      const room = roomToLock(pool, state.index, state.rate, at);
      const most = room ? (room.strk * ONE) / state.rate : 0n;
      const spent = plan.total < most ? plan.total : most;
      const pt = ptToAsk(ptForSy(pool, state.index, at, spent), expiry, at);
      const apy = lockedApy((spent * state.rate) / ONE, pt, expiry, at);
      return pt > 0n && apy > 0 ? { spent, pt, apy } : null;
    } catch {
      return null;
    }
  }, [pool, state, plan.total, expiry]);
  const rest = quote ? plan.total - quote.spent : 0n;

  async function submit() {
    const { holder, user } = p;
    const { pool: address } = target.market;
    if (!holder || !user || !address || !quote) return;
    const ok = await p.run('Lock again', async () => {
      const [fresh, nextPool, nextState] = await Promise.all([freshPlan(p), loadPoolState(address), loadMarketState(target.market)]);
      const spent = quote.spent < fresh.plan.total ? quote.spent : fresh.plan.total;
      const pt = ptToAsk(ptForSy(nextPool, nextState.index, now(), spent), expiry, now());
      holdTo(pt, ptToAsk(quote.pt, expiry, now()));
      const calls = [
        ...leaveCalls(fresh.left, fresh.plan, holder),
        ...buyPtCalls(target.market, holder, market.xstrk, spent, pt),
      ];
      return mode === 'private' ? { kind: 'private', actions: runInShadow(market, user, calls, true) } : { kind: 'public', calls };
    });
    if (ok) p.done();
  }

  return (
    <>
      {targets.length > 1 && (
        <Maturities
          options={targets.map((t) => ({
            yt: t.market.yt,
            expiry: t.market.expiry,
            note: t.pool ? `${formatRate(impliedApy(t.pool))} a year` : '',
          }))}
          current={target.market.yt}
          choose={setChosen}
          inSheet
        />
      )}
      <Steps left={left} plan={plan} />
      <QuoteBox
        label="You lock"
        amount={quote?.spent ?? plan.total}
        unit="xSTRK"
        note={`Worth ${formatRounded(((quote?.spent ?? plan.total) * state.rate) / ONE, 2)} STRK today`}
        first
      />
      <Joint />
      <QuoteBox
        label={`Due on ${formatDate(expiry)}`}
        amount={quote?.pt ?? 0n}
        digits={quote ? digitsFor(quote.pt, (quote.spent * state.rate) / ONE) : 2}
        unit="STRK"
        note={quote ? `${formatRate(quote.apy)} a year, fixed` : 'The pool cannot take this right now'}
      />
      {quote && rest > 0n && (
        <p className="hint">
          The pool has room for {formatRounded(quote.spent, 2)} xSTRK now. The other {formatRounded(rest, 2)} xSTRK{' '}
          {mode === 'private' ? 'stays in your shadow account.' : 'goes to your wallet.'}
        </p>
      )}
      <Primary p={p} label="Lock again" disabled={!p.canSign || !quote} onClick={() => void submit()} />
      <p className="fine">
        One transaction takes everything out and locks it at the new rate. If any step fails, none of them happen.
      </p>
    </>
  );
}
