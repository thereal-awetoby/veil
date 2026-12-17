import { useState, type ChangeEvent } from 'react';
import { AmountBox, Joint, MaxButton, Primary, QuoteBox, StaticToken, type ActionProps, type Tx } from './Actions';
import { apyToPrice, cancelCalls, fillCalls, fillCost, listCalls, priceToApy, type Offer } from './lib/board';
import { toAddress } from './lib/chain';
import { spendInShadow } from './lib/private';
import { formatDate, formatRate, formatRounded, formatUnits, parseUnits, toInputText } from './lib/units';
import { Sheet, TokenMark } from './ui';

const now = () => Math.floor(Date.now() / 1000);

/** Fixed-price PT listed by holders: the way to a fixed rate when the pool is thin. */
export function Offers(p: ActionProps & { offers: Offer[]; defaultApy: number }) {
  const [taking, setTaking] = useState<Offer | null>(null);
  const [listing, setListing] = useState(false);
  const holder = p.holder ? toAddress(p.holder) : null;
  const at = now();

  function cancel(offer: Offer) {
    const shadow = p.holder;
    if (!shadow) return;
    void p.run('Cancel offer', async () => inHolder(p, shadow, cancelCalls(offer)));
  }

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
      {p.offers.length === 0 ? (
        <p className="fine">No offers yet. Anyone holding PT can list it at a fixed price.</p>
      ) : (
        p.offers.map((offer) => {
          const mine = holder !== null && offer.maker === holder;
          return (
            <div key={offer.id} className="token-row">
              <TokenMark kind="pt" />
              <div className="token-name">
                <span>
                  {formatUnits(offer.ptLeft, 2)} PT at {formatUnits(offer.price, 4)} STRK
                </span>
                <span className="faint">
                  {formatRate(priceToApy(offer.price, p.market.expiry, at))} a year{mine ? ', your offer' : ''}
                </span>
              </div>
              <div className="token-side">
                {mine ? (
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
        })
      )}
      {taking && (
        <Sheet title="Take offer" onClose={() => setTaking(null)}>
          <TakeOffer {...p} offer={taking} done={() => setTaking(null)} />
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

function TakeOffer(p: ActionProps & { offer: Offer; done: () => void }) {
  const { offer, market, mode } = p;
  const [text, setText] = useState('');
  const amount = parseUnits(text);
  const cost = amount === null ? 0n : fillCost(offer, amount);
  const strk = mode === 'public' ? (p.held?.strk ?? 0n) : (p.privateBalances?.strk ?? null);

  let problem: string | null = null;
  if (amount !== null && amount > offer.ptLeft) problem = 'More PT than the offer has left.';
  else if (strk !== null && cost > strk) problem = `More STRK than your ${mode === 'public' ? 'wallet' : 'private balance'} holds.`;
  const ready = p.canSign && !!p.holder && amount !== null && amount > 0n && problem === null;

  async function submit() {
    const holder = p.holder;
    if (!holder || amount === null) return;
    const ok = await p.run('Take offer', async () => {
      const calls = fillCalls(market.strk, offer, amount);
      if (mode === 'public') return { kind: 'public', calls };
      // Paid from the private balance; the shadow account receives the PT.
      return { kind: 'private', actions: spendInShadow(holder, market.strk, fillCost(offer, amount), calls, false) };
    });
    if (ok) p.done();
  }

  return (
    <>
      <AmountBox
        label="You buy"
        text={text}
        setText={setText}
        side={[`Offer ${formatUnits(offer.ptLeft, 2)}`, <MaxButton key="max" onClick={() => setText(toInputText(offer.ptLeft))} />]}
        token={<StaticToken kind="pt" label="PT" />}
      />
      <Joint />
      <QuoteBox
        label={`Due on ${formatDate(market.expiry)}`}
        amount={amount ?? 0n}
        digits={2}
        unit="STRK"
        note={`You pay ${formatRounded(cost, 4)} STRK. That is ${formatRate(priceToApy(offer.price, market.expiry, now()))} a year, in STRK.`}
      />
      {problem && <p className="problem">{problem}</p>}
      <Primary p={p} label="Take offer" disabled={!ready} onClick={() => void submit()} />
      {mode === 'private' && <p className="fine">Paid from your private balance. Your shadow account holds the PT.</p>}
    </>
  );
}

function ListPt(p: ActionProps & { defaultApy: number; done: () => void }) {
  const { market, mode } = p;
  const [text, setText] = useState('');
  const [rateText, setRateText] = useState((p.defaultApy * 100).toFixed(2));
  const amount = parseUnits(text);
  const pt = p.held?.pt ?? 0n;
  const rate = Number(rateText) / 100;
  const validRate = Number.isFinite(rate) && rate > 0 && rate < 10;
  const price = validRate ? apyToPrice(rate, market.expiry, now()) : 0n;
  const proceeds = amount === null ? 0n : (amount * price) / 10n ** 18n;

  let problem: string | null = null;
  if (amount !== null && amount > pt) problem = 'More PT than you hold.';
  else if (!validRate) problem = 'Enter a rate above 0%.';
  const ready = p.canSign && !!p.holder && amount !== null && amount > 0n && price > 0n && problem === null;

  async function submit() {
    const holder = p.holder;
    if (!holder || amount === null) return;
    const ok = await p.run('List PT', async () => {
      const calls = listCalls(market.pt, amount, price);
      return mode === 'public' ? { kind: 'public', calls } : { kind: 'private', actions: spendInShadow(holder, market.pt, 0n, calls, true) };
    });
    if (ok) p.done();
  }

  return (
    <>
      <AmountBox
        label="You list"
        text={text}
        setText={setText}
        side={[`Held ${formatUnits(pt, 2)}`, <MaxButton key="max" onClick={() => setText(toInputText(pt))} />]}
        token={<StaticToken kind="pt" label="PT" />}
      />
      <label className="box rate-box">
        <span className="box-line">
          <span>Rate the buyer locks</span>
          <span className="faint">{price > 0n ? `${formatUnits(price, 4)} STRK per PT` : ''}</span>
        </span>
        <span className="box-entry">
          <input
            className="amount"
            inputMode="decimal"
            autoComplete="off"
            value={rateText}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setRateText(e.target.value)}
          />
          <span className="token-static">% a year</span>
        </span>
      </label>
      <QuoteBox
        label="You get if it all sells"
        amount={proceeds}
        digits={4}
        unit="STRK"
        note="Paid to you as each part sells. Cancel any time."
        first
      />
      {problem && <p className="problem">{problem}</p>}
      <Primary p={p} label="List PT" disabled={!ready} onClick={() => void submit()} />
      <p className="fine">A higher rate sells sooner. You keep any YT you hold, and with it the yield.</p>
    </>
  );
}
