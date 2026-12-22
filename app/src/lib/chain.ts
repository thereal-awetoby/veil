import { RpcProvider, hash, type Call } from 'starknet';
import { MARKETS, RATE_SOURCE, RPC_URL, type MarketConfig } from '../config';
import type { PoolState } from './amm';
import { ONE } from './units';

export const provider = new RpcProvider({ nodeUrl: RPC_URL });

/** The network xSTRK's yield is read from when it is not this one. */
const rateProvider = RATE_SOURCE ? new RpcProvider({ nodeUrl: RATE_SOURCE.rpc }) : provider;

/** A request that hangs counts as failed, so whatever waits on it can try again. */
function inTime<T>(work: Promise<T>): Promise<T> {
  let timer = 0;
  const late = new Promise<never>((_, fail) => {
    timer = window.setTimeout(() => fail(new Error('timeout')), 10_000);
  });
  return Promise.race([work, late]).finally(() => window.clearTimeout(timer));
}

/** Starknet's own error codes are positive: the node answered, and asking again would change nothing. */
const answered = (e: unknown) => !(e instanceof DOMException) && Number((e as { code?: unknown } | null)?.code) > 0;

/** Public nodes drop a request now and then, so each read gets three tries. */
export async function steady<T>(ask: () => Promise<T>): Promise<T> {
  for (let wait = 500; ; wait *= 3) {
    try {
      return await inTime(ask());
    } catch (e) {
      if (answered(e) || wait > 1500) throw e;
      await new Promise((done) => setTimeout(done, wait));
    }
  }
}

const MASK_128 = (1n << 128n) - 1n;

/** u256 as calldata: [low, high]. */
export function u256(value: bigint): string[] {
  return [`0x${(value & MASK_128).toString(16)}`, `0x${(value >> 128n).toString(16)}`];
}

function readU256(result: string[], at = 0): bigint {
  return BigInt(result[at]) + (BigInt(result[at + 1]) << 128n);
}

/** A felt as a 0x-prefixed, 64-digit address, so addresses compare as strings. */
export function toAddress(felt: string | bigint): string {
  return `0x${BigInt(felt).toString(16).padStart(64, '0')}`;
}

function readAddress(result: string[]): string {
  return toAddress(result[0]);
}

export const ZERO_ADDRESS = toAddress(0n);

/** A Starknet address typed or pasted in, or null if it is not one. */
export function parseAddress(text: string): string | null {
  const t = text.trim();
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(t)) return null;
  const v = BigInt(t);
  if (v === 0n || v >= 2n ** 251n) return null;
  return toAddress(v);
}

/** Reads a contract. `from` and `block` are for the rate history; everything else reads this network now. */
export function read(
  contractAddress: string,
  entrypoint: string,
  calldata: string[] = [],
  from = provider,
  block?: number,
): Promise<string[]> {
  return steady(() => from.callContract({ contractAddress, entrypoint, calldata }, block));
}

export type Market = {
  yt: string;
  pt: string;
  sy: string;
  xstrk: string;
  strk: string;
  /** Unix seconds. */
  expiry: number;
  /** PT/SY pool and its router, once deployed. Null until then: Lock falls back to a split. */
  pool: string | null;
  router: string | null;
  /** Offer board, or null without one. */
  board: string | null;
  /** The block its events are read from. */
  since: number;
};

async function loadMarket({ yt, pool, router, board, startBlock }: MarketConfig): Promise<Market> {
  const [sy, pt, expiry] = await Promise.all([read(yt, 'sy'), read(yt, 'pt'), read(yt, 'expiry')]);
  const syAddress = readAddress(sy);
  const [xstrk, strk] = await Promise.all([read(syAddress, 'yield_token'), read(syAddress, 'asset')]);
  return {
    yt,
    pt: readAddress(pt),
    sy: syAddress,
    xstrk: readAddress(xstrk),
    strk: readAddress(strk),
    expiry: Number(BigInt(expiry[0])),
    pool: pool && router ? pool : null,
    router: pool && router ? router : null,
    board: board || null,
    since: startBlock,
  };
}

/** What the node answers for an address with no contract. */
const NO_CONTRACT = 20;

export async function isDeployed(address: string): Promise<boolean> {
  try {
    await steady(() => provider.getClassHashAt(address));
    return true;
  } catch (e) {
    if (Number((e as { code?: unknown } | null)?.code) === NO_CONTRACT) return false;
    throw e;
  }
}

/**
 * The markets in the settings that are on chain, apart from the ones already `known`. One that is
 * still to be opened, or cannot be checked right now, is left out; any other must be readable.
 */
export async function findMarkets(known: Market[] = []): Promise<Market[]> {
  const found = await Promise.all(
    MARKETS.filter((c) => !known.some((m) => m.yt === c.yt)).map((c) =>
      c.open
        ? isDeployed(c.pool).then((there) => (there ? loadMarket(c) : null)).catch(() => null)
        : loadMarket(c),
    ),
  );
  return found.filter((m): m is Market => m !== null);
}

/** The pool's state, as Market.read_state returns it (seven u256 then the expiry), and whether it is paused. */
export async function loadPoolState(pool: string): Promise<PoolState> {
  const [r, paused] = await Promise.all([read(pool, 'read_state'), read(pool, 'is_paused')]);
  return {
    totalPt: readU256(r, 0),
    totalSy: readU256(r, 2),
    totalLp: readU256(r, 4),
    lastLnImpliedRate: readU256(r, 6),
    scalarRoot: readU256(r, 8),
    lnFeeRateRoot: readU256(r, 10),
    reserveFeePercent: readU256(r, 12),
    expiry: Number(BigInt(r[14])),
    paused: BigInt(paused[0]) !== 0n,
  };
}

export type MarketState = {
  /** STRK value of 1 xSTRK. */
  rate: bigint;
  /** max(rate, stored index): the index the YT contract mints and redeems at. */
  index: bigint;
  expired: boolean;
  /** Share of YT yield kept as a fee, 18 decimals. */
  feeRate: bigint;
  /** SY that can still be minted under the cap. */
  capLeft: bigint;
  /** The deposit cap and the SY minted so far. 1 SY is 1 xSTRK. */
  cap: bigint;
  supply: bigint;
};

export async function loadMarketState(m: Market): Promise<MarketState> {
  const [rate, stored, expired, feeRate, cap, supply] = await Promise.all([
    read(m.sy, 'exchange_rate'),
    read(m.yt, 'py_index_stored'),
    read(m.yt, 'is_expired'),
    read(m.yt, 'interest_fee_rate'),
    read(m.sy, 'supply_cap'),
    read(m.sy, 'total_supply'),
  ]);
  const r = readU256(rate);
  const s = readU256(stored);
  const c = readU256(cap);
  const t = readU256(supply);
  return {
    rate: r,
    index: r > s ? r : s,
    expired: BigInt(expired[0]) !== 0n,
    feeRate: readU256(feeRate),
    capLeft: c > t ? c - t : 0n,
    cap: c,
    supply: t,
  };
}

/**
 * The owner of each contract, the wallet that can pause the pool and change the cap and the fee,
 * and the treasuries that receive the fee on yield (YT) and part of each swap fee (pool).
 */
export type Owners = {
  sy: string;
  yt: string;
  pool: string | null;
  ytTreasury: string;
  poolTreasury: string | null;
  /**
   * Wallet proposed as the next owner, which takes over once it accepts. ZERO_ADDRESS when there
   * is none, null when the contract has no two-step ownership.
   */
  pending: { sy: string | null; yt: string | null; pool: string | null };
  /** Can pause the pool and lower the deposit cap, but not undo either. ZERO_ADDRESS when none. */
  guardian: { sy: string | null; pool: string | null };
};

export async function loadOwners(m: Market): Promise<Owners> {
  // Contracts deployed before two-step ownership and the guardian do not have these.
  const optional = (address: string | null, entrypoint: string) =>
    address ? read(address, entrypoint).then(readAddress, () => null) : Promise.resolve(null);
  const [sy, yt, pool, ytTreasury, poolTreasury, pendingSy, pendingYt, pendingPool, guardianSy, guardianPool] = await Promise.all([
    read(m.sy, 'owner'),
    read(m.yt, 'owner'),
    m.pool ? read(m.pool, 'owner') : Promise.resolve(null),
    read(m.yt, 'treasury'),
    m.pool ? read(m.pool, 'treasury') : Promise.resolve(null),
    optional(m.sy, 'pending_owner'),
    optional(m.yt, 'pending_owner'),
    optional(m.pool, 'pending_owner'),
    optional(m.sy, 'guardian'),
    optional(m.pool, 'guardian'),
  ]);
  return {
    sy: readAddress(sy),
    yt: readAddress(yt),
    pool: pool ? readAddress(pool) : null,
    ytTreasury: readAddress(ytTreasury),
    poolTreasury: poolTreasury ? readAddress(poolTreasury) : null,
    pending: { sy: pendingSy, yt: pendingYt, pool: pendingPool },
    guardian: { sy: guardianSy, pool: guardianPool },
  };
}

/** SY the YT contract holds for the treasury: yield on PT left unredeemed after maturity. */
export async function loadTreasuryInterest(m: Market): Promise<bigint> {
  return readU256(await read(m.yt, 'treasury_interest'));
}

/** Anyone can call this after maturity; the SY goes to the treasury. */
export function redeemTreasuryInterestCalls(yt: string): Call[] {
  return [{ contractAddress: yt, entrypoint: 'redeem_treasury_interest', calldata: [] }];
}

/**
 * Owner only, or the guardian to pause. Pausing stops swaps and new liquidity; withdrawing
 * liquidity keeps working.
 */
export function setPausedCalls(pool: string, paused: boolean): Call[] {
  return [{ contractAddress: pool, entrypoint: 'set_paused', calldata: [paused ? '0x1' : '0x0'] }];
}

/** Owner only, or the guardian to lower it. A cap at or below the SY supply stops new deposits. */
export function setSupplyCapCalls(sy: string, cap: bigint): Call[] {
  return [{ contractAddress: sy, entrypoint: 'set_supply_cap', calldata: u256(cap) }];
}

/** Owner only. Share of YT yield kept for the treasury, 18 decimals, at most 20%. */
export function setFeeRateCalls(yt: string, rate: bigint): Call[] {
  return [{ contractAddress: yt, entrypoint: 'set_interest_fee_rate', calldata: u256(rate) }];
}

/**
 * Owner only. Proposes `owner` for each contract; that wallet takes over once it accepts, and
 * until then nothing changes. ZERO_ADDRESS cancels a proposal.
 */
export function transferOwnershipCalls(contracts: string[], owner: string): Call[] {
  return contracts.map((c) => ({ contractAddress: c, entrypoint: 'transfer_ownership', calldata: [owner] }));
}

/** The proposed owner takes over each contract. */
export function acceptOwnershipCalls(contracts: string[]): Call[] {
  return contracts.map((c) => ({ contractAddress: c, entrypoint: 'accept_ownership', calldata: [] }));
}

/** Owner only. Sets the guardian on the SY and the pool. ZERO_ADDRESS removes it. */
export function setGuardianCalls(contracts: string[], guardian: string): Call[] {
  return contracts.map((c) => ({ contractAddress: c, entrypoint: 'set_guardian', calldata: [guardian] }));
}

export type Balances = {
  strk: bigint;
  xstrk: bigint;
  sy: bigint;
  pt: bigint;
  yt: bigint;
  /** YT yield the user would receive now, in SY (= xSTRK), after the fee. */
  claimable: bigint;
  /** Pool LP tokens. */
  lp: bigint;
};

/** The router's refunds can leave a few wei of a token behind. Less than a millionth, in or out, counts as none. */
export const orNone = (amount: bigint) => (amount < ONE / 1_000_000n && amount > -ONE / 1_000_000n ? 0n : amount);

export async function loadBalances(m: Market, user: string): Promise<Balances> {
  const balance = async (token: string) => orNone(readU256(await read(token, 'balance_of', [user])));
  const [strk, xstrk, sy, pt, yt, claimable, lp] = await Promise.all([
    balance(m.strk),
    balance(m.xstrk),
    balance(m.sy),
    balance(m.pt),
    balance(m.yt),
    readClaimable(m, user).then(orNone),
    m.pool ? balance(m.pool) : Promise.resolve(0n),
  ]);
  return { strk, xstrk, sy, pt, yt, claimable, lp };
}

export async function readClaimable(m: Market, user: string): Promise<bigint> {
  return readU256(await read(m.yt, 'claimable_interest', [user]));
}

/** SY minted for `amount` STRK, as the vault quotes it. */
export async function previewStrkDeposit(m: Market, amount: bigint): Promise<bigint> {
  return readU256(await read(m.sy, 'preview_deposit', [m.strk, ...u256(amount)]));
}

/** Same rounding as the YT contract. */
export const pyFromSy = (amountSy: bigint, index: bigint) => (amountSy * index) / ONE;
export const syFromPy = (amountPy: bigint, index: bigint) => (amountPy * ONE) / index;

export function approve(token: string, spender: string, amount: bigint): Call {
  return { contractAddress: token, entrypoint: 'approve', calldata: [spender, ...u256(amount)] };
}

function unwrap(m: Market, user: string, amountSy: bigint): Call {
  return {
    contractAddress: m.sy,
    entrypoint: 'redeem',
    calldata: [user, ...u256(amountSy), m.xstrk, ...u256(amountSy)],
  };
}

/** xSTRK or STRK -> SY -> PT + YT. `shares` is the SY the deposit mints. */
export function splitCalls(m: Market, user: string, tokenIn: string, amountIn: bigint, shares: bigint): Call[] {
  return [
    approve(tokenIn, m.sy, amountIn),
    {
      contractAddress: m.sy,
      entrypoint: 'deposit',
      calldata: [user, tokenIn, ...u256(amountIn), ...u256(shares)],
    },
    approve(m.sy, m.yt, shares),
    { contractAddress: m.yt, entrypoint: 'mint_py', calldata: [user, user, ...u256(shares)] },
  ];
}

/** PT and YT (PT alone after maturity) -> SY -> xSTRK. `amountSy` is what redeem_py pays. */
export function redeemCalls(m: Market, user: string, amountPy: bigint, amountSy: bigint): Call[] {
  return [
    { contractAddress: m.yt, entrypoint: 'redeem_py', calldata: [user, ...u256(amountPy)] },
    unwrap(m, user, amountSy),
  ];
}

/** YT yield -> SY -> xSTRK. */
export function claimCalls(m: Market, user: string, amountSy: bigint): Call[] {
  return [
    { contractAddress: m.yt, entrypoint: 'redeem_due_interest', calldata: [user] },
    unwrap(m, user, amountSy),
  ];
}

/** Loose SY -> xSTRK. */
export function unwrapCalls(m: Market, user: string, amountSy: bigint): Call[] {
  return [unwrap(m, user, amountSy)];
}

function routerCall(m: Market, entrypoint: string, calldata: string[]): Call {
  if (!m.router) throw new Error('The pool is not set up yet.');
  return { contractAddress: m.router, entrypoint, calldata };
}

/** STRK or xSTRK -> exactly `ptOut` PT, through the pool. */
export function buyPtCalls(m: Market, holder: string, tokenIn: string, amountIn: bigint, ptOut: bigint): Call[] {
  return [
    approve(tokenIn, m.router ?? '', amountIn),
    routerCall(m, 'buy_pt', [holder, tokenIn, ...u256(amountIn), ...u256(ptOut)]),
  ];
}

/** PT -> xSTRK, through the pool. */
export function sellPtCalls(m: Market, holder: string, ptIn: bigint, minOut: bigint): Call[] {
  return [approve(m.pt, m.router ?? '', ptIn), routerCall(m, 'sell_pt', [holder, ...u256(ptIn), ...u256(minOut)])];
}

/** STRK or xSTRK -> at least `ytOut` YT. Unused funds come back as xSTRK. */
export function buyYtCalls(m: Market, holder: string, tokenIn: string, amountIn: bigint, ytOut: bigint): Call[] {
  return [
    approve(tokenIn, m.router ?? '', amountIn),
    routerCall(m, 'buy_yt', [holder, tokenIn, ...u256(amountIn), ...u256(ytOut)]),
  ];
}

/** YT -> xSTRK, through the pool. */
export function sellYtCalls(m: Market, holder: string, ytIn: bigint, minOut: bigint): Call[] {
  return [approve(m.yt, m.router ?? '', ytIn), routerCall(m, 'sell_yt', [holder, ...u256(ytIn), ...u256(minOut)])];
}

/** STRK or xSTRK -> pool LP. The YT from the split goes to the holder. */
export function addLiquidityCalls(m: Market, holder: string, tokenIn: string, amountIn: bigint, minLp: bigint): Call[] {
  return [
    approve(tokenIn, m.router ?? '', amountIn),
    routerCall(m, 'add_liquidity', [holder, tokenIn, ...u256(amountIn), ...u256(minLp)]),
  ];
}

/** LP -> xSTRK + PT. */
export function removeLiquidityCalls(m: Market, holder: string, lp: bigint, minXstrk: bigint, minPt: bigint): Call[] {
  return [
    approve(m.pool ?? '', m.router ?? '', lp),
    routerCall(m, 'remove_liquidity', [holder, ...u256(lp), ...u256(minXstrk), ...u256(minPt)]),
  ];
}

/** A call that changes nothing, for a shadow account step that only collects a balance. */
export function balanceCall(token: string, owner: string): Call {
  return { contractAddress: token, entrypoint: 'balance_of', calldata: [owner] };
}

type ReceiptLike = {
  execution_status?: string;
  revert_reason?: string;
  value?: { execution_status?: string; revert_reason?: string };
};

/** The transaction changed nothing: it reverted, or the network dropped it. */
export class Reverted extends Error {}

/** How starknet.js puts it when a transaction it had seen is gone again. */
const DROPPED = /evicted from the mempool|Consensus failed|fails block building|REJECTED/;

/** Waits for a transaction and throws `Reverted` if it failed. Other errors mean it is still unknown. */
export async function waitForTx(hash: string): Promise<void> {
  const receipt = (await provider.waitForTransaction(hash, { retryInterval: 3000 }).catch((e: unknown) => {
    throw DROPPED.test(String(e)) ? new Reverted('The network dropped it before it ran. Try again.') : e;
  })) as unknown as ReceiptLike;
  const status = receipt.value?.execution_status ?? receipt.execution_status;
  if (status === 'REVERTED') {
    throw new Reverted(receipt.value?.revert_reason ?? receipt.revert_reason ?? 'Transaction reverted');
  }
}

export type RatePoint = {
  /** Unix seconds, estimated from the block number. */
  time: number;
  /** STRK value of 1 xSTRK. */
  rate: bigint;
};

export async function blockTime(block: number, from = provider): Promise<number> {
  const header = (await steady(() => from.getBlock(block))) as unknown as { timestamp: number };
  return Number(header.timestamp);
}

async function rateAt(xstrk: string, block: number, from: RpcProvider): Promise<bigint | null> {
  try {
    return readU256(await read(xstrk, 'convert_to_assets', u256(ONE), from, block));
  } catch {
    // Older blocks can be missing on pruned nodes, or predate the vault.
    return null;
  }
}

/** The latest block and its time. */
async function head(from = provider): Promise<{ block: number; time: number }> {
  const block = Number(await steady(() => from.getBlockNumber()));
  return { block, time: await blockTime(block, from) };
}

/** A block close to `target` (Unix seconds): found from the recent block pace, then corrected until it is within the hour. */
async function blockNear(
  latest: { block: number; time: number },
  target: number,
  from = provider,
): Promise<{ block: number; time: number }> {
  const probe = Math.max(0, latest.block - 20_000);
  const pace = Math.max(0.1, (latest.time - (await blockTime(probe, from))) / Math.max(1, latest.block - probe));
  let block = Math.max(0, Math.round(latest.block - (latest.time - target) / pace));
  let time = await blockTime(block, from);
  for (let i = 0; i < 4 && block > 0 && Math.abs(time - target) > 3600; i++) {
    const rangePace = Math.max(0.1, (latest.time - time) / Math.max(1, latest.block - block));
    block = Math.min(latest.block - 1, Math.max(0, Math.round(block - (time - target) / rangePace)));
    time = await blockTime(block, from);
  }
  return { block, time };
}

/** How much the xSTRK rate grew from the first point to the last, and that pace over a year. */
export function rateGrowth(points: RatePoint[]): { total: number; yearly: number } | null {
  if (points.length < 2) return null;
  const first = points[0];
  const last = points[points.length - 1];
  const seconds = last.time - first.time;
  if (seconds <= 0) return null;
  const ratio = Number((last.rate * 1_000_000_000n) / first.rate) / 1e9;
  return { total: ratio - 1, yearly: Math.pow(ratio, (365 * 86400) / seconds) - 1 };
}

/** The xSTRK rate over the last `days`, read at `points` evenly spaced blocks. */
async function rateHistory(xstrk: string, days: number, points: number, from: RpcProvider): Promise<RatePoint[]> {
  const latest = await head(from);
  const headBlock = latest.block;
  const headTime = latest.time;
  const first = await blockNear(latest, headTime - days * 86400, from);
  const start = first.block;
  const startTime = first.time;

  const span = Math.max(1, headBlock - start);
  const blocks = Array.from({ length: points }, (_, i) => Math.round(start + (span * i) / (points - 1)));
  const rates: (bigint | null)[] = [];
  for (let i = 0; i < blocks.length; i += 6) {
    rates.push(...(await Promise.all(blocks.slice(i, i + 6).map((b) => rateAt(xstrk, b, from)))));
  }
  return blocks.flatMap((block, i) => {
    const rate = rates[i];
    if (rate === null || rate === 0n) return [];
    return [{ time: Math.round(startTime + ((headTime - startTime) * (block - start)) / span), rate }];
  });
}

export type History = {
  points: RatePoint[];
  /** The network it was read from when that is not this one, for labels. */
  elsewhere: string | null;
};

/** The xSTRK rate over the last `days`: from RATE_SOURCE when it is set and answers, else this network. */
export async function loadHistory(xstrk: string, days: number): Promise<History> {
  if (RATE_SOURCE) {
    const points = await rateHistory(RATE_SOURCE.xstrk, days, 24, rateProvider).catch(() => []);
    if (points.length >= 2) return { points, elsewhere: RATE_SOURCE.name };
  }
  const points = await rateHistory(xstrk, days, 24, provider);
  if (points.length < 2) throw new Error('No rate history.');
  return { points, elsewhere: null };
}

export type Month = History & {
  /** The yield xSTRK had over the month, as a yearly rate. */
  yearly: number | null;
  /** The same on this network, which is what YT and liquidity here earn. */
  here: number | null;
};

/** The last month of the xSTRK rate. */
export async function loadMonth(xstrk: string): Promise<Month> {
  const [history, own] = await Promise.all([
    loadHistory(xstrk, 30),
    RATE_SOURCE ? rateHistory(xstrk, 30, 2, provider).catch(() => []) : Promise.resolve(null),
  ]);
  const yearly = rateGrowth(history.points)?.yearly ?? null;
  return { ...history, yearly, here: history.elsewhere && own ? (rateGrowth(own)?.yearly ?? null) : yearly };
}

export type PoolTrade = {
  /** True when PT left the pool (someone bought PT), false when PT came in. */
  bought: boolean;
  pt: bigint;
  /** SY paid in for bought PT, or paid out for sold PT. */
  sy: bigint;
  tx: string;
  /** Unix seconds, when the node gave a block number. */
  time: number | null;
  /** The pool's yearly ln implied rate after the trade, 18 decimals. */
  lnRateAfter: bigint | null;
};

export type PoolActivity = {
  /** Swap fees kept by liquidity providers, in SY. The treasury's share is left out. */
  lpFeesSy: bigint;
  trades: number;
  /** Latest trades first. */
  recent: PoolTrade[];
};

const SWAP_EVENT = hash.getSelectorFromName('Swap');
const RATE_EVENT = hash.getSelectorFromName('ImpliedRateUpdated');

/**
 * The pool's trades over the last `days`, from its events.
 * Swap data: receiver, then pt_in, pt_out, sy_in, sy_out, sy_fee, sy_to_reserve as u256.
 * ImpliedRateUpdated data: ln_implied_rate as u256, emitted in the same transaction as its swap.
 */
export async function loadPoolActivity(pool: string, since: number, days: number, keep = 5): Promise<PoolActivity> {
  const latest = await head();
  const from = await blockNear(latest, latest.time - days * 86400);
  // Nothing happened before the pool existed, so skip those blocks.
  const fromBlock = Math.min(latest.block, Math.max(from.block, since));
  const swaps: (PoolTrade & { block: number | null })[] = [];
  const rates = new Map<string, bigint>();
  let lpFeesSy = 0n;
  let token: string | undefined;
  // 20 pages of 500 events is far beyond this pool's volume; stop there rather than loop on.
  for (let page = 0; page < 20; page++) {
    const next = token;
    const chunk = await steady(() =>
      provider.getEvents({
        address: pool,
        from_block: { block_number: fromBlock },
        to_block: 'latest',
        keys: [[SWAP_EVENT, RATE_EVENT]],
        chunk_size: 500,
        continuation_token: next,
      }),
    );
    for (const event of chunk.events) {
      if (BigInt(event.keys[0]) === BigInt(RATE_EVENT)) {
        rates.set(event.transaction_hash, readU256(event.data, 0));
        continue;
      }
      const ptIn = readU256(event.data, 1);
      const bought = ptIn === 0n;
      swaps.push({
        bought,
        pt: bought ? readU256(event.data, 3) : ptIn,
        sy: bought ? readU256(event.data, 5) : readU256(event.data, 7),
        tx: event.transaction_hash,
        block: event.block_number ?? null,
        time: null,
        lnRateAfter: null,
      });
      lpFeesSy += readU256(event.data, 9) - readU256(event.data, 11);
    }
    token = chunk.continuation_token;
    if (!token) break;
  }

  const recent = swaps.slice(-keep).reverse();
  const blocks = [...new Set(recent.flatMap((t) => (t.block === null ? [] : [t.block])))];
  const times = new Map(await Promise.all(blocks.map(async (b) => [b, await blockTime(b)] as const)));
  return {
    lpFeesSy,
    trades: swaps.length,
    recent: recent.map(({ block, ...t }) => ({
      ...t,
      time: block === null ? null : (times.get(block) ?? null),
      lnRateAfter: rates.get(t.tx) ?? null,
    })),
  };
}
