import { hash } from 'starknet';
import { lockedApy } from './amm';
import { blockTime, orNone, provider, read, steady, toAddress, type Market } from './chain';
import { ONE, formatDate, formatRate, formatRounded, formatUnits } from './units';

/*
 * What an address did in Veil, read from the chain. Its PT, YT and LP transfers, claims and offers
 * say which transactions to look at; the receipt of each says what happened.
 */

export type Entry = {
  tx: string;
  /** Unix seconds. */
  time: number;
  title: string;
  detail: string;
  mark: 'pt' | 'yt' | 'lp' | 'xstrk';
  /** STRK that came in, or went out when negative. xSTRK counts at its rate at the time. */
  money: bigint;
  /** PT, YT or LP that came or went without a payment, so `money` does not tell the whole story. */
  outside: boolean;
  /** What changed hands in each market, to work out what a position cost. */
  moves: Move[];
};

/** What one transaction changed for the holder in one market. */
export type Move = {
  /** The market's YT address. */
  market: string;
  /** Tokens that came, or went when negative. PT on the offer board is still the holder's, so listing it changes nothing. */
  pt: bigint;
  yt: bigint;
  lp: bigint;
  /** STRK paid into this market, less what came back as change. */
  paid: bigint;
  /** Yield claimed from its YT, in STRK. */
  claimed: bigint;
};

export type Step = { tx: string; block: number };

type Event = { from_address: string; keys: string[]; data: string[] };

const selector = (name: string) => hash.getSelectorFromName(name);
const TRANSFER = selector('Transfer');
const CLAIMED = selector('InterestRedeemed');
const LISTED = selector('Listed');
const FILLED = selector('Filled');
const CANCELLED = selector('Cancelled');

const same = (a: string, b: string) => BigInt(a) === BigInt(b);
const wide = (r: string[], at: number) => BigInt(r[at]) + (BigInt(r[at + 1]) << 128n);
const isSet = (address: string | null): address is string => address !== null;
/** Without leading zeros, as the RPC specification writes a felt. */
const felt = (value: string) => `0x${BigInt(value).toString(16)}`;

/** Far beyond what one address does here. Stop there rather than loop on. */
const MOST_PAGES = 10;

type Found = Event & { transaction_hash: string; block_number?: number; transaction_index?: number };

async function eventsOf(address: string[], keys: string[][], from: number): Promise<Found[]> {
  const all: Found[] = [];
  let token: string | undefined;
  for (let page = 0; page < MOST_PAGES; page++) {
    const next = token;
    const chunk = await steady(() =>
      provider.getEvents({
        address: address.map(felt),
        from_block: { block_number: from },
        to_block: 'latest',
        keys: keys.map((any) => any.map(felt)),
        chunk_size: 500,
        continuation_token: next,
      }),
    );
    all.push(...(chunk.events as Found[]));
    token = chunk.continuation_token;
    if (!token) break;
  }
  return all;
}

/** The holder's transactions in these markets, newest first. */
export async function loadTrail(markets: Market[], holder: string): Promise<Step[]> {
  if (markets.length === 0) return [];
  const from = Math.min(...markets.map((m) => m.since));
  const tokens = markets.flatMap((m) => [m.pt, m.yt, m.pool].filter(isSet));
  const boards = markets.map((m) => m.board).filter(isSet);
  const [out, into] = await Promise.all([
    // Transfer: from, to. InterestRedeemed: user.
    eventsOf(tokens, [[TRANSFER, CLAIMED], [holder]], from),
    // Listed: id, maker.
    eventsOf([...tokens, ...boards], [[TRANSFER, LISTED], [], [holder]], from),
  ]);
  // Someone taking an offer pays its maker, whose own tokens do not move.
  const taken = await Promise.all(
    boards.map((board) => {
      const ids = into.filter((e) => same(e.keys[0], LISTED) && same(e.from_address, board)).map((e) => e.keys[1]);
      return ids.length > 0 ? eventsOf([board], [[FILLED], ids], from) : [];
    }),
  );
  const steps = new Map<string, Step & { index: number }>();
  for (const e of [...out, ...into, ...taken.flat()]) {
    if (e.block_number === undefined) continue;
    steps.set(e.transaction_hash, { tx: e.transaction_hash, block: e.block_number, index: e.transaction_index ?? 0 });
  }
  return [...steps.values()].sort((a, b) => b.block - a.block || b.index - a.index).map(({ tx, block }) => ({ tx, block }));
}

/** The token, the two sides and the amount of a Transfer. Older tokens, STRK among them, do not index the sides. */
function transferOf(e: Event): { token: string; from: string; to: string; amount: bigint } | null {
  if (!same(e.keys[0], TRANSFER)) return null;
  const [sides, value] = e.keys.length >= 3 ? [e.keys.slice(1), e.data] : [e.data, e.data.slice(2)];
  if (sides.length < 2 || value.length < 2) return null;
  return { token: toAddress(e.from_address), from: toAddress(sides[0]), to: toAddress(sides[1]), amount: wide(value, 0) };
}

type Change = { market: Market; pt: bigint; yt: bigint; lp: bigint };

/** What the events of one transaction changed for `me`, market by market. `rate` is what 1 xSTRK was worth, in STRK. */
function movesIn(events: Event[], markets: Market[], me: string, rate: bigint): Move[] {
  const { strk, xstrk } = markets[0];
  const is = (address: string | null, other: string) => address !== null && toAddress(address) === other;
  const isSy = (address: string) => markets.some((m) => is(m.sy, address));
  const moves = markets.map((m) => ({ market: m.yt, pt: 0n, yt: 0n, lp: 0n, paid: 0n, claimed: 0n }));
  // The market paid last. The xSTRK that comes back after that is its change.
  let paying: Move | null = null;
  // STRK that went straight between two people, to match with the offers it paid for.
  const payments: { from: string; to: string; amount: bigint }[] = [];
  for (const e of events) {
    const at = toAddress(e.from_address);
    const i = markets.findIndex((m) => is(m.pt, at) || is(m.yt, at) || is(m.pool, at) || is(m.board, at));
    const move = moves[i];
    const t = transferOf(e);
    if (t && (t.from === me) !== (t.to === me)) {
      const signed = t.to === me ? t.amount : -t.amount;
      const other = t.to === me ? t.from : t.to;
      if (move) {
        if (t.from === me) paying = null;
        if (is(markets[i].pt, at)) move.pt += is(markets[i].board, other) ? 0n : signed;
        else if (is(markets[i].yt, at)) move.yt += signed;
        else move.lp += signed;
      } else if (is(strk, at) || is(xstrk, at)) {
        const value = is(strk, at) ? t.amount : (t.amount * rate) / ONE;
        const paid = markets.findIndex((m) => is(m.router, other));
        if (paid >= 0 && t.from === me) {
          paying = moves[paid];
          paying.paid += value;
        } else if (paying && t.to === me && isSy(other)) paying.paid -= value;
        else if (is(strk, at)) payments.push(t);
      }
    } else if (move && same(e.keys[0], CLAIMED) && toAddress(e.keys[1]) === me) {
      move.claimed += (wide(e.data, 0) * rate) / ONE;
    } else if (move && same(e.keys[0], FILLED)) {
      // The taker pays the maker, then the board hands over the PT.
      const [taker, pt, cost] = [toAddress(e.data[0]), wide(e.data, 1), wide(e.data, 3)];
      if (taker === me) {
        move.pt += pt;
        move.paid += cost;
      } else if (payments.some((p) => p.from === taker && p.to === me && p.amount === cost)) move.pt -= pt;
    }
  }
  return moves
    .map((m) => ({ ...m, pt: orNone(m.pt), yt: orNone(m.yt), lp: orNone(m.lp) }))
    .filter((m) => m.pt !== 0n || m.yt !== 0n || m.lp !== 0n || m.claimed !== 0n);
}

/** The maturities of several pools, soonest first: "Mar 2027, Dec 2027 and Jun 2028". */
function poolDates(changes: Change[]): string {
  const dates = changes
    .map((c) => c.market.expiry)
    .sort((a, b) => a - b)
    .map((t) => formatDate(t).replace(/^\d+ /, ''));
  return `${dates.slice(0, -1).join(', ')} and ${dates[dates.length - 1]}`;
}

const abs = (v: bigint) => (v < 0n ? -v : v);
const f = (v: bigint) => formatUnits(abs(v), 2);

/** Tells one transaction from its events. `rate` is what 1 xSTRK was worth, in STRK. Null when it has nothing of the holder's. */
export function tell(events: Event[], markets: Market[], holder: string, time: number, rate: bigint): Omit<Entry, 'tx'> | null {
  const me = toAddress(holder);
  const net = new Map<string, bigint>();
  const veil = new Set(
    markets.flatMap((m) => [m.sy, m.yt, m.pool, m.router, m.board].filter(isSet).map(toAddress)),
  );
  const offer = events.find((e) => same(e.keys[0], FILLED) && veil.has(toAddress(e.from_address)));
  // The taker pays the maker directly: this much, and neither of them is one of Veil's contracts.
  const price = offer ? wide(offer.data, 3) : null;
  const { strk, xstrk } = markets[0];
  let money = 0n;
  let xstrkIn = 0n;
  for (const e of events) {
    const t = transferOf(e);
    if (!t || (t.from !== me && t.to !== me) || t.from === t.to) continue;
    const signed = t.to === me ? t.amount : -t.amount;
    net.set(t.token, (net.get(t.token) ?? 0n) + signed);
    // Money is what goes to or comes from Veil, or pays for an offer. Not the network fee, and not
    // what the privacy pool sends a shadow account to spend.
    if (!veil.has(t.to === me ? t.from : t.to) && t.amount !== price) continue;
    if (t.token === toAddress(strk)) money += signed;
    if (t.token === toAddress(xstrk)) {
      money += (signed * rate) / ONE;
      xstrkIn += signed;
    }
  }
  const of = (address: string | null) => (address ? orNone(net.get(toAddress(address)) ?? 0n) : 0n);
  const changes: Change[] = markets
    .map((market) => ({ market, pt: of(market.pt), yt: of(market.yt), lp: of(market.pool) }))
    .filter((c) => c.pt !== 0n || c.yt !== 0n || c.lp !== 0n);
  const paid = money < 0n;
  const got = money > 0n;
  const moves = movesIn(events, markets, me, rate);
  const say = (mark: Entry['mark'], title: string, detail: string, outside = false) => ({ time, money, mark, title, detail, outside, moves });
  const mine = (name: string) => events.some((e) => same(e.keys[0], name) && veil.has(toAddress(e.from_address)));
  const forStrk = `for ${formatRounded(abs(money), 2)} STRK`;

  if (changes.length === 0) {
    if (offer) {
      const pt = wide(offer.data, 1);
      return got ? say('pt', `Sold ${f(pt)} PT`, 'Someone took your offer') : null;
    }
    return events.some((e) => same(e.keys[0], CLAIMED) && same(e.keys[1], me))
      ? say('yt', 'Claimed yield', `${formatRounded(xstrkIn, 4)} xSTRK`)
      : null;
  }

  // Out of one market and into another, in one go.
  const target = changes.find((c) => c.lp > 0n || c.pt > 0n);
  const pools = changes.filter((c) => c.lp > 0n);
  if (changes.length > 1 && target && changes.some((c) => c !== target && (c.lp < 0n || c.pt < 0n || c.yt < 0n))) {
    if (pools.length > 1) return say('lp', `Spread liquidity over ${pools.length} pools`, poolDates(pools));
    return target.lp > 0n
      ? say('lp', 'Moved to the new pool', `${f(target.lp)} LP and ${f(target.yt)} YT`)
      : say('pt', `Locked again, ${f(target.pt)} STRK`, `Due ${formatDate(target.market.expiry)}`);
  }
  if (pools.length > 1 && paid) return say('lp', `Added liquidity to ${pools.length} pools`, poolDates(pools));

  const { market, pt, yt, lp } = changes[0];
  const due = formatDate(market.expiry);
  if (mine(LISTED) && pt < 0n) {
    const listed = events.find((e) => same(e.keys[0], LISTED));
    return say('pt', `Offered ${f(pt)} PT`, listed ? `At ${formatRounded(wide(listed.data, 2), 4)} STRK each` : 'On the offer board');
  }
  if (mine(CANCELLED) && pt > 0n) return say('pt', `Took back ${f(pt)} PT`, 'Offer cancelled');
  if (lp > 0n) {
    const parts = yt > 0n ? `${f(lp)} LP and ${f(yt)} YT` : `${f(lp)} LP`;
    return paid ? say('lp', 'Added liquidity', parts) : say('lp', `Received ${parts}`, 'Not paid for in this transaction', true);
  }
  if (lp < 0n) {
    if (!got) return say('lp', `Sent ${f(lp)} LP`, 'To another address', true);
    return pt > 0n
      ? say('lp', 'Withdrew liquidity', `${formatRounded(xstrkIn, 2)} xSTRK and ${f(pt)} PT`)
      : say('lp', 'Took it all out', `${f(lp)} LP${pt < 0n ? ` and ${f(pt)} PT` : ''}, as ${formatRounded(xstrkIn, 2)} xSTRK`);
  }
  if (pt > 0n && yt > 0n) {
    return paid ? say('pt', `Split into ${f(pt)} PT and YT`, forStrk) : say('pt', `Received ${f(pt)} PT and ${f(yt)} YT`, 'Not paid for in this transaction', true);
  }
  if (pt < 0n && yt < 0n) {
    if (!got) return say('pt', `Sent ${f(pt)} PT and ${f(yt)} YT`, 'To another address', true);
    // Exit all redeems the pairs and sells what is left of either one.
    return abs(pt - yt) < ONE / 10_000n
      ? say('pt', `Redeemed ${f(pt)} PT and YT`, `As ${formatRounded(xstrkIn, 2)} xSTRK`)
      : say('pt', 'Exited', `${f(pt)} PT and ${f(yt)} YT, as ${formatRounded(xstrkIn, 2)} xSTRK`);
  }
  if (pt > 0n) {
    if (!paid) return say('pt', `Received ${f(pt)} PT`, 'Not paid for in this transaction', true);
    return say('pt', `Locked ${f(pt)} STRK`, `${formatRate(lockedApy(-money, pt, market.expiry, time))} a year, due ${due}`);
  }
  if (pt < 0n) {
    if (!got) return say('pt', `Sent ${f(pt)} PT`, 'To another address', true);
    return time >= market.expiry
      ? say('pt', `Redeemed ${f(pt)} PT`, 'At maturity')
      : say('pt', `Sold ${f(pt)} PT`, `Before maturity on ${due}`);
  }
  if (yt > 0n) return paid ? say('yt', `Bought ${f(yt)} YT`, forStrk) : say('yt', `Received ${f(yt)} YT`, 'Not paid for in this transaction', true);
  return got ? say('yt', `Sold ${f(yt)} YT`, forStrk) : say('yt', `Sent ${f(yt)} YT`, 'To another address', true);
}

type Receipt = { events?: Event[]; value?: { events?: Event[] } };

const times = new Map<number, Promise<number>>();

/** Several transactions often share a block, and a block never changes. */
function timeOf(block: number): Promise<number> {
  const known = times.get(block);
  if (known) return known;
  const asked = blockTime(block);
  times.set(block, asked);
  asked.catch(() => times.delete(block));
  return asked;
}

export async function loadEntry({ tx, block }: Step, markets: Market[], holder: string, rateNow: bigint): Promise<Entry | null> {
  const [receipt, time] = await Promise.all([
    steady(() => provider.getTransactionReceipt(tx)) as unknown as Promise<Receipt>,
    timeOf(block),
  ]);
  const events = receipt.value?.events ?? receipt.events ?? [];
  const { sy, xstrk } = markets[0];
  const inXstrk = events.some((e) => same(e.from_address, xstrk) && same(e.keys[0], TRANSFER));
  // Nodes that drop old blocks cannot say what the rate was. Today's is close.
  const rate = inXstrk ? await read(sy, 'exchange_rate', [], provider, block).then((r) => wide(r, 0), () => rateNow) : rateNow;
  const told = tell(events, markets, holder, time, rate);
  return told && { tx, ...told };
}
