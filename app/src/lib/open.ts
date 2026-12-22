import { shortString, type Call } from 'starknet';
import { OPENING, type MarketConfig } from '../config';
import { approve, pyFromSy, u256 } from './chain';
import { ONE, toFloat } from './units';

const YEAR = 31_536_000;

/** A market that is still to be opened. */
export type Planned = MarketConfig & { open: NonNullable<MarketConfig['open']> };

export const isPlanned = (m: MarketConfig): m is Planned => m.open !== undefined;

/** Pools are opened with at least this long to go: closer to maturity there is little left to lock. */
export const LEAST_LIFE = 2 * 86400;

/* The share of PT a pool starts with sets its first rate. Between these, both sides can trade. */
const LEAST_PT = 0.25;
const MOST_PT = 0.75;

const hex = (v: bigint | number) => `0x${v.toString(16)}`;

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** Token names end in the maturity, like 31DEC2026. The addresses depend on them. */
function dateTag(expiry: number): string {
  const d = new Date(expiry * 1000);
  return `${String(d.getUTCDate()).padStart(2, '0')}${MONTHS[d.getUTCMonth()]}${d.getUTCFullYear()}`;
}

/** A ByteArray of up to 30 characters, as calldata. */
const text = (s: string) => ['0x0', shortString.encodeShortString(s), hex(s.length)];

function deploy(classHash: string, args: string[]): Call {
  // Salt 0 and not tied to the sender, so the address is the one in the settings.
  return { contractAddress: OPENING.deployer, entrypoint: 'deploy_contract', calldata: [classHash, '0x0', '0x0', hex(args.length), ...args] };
}

/** The pool's first yearly rate, as a natural log, when PT makes up `share` of it. */
function lnRateAt(share: number, anchor: bigint, secondsLeft: number): number {
  const years = secondsLeft / YEAR;
  const perPt = toFloat(anchor) + Math.log(share / (1 - share)) * (years / toFloat(OPENING.scalarRoot));
  return perPt > 1 ? Math.log(perPt) / years : 0;
}

/** How to split the first deposit so the pool starts as close to `lnRate` as it can, and the rate that gives. */
export function startingSplit(lnRate: number, { open }: Planned, now: number): { share: number; apy: number } {
  const left = open.expiry - now;
  const years = left / YEAR;
  const odds = Math.exp((Math.exp(lnRate * years) - toFloat(open.anchor)) * (toFloat(OPENING.scalarRoot) / years));
  const share = Math.min(MOST_PT, Math.max(LEAST_PT, odds / (1 + odds)));
  return { share, apy: Math.exp(lnRateAt(share, open.anchor, left)) - 1 };
}

/** What a pool's first deposit turns into. */
export type FirstDeposit = {
  /** SY that becomes PT and YT. */
  split: bigint;
  /** SY that goes into the pool as it is. */
  rest: bigint;
  pt: bigint;
};

/** Splits `sy` SY so that PT makes up `share` of the pool. */
export function firstDeposit(sy: bigint, index: bigint, share: number): FirstDeposit {
  const split = (sy * BigInt(Math.round(share * 1e6))) / 1_000_000n;
  return { split, rest: sy - split, pt: pyFromSy(split, index) };
}

/**
 * Shares an amount between pools, given each one's scalar root, so that the same trade moves every
 * rate alike: the flatter a pool's curve, the less it needs. The last one takes the odd wei.
 */
export function shareOut(amount: bigint, scalarRoots: bigint[]): bigint[] {
  const needs = scalarRoots.map((root) => (ONE * ONE) / root);
  const all = needs.reduce((sum, v) => sum + v, 0n);
  const parts = needs.map((v) => (amount * v) / all);
  if (parts.length > 0) parts[parts.length - 1] += amount - parts.reduce((sum, v) => sum + v, 0n);
  return parts;
}

/** Deploys the YT (which deploys its PT), the pool, the router and the offer board. */
function deployCalls({ pool, open }: Planned): Call[] {
  const { owner, classes } = OPENING;
  const tag = dateTag(open.expiry);
  return [
    deploy(classes.yt, [
      ...text(`YT xSTRK ${tag}`),
      ...text(`YT-xSTRK-${tag}`),
      ...text(`PT xSTRK ${tag}`),
      ...text(`PT-xSTRK-${tag}`),
      classes.pt,
      OPENING.sy,
      hex(open.expiry),
      owner,
      ...u256(OPENING.yieldFee),
      owner,
    ]),
    deploy(classes.pool, [
      ...text(`Veil LP xSTRK ${tag}`),
      ...text(`VLP-xSTRK-${tag}`),
      open.pt,
      ...u256(OPENING.scalarRoot),
      ...u256(open.anchor),
      ...u256(OPENING.lnFeeRateRoot),
      ...u256(OPENING.reserveFeePercent),
      owner,
      owner,
    ]),
    deploy(classes.router, [pool]),
    deploy(classes.board, [open.pt]),
  ];
}

/** The first deposit: `split` SY becomes PT and YT, and the PT goes into the pool with the rest of the SY. */
function seedCalls({ yt, pool, open }: Planned, user: string, { split, rest, pt }: FirstDeposit): Call[] {
  return [
    approve(OPENING.sy, yt, split),
    { contractAddress: yt, entrypoint: 'mint_py', calldata: [user, user, ...u256(split)] },
    approve(OPENING.sy, pool, rest),
    approve(open.pt, pool, pt),
    { contractAddress: pool, entrypoint: 'add_liquidity', calldata: [user, ...u256(rest), ...u256(pt), ...u256(0n)] },
  ];
}

/**
 * Opens markets and makes the first deposit in each: `amount` STRK or xSTRK becomes `sy` SY,
 * which the `first` deposits share out. `user` keeps the YT and the LP tokens. All in one
 * transaction, so nobody can trade in between.
 */
export function openCalls(
  planned: Planned[],
  user: string,
  tokenIn: string,
  amount: bigint,
  sy: bigint,
  first: FirstDeposit[],
): Call[] {
  return [
    ...planned.flatMap(deployCalls),
    approve(tokenIn, OPENING.sy, amount),
    { contractAddress: OPENING.sy, entrypoint: 'deposit', calldata: [user, tokenIn, ...u256(amount), ...u256(sy)] },
    ...planned.flatMap((m, i) => seedCalls(m, user, first[i])),
  ];
}
