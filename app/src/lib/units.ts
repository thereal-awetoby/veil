/** 1.0 with 18 decimals. STRK, xSTRK, SY, PT and YT all use 18 decimals. */
export const ONE = 10n ** 18n;

/** Parses a typed amount into 18-decimal units. Null if it is not a valid amount. */
export function parseUnits(text: string): bigint | null {
  const s = text.trim().replace(',', '.');
  if (s === '' || s === '.' || !/^\d*\.?\d*$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  if (frac.length > 18) return null;
  return BigInt(whole || '0') * ONE + BigInt(frac.padEnd(18, '0'));
}

/** Formats 18-decimal units, rounded down to `digits` decimals. */
export function formatUnits(value: bigint, digits = 4): string {
  const whole = (value / ONE).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (digits === 0) return whole;
  const frac = (value % ONE).toString().padStart(18, '0').slice(0, digits);
  return `${whole}.${frac}`;
}

/** Like formatUnits, but rounded to the nearest last digit. For quotes, where 1 wei of rounding would show as 99.99. */
export function formatRounded(value: bigint, digits = 2): string {
  return formatUnits(value + 10n ** BigInt(18 - digits) / 2n, digits);
}

/** Plain text for an input field: no separators, no trailing zeros. */
export function toInputText(value: bigint): string {
  const frac = (value % ONE).toString().padStart(18, '0').replace(/0+$/, '');
  return frac ? `${value / ONE}.${frac}` : (value / ONE).toString();
}

/** 18-decimal rate as a percent, e.g. 5e16 -> "5%". */
export function formatPercent(rate: bigint): string {
  return `${Number((rate * 10000n) / ONE) / 100}%`;
}

export function formatDate(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export function daysUntil(unixSeconds: number): number {
  return Math.max(0, Math.ceil((unixSeconds - Date.now() / 1000) / 86400));
}

export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/** 18-decimal units as a float, for charts and rough maths only. */
export function toFloat(value: bigint): number {
  return Number(value / 10n ** 12n) / 1e6;
}

/** A fraction as a percent with two decimals, e.g. 0.065 -> "6.50%". */
export function formatRate(fraction: number): string {
  return `${(fraction * 100).toFixed(2)}%`;
}
