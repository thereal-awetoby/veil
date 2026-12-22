import { walletV6, type Call, type STRK20_ACTION, type STRK20_COLLECT_POLICY } from 'starknet';
import { ANONYMIZER_ADDRESS, DAPP_NAME, PRIVATE_WALLET_API } from '../config';
import { balanceCall, read, splitCalls, toAddress, type Market } from './chain';
import type { Account, Wallet } from './wallet';

/**
 * Private mode runs the app's calls from a STRK20 shadow account: a separate address the
 * wallet controls through the privacy pool. Nothing on-chain links it to the user's wallet,
 * but its balances, calls, amounts and timing are public.
 */

/** One shadow account per user for this app. */
const NONCE = '0x0';

export type Shadow = {
  /** Fixed before deployment: the account is deployed on its first use. */
  address: string;
};

/** The Wallet API versions the wallet says it speaks. Empty when it does not say. */
export async function walletApi(wallet: Wallet): Promise<string[]> {
  try {
    const versions: string[] = await walletV6.supportedWalletApi(wallet);
    return versions;
  } catch {
    return [];
  }
}

/** True for the version that brought shadow accounts, or a later one. */
export function offersPrivate(versions: string[]): boolean {
  const parts = (v: string) => v.split('.').map(Number);
  const least = parts(PRIVATE_WALLET_API);
  return versions.some((v) => {
    const has = parts(v);
    for (let i = 0; i < least.length; i++) if ((has[i] ?? 0) !== least[i]) return (has[i] ?? 0) > least[i];
    return true;
  });
}

/** Asks the wallet for this app's shadow account. The wallet works it out without a transaction. */
export async function resolveShadow(account: Account): Promise<Shadow> {
  const partial = await account.strk20ShadowAccountCommitment(DAPP_NAME);
  // get_shadow_accounts(partial_commitment, start_nonce, end_nonce, until_undeployed)
  // returns [count, (nonce, address, is_deployed) per nonce].
  const result = await read(ANONYMIZER_ADDRESS, 'get_shadow_accounts', [partial, NONCE, '0x1', '0x0']);
  if (result.length < 4 || BigInt(result[0]) !== 1n) throw new Error('The wallet did not return a shadow account.');
  return { address: toAddress(result[2]) };
}

/** Private balances in the privacy pool. The wallet asks the user before sharing them. */
export async function readPrivateBalances(account: Account, tokens: string[]): Promise<Map<string, bigint>> {
  const entries = await account.strk20Balances(tokens);
  return new Map(entries.map((e) => [toAddress(e.token), BigInt(e.balance)]));
}

const hex = (value: bigint) => `0x${value.toString(16)}`;
const NOTHING_TO_COLLECT: STRK20_COLLECT_POLICY = { type: 'exact', amount: '0x0' };

function inShadow(calls: Call[], collect: STRK20_COLLECT_POLICY): STRK20_ACTION {
  return { type: 'shadow_account_invoke', dapp_name: DAPP_NAME, nonce: NONCE, calls, collect_policy: collect };
}

/**
 * Runs `calls` in the shadow account, first funding it with `amount` of `token` from the private
 * balance unless the funds are already there. Outputs stay in the shadow account.
 */
export function spendInShadow(
  shadow: string,
  token: string,
  amount: bigint,
  calls: Call[],
  fromShadow: boolean,
): STRK20_ACTION[] {
  const invoke = inShadow(calls, NOTHING_TO_COLLECT);
  if (fromShadow) return [invoke];
  return [{ type: 'withdraw', token, amount: hex(amount), recipient: shadow }, invoke];
}

/** Private balance -> shadow account -> SY -> PT + YT, all held by the shadow account. */
export function lockFromPrivate(
  m: Market,
  shadow: string,
  tokenIn: string,
  amountIn: bigint,
  shares: bigint,
): STRK20_ACTION[] {
  return [
    { type: 'withdraw', token: tokenIn, amount: hex(amountIn), recipient: shadow },
    inShadow(splitCalls(m, shadow, tokenIn, amountIn, shares), NOTHING_TO_COLLECT),
  ];
}

/** xSTRK already in the shadow account -> PT + YT. */
export function lockFromShadow(m: Market, shadow: string, amount: bigint): STRK20_ACTION[] {
  return [inShadow(splitCalls(m, shadow, m.xstrk, amount, amount), NOTHING_TO_COLLECT)];
}

/**
 * Runs `calls` in the shadow account. The xSTRK they produce goes back to the private balance,
 * or stays in the shadow account when `keep` is set.
 */
export function runInShadow(m: Market, user: string, calls: Call[], keep: boolean): STRK20_ACTION[] {
  if (keep) return [inShadow(calls, NOTHING_TO_COLLECT)];
  return [
    { type: 'transfer', token: m.xstrk, amount: 'OPEN', recipient: user },
    inShadow(calls, { type: 'diff' }),
  ];
}

/** Wallet -> private balance. The deposit itself is public: anyone can see its amount and time. */
export function shield(token: string, amount: bigint): STRK20_ACTION[] {
  return [{ type: 'deposit', token, amount: hex(amount) }];
}

/** Private balance -> wallet. This is public too: anyone can see the amount arrive. */
export function unshield(token: string, amount: bigint, user: string): STRK20_ACTION[] {
  return [{ type: 'withdraw', token, amount: hex(amount), recipient: user }];
}

/** Moves all of `token` in the shadow account to the private balance. */
export function moveToPrivate(token: string, user: string, shadow: string): STRK20_ACTION[] {
  return [
    { type: 'transfer', token, amount: 'OPEN', recipient: user },
    inShadow([balanceCall(token, shadow)], { type: 'all' }),
  ];
}
