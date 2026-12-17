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

function readAddress(result: string[]): string {
  return `0x${BigInt(result[0]).toString(16).padStart(64, '0')}`;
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

type ReceiptLike = {
  execution_status?: string;
  revert_reason?: string;
  value?: { execution_status?: string; revert_reason?: string };
};

/** Waits for a transaction and throws if it reverted. */
export async function waitForTx(hash: string): Promise<void> {
  const receipt = (await provider.waitForTransaction(hash, { retryInterval: 3000 })) as unknown as ReceiptLike;
  const status = receipt.value?.execution_status ?? receipt.execution_status;
  if (status === 'REVERTED') {
    throw new Error(receipt.value?.revert_reason ?? receipt.revert_reason ?? 'Transaction reverted');
  }
}
