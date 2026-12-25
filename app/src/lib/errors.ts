import { NETWORK_NAME } from '../config';

/** Shown when the person turned a request down in their wallet. */
export const CANCELLED = 'Cancelled in the wallet.';

/** Stops an action before the wallet is asked. Its message is written for the person. */
export class Stop extends Error {}

/** The quote got worse than the one on screen while the form was open. */
export const PRICE_MOVED = 'The price moved while this was open. Check the new amount and try again.';

/** Stops waiting for a wallet request that was closed without an answer. */
export function answered<T>(request: Promise<T>): Promise<T> {
  let timer = 0;
  const late = new Promise<never>((_, fail) => {
    timer = window.setTimeout(() => fail(new Stop('Your wallet did not answer. Try again.')), 120_000);
  });
  return Promise.race([request, late]).finally(() => window.clearTimeout(timer));
}

/** Refuses a fresh quote under `least`, which is what was on screen less the slippage limit. */
export function holdTo(fresh: bigint, least: bigint) {
  if (fresh < least) throw new Stop(PRICE_MOVED);
}

const KNOWN: [RegExp, string][] = [
  // What wallets answer, by the names in the Starknet Wallet API.
  [/NOT_REGISTERED/, 'Your wallet is not set up for private balances yet. Set them up in the wallet, then try again.'],
  [/INSUFFICIENT_PRIVATE_BALANCE/, 'Your private balance is too low for this and its fee.'],
  [/PRIVACY_LEAK/, 'Your wallet stopped this because it could link your wallet to the shadow account. Try another amount or a later time.'],
  [/UNLISTED_NETWORK|CHAIN_ID_NOT_SUPPORTED/, `Your wallet does not have ${NETWORK_NAME} set up.`],
  [/API_VERSION_NOT_SUPPORTED|INVALID_REQUEST_PAYLOAD/, 'Your wallet does not support this yet. Update it and try again.'],
  // What contracts answer.
  [/ZERO_BALANCE/, 'There was nothing to move to your private balance.'],
  [/NEGATIVE_DIFF/, 'This step took xSTRK out of the shadow account, so nothing went back to your private balance.'],
  [/INSUFFICIENT_BALANCE/, 'The shadow account does not hold enough for this.'],
  [/Market: paused/, 'The pool is paused for now. Withdrawing liquidity still works.'],
  [/(?:SY|Market|Router|Board): slippage/, 'The price moved past your limit. Try again.'],
  [/SY: cap exceeded/, 'This is over the deposit cap. Try a smaller amount.'],
  [/ERC20: insufficient balance|u256_sub Overflow/, 'Your balance is too low for this.'],
  [/exceeds? (?:the )?balance|insufficient (?:account |fee token )?balance|insufficient funds|resources bounds/i, 'There is not enough STRK for this and its network fee.'],
];

const DECLINED = /USER_REFUSED|user\b.*\b(?:reject|refus|abort|cancel|den[iy]|declin)|^(?:reject|refus|cancel|declin)/i;
const NO_ANSWER = /failed to fetch|load failed|network ?error|network request failed|abort|time(?:d )?out|ERR_|ECONN|\b50[234]\b/i;
/** A busy node answers with a web page or nothing where the app expects JSON. */
const BUSY = /\b429\b|too many requests|rate.?limit|\bJSON\b/i;

function asText(data: unknown): string {
  try {
    return typeof data === 'string' ? data : (JSON.stringify(data) ?? '');
  } catch {
    return '';
  }
}

/** The same error in the wallet's or the node's own words, to send along with a question. */
export function rawText(e: unknown): string {
  const { name, code, message, data } = (e ?? {}) as Record<'name' | 'code' | 'message' | 'data', unknown>;
  const parts = [name, code, message ?? asText(e), data === undefined ? '' : asText(data)];
  return parts.filter((part) => part !== undefined && part !== '').map(String).join('\n').slice(0, 3000);
}

/** The wallet failed without a reason (163 in the Wallet API), or does not know the request (-32601). */
export function walletCannot(e: unknown): boolean {
  const { code, message } = (e ?? {}) as { code?: unknown; message?: unknown };
  return code === 163 || code === -32601 || /UNKNOWN_ERROR|method not found/i.test(String(message ?? ''));
}

/** An error in plain words. */
export function errorText(e: unknown): string {
  const { message, data } = (e ?? {}) as { message?: unknown; data?: unknown };
  const text = String(message ?? (typeof e === 'string' ? e : ''));
  if (e instanceof Stop) return text;
  // Wallets put the reason a call would fail beside the message.
  const all = `${text} ${asText(data)}`;
  if (DECLINED.test(text)) return CANCELLED;
  for (const [pattern, said] of KNOWN) if (pattern.test(all)) return said;
  const reason = all.match(/'((?:SY|PT|YT|ERC20|Market|Router|Board): [^']+)'/);
  if (reason) return `${reason[1]}.`;
  if (BUSY.test(text)) return 'The network node is busy. Try again in a moment.';
  if (NO_ANSWER.test(text)) {
    return navigator.onLine ? 'No answer from the network. Try again in a moment.' : 'You are offline. Try again once you are connected.';
  }
  // A node error starts with the whole request; what went wrong comes after the blank line.
  const plain = (text.startsWith('RPC:') ? text.slice(text.lastIndexOf('\n\n')) : text).trim();
  if (!plain || /UNKNOWN_ERROR/.test(plain)) return 'The wallet or the network could not do this. Try again.';
  return plain.length > 200 ? `${plain.slice(0, 200)}…` : plain;
}
