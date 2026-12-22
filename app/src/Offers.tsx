import { useMemo, useState } from 'react';
import {
  AmountBox,
  Fact,
  FeeNote,
  Joint,
  MaxButton,
  NumberField,
  Primary,
  QuoteBox,
  StaticToken,
  heldSide,
  type ActionProps,
  type Tx,
} from './Actions';
import { FEE_RESERVE } from './config';
import { impliedApy, lockedApy, ptForSy, ptToAsk, quoteBuyPt, quoteSellPt, type PoolState } from './lib/amm';
import { apyToPrice, cancelCalls, fillCalls, fillCost, listCalls, loadOffers, priceToApy, type Offer } from './lib/board';
import { toAddress } from './lib/chain';
import { Stop } from './lib/errors';
import { spendInShadow } from './lib/private';
import { ONE, digitsFor, formatDate, formatRate, formatRounded, formatUnits, parseUnits, toInputText } from './lib/units';
import { Sheet, TokenMark } from './ui';

const now = () => Math.floor(Date.now() / 1000);

/** The rate a very small lock gets from the pool: its rate after fees, before size moves it. */
export function poolSmallRate(pool: PoolState | null, rate: bigint, index: bigint, expiry: number): number | null {
  if (!pool) return null;
  try {
    const sy = ONE / 1000n;
    return lockedApy((sy * rate) / ONE, ptForSy(pool, index, now(), sy), expiry, now());
  } catch {
    return null;
  }
}

/** Fixed-price PT listed by holders: the way to a fixed rate when the pool is thin. */
export function Offers(p: ActionProps & { defaultApy: number }) {
  const [taking, setTaking] = useState<Offer | null>(null);
  const [listing, setListing] = useState(false);
  const holder = p.holder ? toAddress(p.holder) : null;
  const at = now();
  const pool = poolSmallRate(p.pool, p.state.rate, p.state.index, p.market.expiry);
  const offers = p.offers ?? [];
  const mine = offers.filter((o) => holder !== null && o.maker === holder);
  const others = offers.filter((o) => holder === null || o.maker !== holder);

  function cancel(offer: Offer) {
    const { holder: from, market } = p;
    const { board } = market;
    if (!from || !board) return;
    void p.run('Cancel offer', async () => inHolder(p, from, cancelCalls(board, offer)));
  }

  const row = (offer: Offer, own: boolean) => {
    const apy = priceToApy(offer.price, p.market.expiry, at);
    const beats = !own && pool !== null && apy > pool;
    return (
      <div key={offer.id} className="token-row offer-row">
        <TokenMark kind="pt" />
        <div className="token-name">
          <span className="offer-rate">
            {formatRate(apy)} <span className="unit">a year</span>
            {beats && <span className="tag">Beats the pool</span>}
          </span>
          <span className="faint">
            {formatUnits(offer.ptLeft, 2)} PT at {formatUnits(offer.price, 4)} STRK, {formatRounded(fillCost(offer, offer.ptLeft), 2)} STRK for all
          </span>
        </div>
        <div className="token-side">
          {own ? (
            <button type="button" className="pill" disabled={!p.canSign} onClick={() => cancel(offer)}>
              Cancel
            </button>
          ) : (
            <button
              type="button"
              className="pill accent"
              disabled={p.state.expired}
              onClick={() => (p.user ? setTaking(offer) : p.connect())}
            >
              Take
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <section className="list offers" aria-label="PT offers">
      <div className="list-head">
        <h2 className="list-title">PT offers</h2>
        <button
          type="button"
          className="pill"
          disabled={!p.canSign || p.state.expired || (p.held?.pt ?? 0n) === 0n}
          onClick={() => setListing(true)}
        >
          List PT
        </button>
      </div>
      {pool !== null && offers.length > 0 && (
        <p className="fine flush">The pool locks {formatRate(pool)} a year for small amounts. Offers above that beat it.</p>
      )}
      {offers.length === 0 && (
        <p className="fine">{p.offers ? 'No offers yet. Anyone holding PT can list it at a fixed price.' : 'Reading the offers…'}</p>
      )}
      {others.map((o) => row(o, false))}
      {mine.length > 0 && (
        <>
          <h3 className="list-subtitle">Your offers</h3>
          {mine.map((o) => row(o, true))}
          <p className="fine">Your PT stays on the board until it sells or you cancel. Cancelling returns what is left.</p>
        </>
      )}
      {taking && (
        <Sheet title="Take offer" onClose={() => setTaking(null)}>
          <TakeOffer {...p} offer={offers.find((o) => o.id === taking.id) ?? taking} done={() => setTaking(null)} />
        </Sheet>
      )}
      {listing && (
        <Sheet title="List PT" onClose={() => setListing(false)}>
          <ListPt {...p} done={() => setListing(false)} />
        </Sheet>
      )}
    </section>
  );
}

/** Calls made by the acting address: the wallet, or the shadow account with what it holds. */
function inHolder(p: ActionProps, holder: string, calls: ReturnType<typeof cancelCalls>): Tx {
  if (p.mode === 'public') return { kind: 'public', calls };
  return { kind: 'private', actions: spendInShadow(holder, p.market.pt, 0n, calls, true) };
}

/** Buying PT from an offer: you say how much STRK to pay, and get the PT it buys at the offer's price. */
export function TakeOffer(p: ActionProps & { offer: Offer; done: () => void; initial?: bigint }) {
  const { offer, market, mode, state } = p;
  const [text, setText] = useState(p.initial ? toInputText(p.initial) : '');
  const amount = parseUnits(text);
  const at = now();
  const full = fillCost(offer, offer.ptLeft);
  const wanted = amount === null ? 0n : (amount * ONE) / offer.price;
  const pt = wanted > offer.ptLeft ? offer.ptLeft : wanted;
  const cost = pt === 0n ? 0n : fillCost(offer, pt);
  const strk = mode === 'public' ? (p.held?.strk ?? null) : (p.privateBalances?.strk ?? null);
  const spendable = strk === null ? null : strk > FEE_RESERVE ? strk - FEE_RESERVE : 0n;
  const max = spendable === null ? full : spendable < full ? spendable : full;
  const apy = priceToApy(offer.price, market.expiry, at);

  // What the pool gives for the same STRK, to compare.
  const poolApy = useMemo(() => {
    if (!p.pool || cost === 0n || state.expired) return null;
    try {
      const sy = (cost * ONE) / state.rate;
      const bought = ptForSy(p.pool, state.index, now(), sy);
      if (bought === 0n || quoteBuyPt(p.pool, state.index, now(), bought) * 1000n < sy * 999n) return null;
      return lockedApy(cost, ptToAsk(bought, market.expiry, now()), market.expiry, now());
    } catch {
      return null;
    }
  }, [p.pool, cost, state.expired, state.rate, state.index, market.expiry]);

  let problem: string | null = null;
  if (amount !== null && amount > 0n && pt === 0n) problem = 'Too little to buy any PT at this price.';
  else if (strk !== null && cost > strk) problem = `More STRK than your ${mode === 'public' ? 'wallet' : 'private balance'} holds.`;
  const ready = p.canSign && !!p.holder && pt > 0n && problem === null;

  async function submit() {
    const holder = p.holder;
    const { board } = market;
    if (!holder || !board || pt === 0n) return;
    const ok = await p.run('Take offer', async () => {
      // Someone may have taken it, or part of it, since the list was read.
      const left = (await loadOffers(board)).find((o) => o.id === offer.id)?.ptLeft ?? 0n;
      if (left === 0n) throw new Stop('This offer is gone. Someone took it, or it was cancelled.');
      if (left < pt) throw new Stop(`This offer has ${formatUnits(left, 2)} PT left now. Enter a smaller amount.`);
      const calls = fillCalls(board, market.strk, offer, pt);
      if (mode === 'public') return { kind: 'public', calls };
      // Paid from the private balance; the shadow account receives the PT.
      return { kind: 'private', actions: spendInShadow(holder, market.strk, fillCost(offer, pt), calls, false) };
    });
    if (ok) p.done();
  }

  return (
    <>
      <AmountBox
        label="You pay"
        text={text}
        setText={setText}
        side={[`Offer ${formatRounded(full, 2)} STRK`, <MaxButton key="max" onClick={() => setText(toInputText(max))} />]}
        token={<StaticToken kind="strk" label="STRK" />}
      />
      <Joint />
      <QuoteBox
        label={`Due on ${formatDate(market.expiry)}`}
        amount={pt}
        digits={pt > 0n ? digitsFor(pt, cost) : 2}
        unit="STRK"
        note={`${formatUnits(pt, 2)} PT for ${formatRounded(cost, 4)} STRK, 1 STRK each at maturity`}
      />
      <dl className="facts">
        <Fact term="Fixed rate">{formatRate(apy)} a year</Fact>
        {cost > 0n && <Fact term="The pool, same amount">{poolApy === null ? '–' : `${formatRate(poolApy)} a year`}</Fact>}
      </dl>
      {poolApy !== null && poolApy > apy && <p className="hint">The pool locks a better rate for this amount right now.</p>}
      {problem && <p className="problem">{problem}</p>}
      <Primary p={p} label="Take offer" typed={text} disabled={!ready} onClick={() => void submit()} />
      {problem === null && amount !== null && amount > full && (
        <p className="hint">The whole offer costs {formatRounded(full, 2)} STRK, so that is all you pay.</p>
      )}
      {problem === null && mode === 'public' && spendable !== null && cost > spendable && <FeeNote />}
      <p className="fine">
        {mode === 'private' ? 'Paid from your private balance. Your shadow account holds the PT. ' : ''}
        The price is fixed, so there is no slippage. Rates are in STRK, not dollars.
      </p>
    </>
  );
}

function ListPt(p: ActionProps & { defaultApy: number; done: () => void }) {
  const { market, mode, state } = p;
  const [text, setText] = useState('');
  const [rateText, setRateText] = useState((p.defaultApy * 100).toFixed(2));
  const amount = parseUnits(text);
  const pt = p.held?.pt;
  const rate = Number(rateText) / 100;
  const validRate = Number.isFinite(rate) && rate > 0 && rate <= 10;
  const price = validRate ? apyToPrice(rate, market.expiry, now()) : 0n;
  const proceeds = amount === null ? 0n : (amount * price) / ONE;
  const poolRate = p.pool ? impliedApy(p.pool) : null;
  const sellNow = useMemo(() => {
    if (!p.pool || p.pool.paused || state.expired || amount === null || amount === 0n) return null;
    try {
      return quoteSellPt(p.pool, state.index, now(), amount);
    } catch {
      return null;
    }
  }, [p.pool, state.expired, state.index, amount]);

  let problem: string | null = null;
  if (pt !== undefined && amount !== null && amount > pt) problem = 'More PT than you hold.';
  else if (!validRate) problem = 'Enter a rate above 0%, up to 1,000%.';
  const ready = p.canSign && !!p.holder && pt !== undefined && amount !== null && amount > 0n && price > 0n && problem === null;

  async function submit() {
    const holder = p.holder;
    const { board } = market;
    if (!holder || !board || amount === null) return;
    const ok = await p.run('List PT', async () => {
      const calls = listCalls(board, market.pt, amount, price);
      return mode === 'public' ? { kind: 'public', calls } : { kind: 'private', actions: spendInShadow(holder, market.pt, 0n, calls, true) };
    });
    if (ok) p.done();
  }

  const setRate = (v: number) => setRateText((v * 100).toFixed(2));

  return (
    <>
      <AmountBox
        label="You list"
        text={text}
        setText={setText}
        side={heldSide(p, 'Held', pt, setText)}
        token={<StaticToken kind="pt" label="PT" />}
      />
      <label className="box rate-box">
        <span className="box-line">
          <span>Rate the buyer locks</span>
          <span className="faint">{price > 0n ? `${formatUnits(price, 4)} STRK per PT` : ''}</span>
        </span>
        <span className="box-entry">
          <NumberField label="Rate the buyer locks" text={rateText} setText={setRateText} />
          <span className="token-static">% a year</span>
        </span>
      </label>
      {poolRate !== null && (
        <div className="chips">
          <button type="button" className="chip" onClick={() => setRate(poolRate)}>
            Pool rate {formatRate(poolRate)}
          </button>
          <button type="button" className="chip" onClick={() => setRate(poolRate + 0.0025)}>
            +0.25%
          </button>
          <button type="button" className="chip" onClick={() => setRate(poolRate + 0.005)}>
            +0.50%
          </button>
        </div>
      )}
      <QuoteBox
        label="You get if it all sells"
        amount={proceeds}
        digits={4}
        unit="STRK"
        note="Paid to you as each part sells. Cancel any time."
        first
      />
      {sellNow !== null && (
        <dl className="facts">
          <Fact term="Selling to the pool now">
            {formatRounded(sellNow, 4)} xSTRK, {formatRounded((sellNow * state.rate) / ONE, 2)} STRK
          </Fact>
        </dl>
      )}
      {problem && <p className="problem">{problem}</p>}
      <Primary p={p} label="List PT" typed={text} disabled={!ready} onClick={() => void submit()} />
      <p className="fine">
        A higher rate for the buyer means a lower price, so it sells sooner. You keep any YT you hold, and with it the
        yield.
      </p>
    </>
  );
}
