import { createStore } from '@starknet-io/get-starknet-discovery';
import type { WalletWithStarknetFeatures } from '@starknet-io/get-starknet-wallet-standard/features';
import { WalletAccountV6, walletV6 } from 'starknet';
import { CHAIN_ID, RPC_URL } from '../config';

export type Wallet = WalletWithStarknetFeatures;
export type Account = WalletAccountV6;

export const walletStore = createStore({ eip1193Adapters: [] });

/** Asks wallets that load late to announce themselves again. */
export function rescanWallets() {
  (walletStore as { _refreshInjectedWallets?: () => void })._refreshInjectedWallets?.();
}

export async function connectWallet(wallet: Wallet, silent: boolean): Promise<Account> {
  const account = silent
    ? await WalletAccountV6.connectSilent({ nodeUrl: RPC_URL }, wallet)
    : await WalletAccountV6.connect({ nodeUrl: RPC_URL }, wallet);
  if (!account.address) throw new Error('The wallet did not share an account.');
  return account;
}

export async function isOnChain(wallet: Wallet): Promise<boolean> {
  const chainId = await walletV6.requestChainId(wallet);
  return BigInt(chainId) === BigInt(CHAIN_ID);
}

export async function switchChain(wallet: Wallet): Promise<void> {
  await walletV6.switchStarknetChain(wallet, CHAIN_ID);
}

/** Calls `onChange` when the wallet's account or network changes. Returns the unsubscribe function. */
export function watchWallet(wallet: Wallet, onChange: () => void): () => void {
  return walletV6.subscribeWalletEvent(wallet, () => onChange());
}

export async function disconnectWallet(wallet: Wallet): Promise<void> {
  await wallet.features['standard:disconnect']?.disconnect().catch(() => undefined);
}

const LAST_WALLET = 'last-wallet';

export function rememberWallet(name: string | null) {
  try {
    if (name) localStorage.setItem(LAST_WALLET, name);
    else localStorage.removeItem(LAST_WALLET);
  } catch {
    // Storage can be blocked; reconnecting by hand still works.
  }
}

export function lastWallet(): string | null {
  try {
    return localStorage.getItem(LAST_WALLET);
  } catch {
    return null;
  }
}
