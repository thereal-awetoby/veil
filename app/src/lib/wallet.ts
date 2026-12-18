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

/** The wallet's network, as a chain id. Wallets send it as hex; a few send the name, like SN_SEPOLIA. */
export async function walletChain(wallet: Wallet): Promise<bigint> {
  const id = String(await walletV6.requestChainId(wallet)).trim();
  if (/^(0x[0-9a-f]+|\d+)$/i.test(id)) return BigInt(id);
  return BigInt('0x' + [...id].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join(''));
}

export function isOurChain(id: bigint): boolean {
  return id === BigInt(CHAIN_ID);
}

/** A name people know for a chain id: the two Starknet networks, else the id as text. */
export function chainName(id: bigint): string {
  let hex = id.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  const text = (hex.match(/../g) ?? []).map((b) => String.fromCharCode(parseInt(b, 16))).join('');
  if (text === 'SN_MAIN') return 'Starknet Mainnet';
  if (text === 'SN_SEPOLIA') return 'Starknet Sepolia';
  return /^[\x20-\x7e]+$/.test(text) ? text : `chain 0x${id.toString(16)}`;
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

/** Phones and tablets, where wallets are apps with their own browser rather than extensions. */
export function onPhone(): boolean {
  const agent = navigator.userAgent;
  return /Android|iPhone|iPad|iPod/i.test(agent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(agent));
}

/** Opens this page in Xverse's in-app browser, using the link format from Xverse's docs. */
export function xverseBrowserLink(): string {
  return `https://connect.xverse.app/browser?url=${encodeURI(window.location.host + window.location.pathname)}`;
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
