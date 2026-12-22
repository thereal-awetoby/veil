import type { Call } from 'starknet';
import { BOARD_ADDRESS } from '../config';
import { read, toAddress } from './chain';

/** A PT offer on the board. Price is STRK per PT, 18 decimals. */
export type Offer = { id: number; maker: string; ptLeft: bigint; price: bigint };

const ONE = 10n ** 18n;
const PAGE = 50;

const u256 = (v: bigint) => [`0x${(v & ((1n << 128n) - 1n)).toString(16)}`, `0x${(v >> 128n).toString(16)}`];
const word = (r: string[], i: number) => BigInt(r[i]) + (BigInt(r[i + 1]) << 128n);

export const boardEnabled = () => BOARD_ADDRESS !== '';

/** Open offers, cheapest first: the best fixed rate is at the top. */
export async function loadOffers(board = BOARD_ADDRESS): Promise<Offer[]> {
  if (!board) return [];
  const count = Number(BigInt((await read(board, 'offer_count'))[0]));
  const offers: Offer[] = [];
  for (let start = 0; start < count; start += PAGE) {
    const r = await read(board, 'offers', [`0x${start.toString(16)}`, `0x${Math.min(count, start + PAGE).toString(16)}`]);
    // [length, then maker, pt_left (2 words), price (2 words) per offer]
    const length = Number(BigInt(r[0]));
    for (let i = 0; i < length; i++) {
      const at = 1 + i * 5;
      offers.push({ id: start + i, maker: toAddress(r[at]), ptLeft: word(r, at + 1), price: word(r, at + 3) });
    }
  }
  return offers.filter((o) => o.ptLeft > 0n).sort((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : a.id - b.id));
}

/** STRK cost of `pt` PT from an offer, rounded up as the contract does. */
export function fillCost(offer: Offer, pt: bigint): bigint {
  return (pt * offer.price + ONE - 1n) / ONE;
}

/** Leaves out crumbs left over from filled offers, unless they are the holder's own to cancel. */
export const worthShowing = (offer: Offer, holder: string | null) =>
  offer.maker === holder || fillCost(offer, offer.ptLeft) >= ONE / 100n;

/** Fixed rate a buyer gets at `price`, holding to `expiry`. */
export function priceToApy(price: bigint, expiry: number, now: number): number {
  const years = Math.max(1, expiry - now) / 31536000;
  return Math.pow(1e18 / Number(price), 1 / years) - 1;
}

/** Price that gives a buyer `apy` a year to `expiry`, rounded down to 6 decimals. */
export function apyToPrice(apy: number, expiry: number, now: number): bigint {
  const years = Math.max(1, expiry - now) / 31536000;
  return BigInt(Math.floor(Math.pow(1 + apy, -years) * 1e6)) * 10n ** 12n;
}

const approve = (token: string, spender: string, amount: bigint): Call => ({
  contractAddress: token,
  entrypoint: 'approve',
  calldata: [spender, ...u256(amount)],
});

export function listCalls(pt: string, amount: bigint, price: bigint): Call[] {
  return [approve(pt, BOARD_ADDRESS, amount), { contractAddress: BOARD_ADDRESS, entrypoint: 'list', calldata: [...u256(amount), ...u256(price)] }];
}

export function fillCalls(strk: string, offer: Offer, pt: bigint): Call[] {
  const cost = fillCost(offer, pt);
  return [
    approve(strk, BOARD_ADDRESS, cost),
    { contractAddress: BOARD_ADDRESS, entrypoint: 'fill', calldata: [`0x${offer.id.toString(16)}`, ...u256(pt), ...u256(cost)] },
  ];
}

export function cancelCalls(offer: Offer, board = BOARD_ADDRESS): Call[] {
  return [{ contractAddress: board, entrypoint: 'cancel', calldata: [`0x${offer.id.toString(16)}`] }];
}
