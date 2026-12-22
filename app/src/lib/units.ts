/** 1.0 with 18 decimals. STRK, xSTRK, SY, PT and YT all use 18 decimals. */
export const ONE = 10n ** 18n;

/** 1,000 and 1,015.37, or anything with two commas or more. */
const COMMA_GROUPS = /^[1-9]\d{0,2}(,\d{3})+(\.\d*)?$|^\d+(,\d+){2,}(\.\d*)?$/;
/** 1.234,56 and 1.000.000. */
const POINT_GROUPS = /^[1-9]\d{0,2}((\.\d{3})+,\d+|(\.\d{3}){2,})$/;

/**
 * Tidies what was typed or pasted into a number field, so the field always shows the number it is
 * read as: a pasted 1,000 is a thousand, and a comma from a keyboard without a point is a point.
 * Null when it is not a number, and the field keeps what it had.
 */
export function cleanAmount(text: string): string | null {
  let s = text.replace(/[\s$€£₦]/g, '').replace(/[a-z%]+$/i, '');
  if (COMMA_GROUPS.test(s)) s = s.replaceAll(',', '');
  else if (POINT_GROUPS.test(s)) s = s.replaceAll('.', '');
  s = s.replace(',', '.');
  if (!/^\d*\.?\d*$/.test(s)) return null;
  const [whole, frac] = s.replace(/^0+(?=\d)/, '').split('.');
  if (whole.length > 12) return null;
  return frac === undefined ? whole : `${whole}.${frac.slice(0, 18)}`;
}

/** Parses a tidied amount into 18-decimal units. Null if there is no number yet. */
export function parseUnits(text: string): bigint | null {
  if (!/\d/.test(text) || !/^\d*\.?\d{0,18}$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  return BigInt(whole || '0') * ONE + BigInt(frac.padEnd(18, '0'));
}

/** Contract rounding can leave a balance a few wei short of a whole amount. Shown as whole. */
const ROUNDING = 10n ** 6n;

/** Formats 18-decimal units, rounded down to `digits` decimals. */
export function formatUnits(value: bigint, digits = 4): string {
  const v = value + ROUNDING;
  const whole = (v / ONE).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (digits === 0) return whole;
  const frac = (v % ONE).toString().padStart(18, '0').slice(0, digits);
  return `${whole}.${frac}`;
}

/** Like formatUnits, but rounded to the nearest last digit. For quotes, where 1 wei of rounding would show as 99.99. */
export function formatRounded(value: bigint, digits = 2): string {
  return formatUnits(value + 10n ** BigInt(18 - digits) / 2n, digits);
}

/** An amount inside a sentence: 100 rather than 100.00, but 97.25 as it is. */
export function formatPlain(value: bigint): string {
  return formatRounded(value, 2).replace(/\.00$/, '');
}

/** Decimals to show an amount with beside another one: four when two would hide the difference. */
export function digitsFor(amount: bigint, other: bigint): number {
  const gap = amount > other ? amount - other : other - amount;
  return gap > 0n && gap < ONE / 20n ? 4 : 2;
}

/** Like formatRounded, for sums that can be tiny but not nothing: "under 0.01". */
export function formatSmall(value: bigint, digits = 2): string {
  const step = 10n ** BigInt(18 - digits);
  return value > 0n && value < step ? `under ${formatUnits(step, digits)}` : formatRounded(value, digits);
}

/** An amount to suggest: rounded down to whole tokens from 10 up, and to two decimals below that. */
export function suggest(value: bigint): { value: bigint; text: string } {
  const digits = value >= 10n * ONE ? 0 : 2;
  const step = 10n ** BigInt(18 - digits);
  const rounded = (value / step) * step;
  return { value: rounded, text: formatUnits(rounded, digits) };
}

/** An amount to pay for a set result: rounded up, so rounding never leaves the result short. */
export function atLeast(value: bigint): bigint {
  const step = 10n ** (value >= 10n * ONE ? 16n : 14n);
  return ((value + step - 1n) / step) * step;
}

/** Plain text for an input field: no separators, no trailing zeros. */
export function toInputText(value: bigint): string {
  const frac = (value % ONE).toString().padStart(18, '0').replace(/0+$/, '');
  return frac ? `${value / ONE}.${frac}` : (value / ONE).toString();
}

/** 18-decimal rate as a percent, to the nearest hundredth, e.g. 5e16 -> "5%". */
export function formatPercent(rate: bigint): string {
  return `${Number((rate * 10000n + ONE / 2n) / ONE) / 100}%`;
}

export function formatDate(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** A day and time on the reader's own clock: "18 Dec, 14:49". The year shows once it is not this one. */
export function formatDay(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year })}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

/** How long ago, in the largest whole unit: "4 min ago", "2 hours ago", "3 days ago". */
export function formatAgo(unixSeconds: number): string {
  const seconds = Math.max(0, Math.floor(Date.now() / 1000 - unixSeconds));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  const hours = Math.floor(seconds / 3600);
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

export function daysUntil(unixSeconds: number): number {
  return Math.max(0, Math.ceil((unixSeconds - Date.now() / 1000) / 86400));
}

/** Days in an average month. */
const MONTH = 365.25 / 12;

/** How long until a date, as people say it: "9 days", "3 months", "18 months". */
export function formatSpan(unixSeconds: number): string {
  const days = daysUntil(unixSeconds);
  if (days < 50) return `${days} ${days === 1 ? 'day' : 'days'}`;
  return `${Math.round(days / MONTH)} months`;
}

/** The same as a name for a market: "9-day", "3-month". */
export const termName = (unixSeconds: number) => formatSpan(unixSeconds).replace(' ', '-').replace(/s$/, '');

export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/** 18-decimal units as a float, for charts and rough maths only. */
export function toFloat(value: bigint): number {
  return Number(value / 10n ** 12n) / 1e6;
}

/** A fraction as a percent with two decimals, e.g. 0.065 -> "6.50%". */
export function formatRate(fraction: number): string {
  if (fraction >= 10) return 'over 1,000%';
  const percent = (fraction * 100).toFixed(2);
  return `${percent === '-0.00' ? '0.00' : percent}%`;
}

/** A float with thousands separators, for estimates. */
export function formatFloat(value: number, digits = 2): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
