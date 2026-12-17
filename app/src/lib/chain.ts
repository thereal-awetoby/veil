import { RpcProvider, type Call } from 'starknet';
import { RPC_URL, YT_ADDRESS } from '../config';
import { ONE } from './units';

export const provider = new RpcProvider({ nodeUrl: RPC_URL });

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

function read(contractAddress: string, entrypoint: string, calldata: string[] = []): Promise<string[]> {
  return provider.callContract({ contractAddress, entrypoint, calldata });
}

export type Market = {
  yt: string;
  pt: string;
  sy: string;
  xstrk: string;
  strk: string;
  /** Unix seconds. */
  expiry: number;
};

export async function loadMarket(): Promise<Market> {
  const yt = YT_ADDRESS;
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
  };
}

export type Balances = {
  strk: bigint;
  xstrk: bigint;
  sy: bigint;
  pt: bigint;
  yt: bigint;
  /** YT yield the user would receive now, in SY (= xSTRK), after the fee. */
  claimable: bigint;
};

export async function loadBalances(m: Market, user: string): Promise<Balances> {
  const balance = async (token: string) => readU256(await read(token, 'balance_of', [user]));
  const [strk, xstrk, sy, pt, yt, claimable] = await Promise.all([
    balance(m.strk),
    balance(m.xstrk),
    balance(m.sy),
    balance(m.pt),
    balance(m.yt),
    readClaimable(m, user),
  ]);
  return { strk, xstrk, sy, pt, yt, claimable };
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

function approve(token: string, spender: string, amount: bigint): Call {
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

/** A call that changes nothing, for a shadow account step that only collects a balance. */
export function balanceCall(token: string, owner: string): Call {
  return { contractAddress: token, entrypoint: 'balance_of', calldata: [owner] };
}

type ReceiptLike = {
  execution_status?: string;
  revert_reason?: string;
  value?: { execution_status?: string; revert_reason?: string };
};

/** The transaction was included but reverted. */
export class Reverted extends Error {}

/** Waits for a transaction and throws `Reverted` if it reverted. Other errors mean it is still unknown. */
export async function waitForTx(hash: string): Promise<void> {
  const receipt = (await provider.waitForTransaction(hash, { retryInterval: 3000 })) as unknown as ReceiptLike;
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

async function blockTime(block: number): Promise<number> {
  const header = (await provider.getBlock(block)) as unknown as { timestamp: number };
  return Number(header.timestamp);
}

async function rateAt(xstrk: string, block: number): Promise<bigint | null> {
  try {
    const call = { contractAddress: xstrk, entrypoint: 'convert_to_assets', calldata: u256(ONE) };
    return readU256(await provider.callContract(call, block));
  } catch {
    // Older blocks can be missing on pruned nodes, or predate the vault.
    return null;
  }
}

/**
 * The xSTRK rate over the last `days`, read at `points` evenly spaced blocks.
 * The first block is found from the recent block pace, then corrected once.
 */
export async function loadRateHistory(xstrk: string, days: number, points = 24): Promise<RatePoint[]> {
  const head = Number(await provider.getBlockNumber());
  const headTime = await blockTime(head);
  const target = headTime - days * 86400;

  const probe = Math.max(0, head - 20_000);
  const pace = Math.max(0.1, (headTime - (await blockTime(probe))) / Math.max(1, head - probe));
  let start = Math.max(0, Math.round(head - (headTime - target) / pace));
  let startTime = await blockTime(start);
  if (start > 0 && Math.abs(startTime - target) > 3600) {
    const rangePace = Math.max(0.1, (headTime - startTime) / Math.max(1, head - start));
    start = Math.min(head - 1, Math.max(0, Math.round(start - (startTime - target) / rangePace)));
    startTime = await blockTime(start);
  }

  const span = Math.max(1, head - start);
  const blocks = Array.from({ length: points }, (_, i) => Math.round(start + (span * i) / (points - 1)));
  const rates: (bigint | null)[] = [];
  for (let i = 0; i < blocks.length; i += 6) {
    rates.push(...(await Promise.all(blocks.slice(i, i + 6).map((b) => rateAt(xstrk, b)))));
  }
  return blocks.flatMap((block, i) => {
    const rate = rates[i];
    if (rate === null || rate === 0n) return [];
    return [{ time: Math.round(startTime + ((headTime - startTime) * (block - start)) / span), rate }];
  });
}
