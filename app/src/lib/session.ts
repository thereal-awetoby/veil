/*
 * What this browser keeps between page loads. Storage can be blocked, so all of it is optional.
 * Nothing here says which shadow account belongs to a wallet.
 */

// The site can share its address with others, so the names say whose they are.
const HIDE = 'veil-hide-amounts';
const UNDER_WAY = 'veil-under-way';

function get(from: () => Storage, key: string): string | null {
  try {
    return from().getItem(key);
  } catch {
    return null;
  }
}

function set(to: () => Storage, key: string, value: string | null) {
  try {
    if (value === null) to().removeItem(key);
    else to().setItem(key, value);
  } catch {
    // Without storage the page still works; it only forgets when it reloads.
  }
}

export const hidesAmounts = () => get(() => localStorage, HIDE) !== null;
export const keepHidden = (hidden: boolean) => set(() => localStorage, HIDE, hidden ? '1' : null);

/** A transaction the wallet or the network still had when this was written. */
export type UnderWay = {
  label: string;
  mode: 'public' | 'private';
  /** Milliseconds. */
  started: number;
  /** Set once the wallet has sent it. */
  hash?: string;
};

/** Wallet browsers on phones can reload the page behind them, so what is under way is kept for as long as the tab. */
export const keepUnderWay = (tx: UnderWay | null) => set(() => sessionStorage, UNDER_WAY, tx && JSON.stringify(tx));

/** After this long it has either happened or never will. */
const OLD = 30 * 60_000;

/** What was under way when the page went, once. */
export function takeUnderWay(): UnderWay | null {
  const text = get(() => sessionStorage, UNDER_WAY);
  keepUnderWay(null);
  if (!text) return null;
  try {
    const tx = JSON.parse(text) as Partial<UnderWay>;
    if (typeof tx.label !== 'string' || typeof tx.started !== 'number' || Date.now() - tx.started > OLD) return null;
    const hash = typeof tx.hash === 'string' && /^0x[0-9a-f]+$/i.test(tx.hash) ? tx.hash : undefined;
    return { label: tx.label, mode: tx.mode === 'private' ? 'private' : 'public', started: tx.started, hash };
  } catch {
    return null;
  }
}

/** A maturity as it shows in the page's address, so a reload or a shared link opens the same one. */
export const linkOf = (expiry: number) => new Date(expiry * 1000).toISOString().slice(0, 10);
