import { MARKETS, RPC_URL } from '../config';
import type { Free } from './journey';
import { World } from './world';

const root = document.documentElement;
const canvas = document.querySelector<HTMLCanvasElement>('.hall')!;
const stops = [...document.querySelectorAll<HTMLElement>('.stop')];
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const clamp = (x: number, a = 0, b = 1) => Math.min(Math.max(x, a), b);

/* The rates, read from the pools */

/**
 * The selector of a pool's `read_state`: seven u256, of which the fourth is the logarithm of its
 * rate, then the maturity. Asked for directly, as this page has no other use for a Starknet library.
 */
const READ_STATE = '0x17494c2b130d2e80c3cbf079799ec16d81f9ee5afe46502824bd7d1c8820032';

type Rate = { expiry: number; rate: number };

async function readRate(pool: string): Promise<Rate | null> {
  const params = [{ contract_address: pool, entry_point_selector: READ_STATE, calldata: [] }, 'latest'];
  const answer = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'starknet_call', params }),
  });
  // A market that is not open yet has no pool, and the node answers with an error.
  const { result } = (await answer.json()) as { result?: string[] };
  if (!result || result.length < 15) return null;
  return { expiry: Number(result[14]), rate: Math.exp(Number(result[6]) / 1e18) - 1 };
}

async function showRates() {
  const now = Date.now() / 1000;
  const later = MARKETS.filter((m) => !m.open || m.open.expiry > now);
  const read = await Promise.all(later.map((m) => readRate(m.pool).catch(() => readRate(m.pool).catch(() => null))));
  const open = read.filter((r): r is Rate => r !== null && r.expiry > now && r.rate > 0).sort((a, b) => a.expiry - b.expiry);
  if (!open.length) return;

  const date = (expiry: number) =>
    new Date(expiry * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const percent = (rate: number) => `${(rate * 100).toFixed(2)}%`;

  const line = document.getElementById('now')!;
  line.textContent = `Pool rate now: ${percent(open[0].rate)} a year until ${date(open[0].expiry)}, before fees.`;

  const box = document.getElementById('rates')!;
  box.querySelector('ul')!.replaceChildren(
    ...open.map(({ expiry, rate }) => {
      const row = document.createElement('li');
      const until = document.createElement('span');
      const days = document.createElement('span');
      const figure = document.createElement('strong');
      until.textContent = date(expiry);
      days.className = 'left-until';
      days.textContent = `${Math.ceil((expiry - now) / 86400)} days`;
      figure.textContent = percent(rate);
      row.append(until, days, figure);
      return row;
    }),
  );
  box.hidden = false;
}

void showRates();

/* The hall behind the page */

let world: World | null = null;
/** Real pixels for each pixel of the page. */
let ratio = 1;

/** Where the words of each stop come to rest and where they leave again, in pixels down the page. */
let rests: { from: number; to: number }[] = [];
/** How far the camera still drifts while the words rest. */
const DRIFT = 0.06;
const bar = document.querySelector<HTMLElement>('.bar')!;
let framed = '';
/** The stop that the still picture shows, for those who asked for less motion. */
let picture = -1;
let fade = 0;

function measure() {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const free: Free[] = [];
  rests = stops.map((stop) => {
    const rest = stop.firstElementChild as HTMLElement;
    const words = rest.firstElementChild as HTMLElement;
    const left = stop.offsetLeft + rest.offsetLeft + words.offsetLeft;
    free.push({
      low: 1 - (2 * (words.offsetTop - 14)) / height,
      high: 1 - (2 * (bar.offsetTop + bar.offsetHeight + 16)) / height,
      edge: ((stop.classList.contains('right') ? left : left + words.offsetWidth) / width) * 2 - 1,
    });
    const from = stop.offsetTop;
    return { from, to: from + stop.offsetHeight - rest.offsetHeight };
  });
  // Only when something moved, so that the camera is not set off for nothing.
  const now = [width, height, ...free.flatMap((f) => [f.low, f.high, f.edge]).map((n) => n.toFixed(2))].join();
  if (!world || now === framed) return;
  framed = now;
  world.frame(free);
  if (calm.matches && picture >= 0) {
    picture = -1;
    still();
  }
}

/** How far the page is on the journey: about a whole number while words rest, and in between on the way. */
function place(y: number): number {
  const last = rests.length - 1;
  for (let i = 0; i <= last; i++) {
    const { from, to } = rests[i];
    if (y < from && i > 0) {
      const left = rests[i - 1].to;
      return i - 1 + DRIFT + (1 - 2 * DRIFT) * clamp((y - left) / Math.max(from - left, 1));
    }
    if (y <= to || i === last) return i + DRIFT * (to > from ? 2 * clamp((y - from) / (to - from)) - 1 : 1);
  }
  return last;
}

const nearness = stops.map(() => -1);

/** Words show while the camera is with them, so they never lie over what it passes on the way. */
function light(t: number) {
  stops.forEach((stop, i) => {
    const near = Math.round((1 - clamp((Math.abs(t - i) - 0.1) / 0.24)) * 50) / 50;
    if (near === nearness[i]) return;
    nearness[i] = near;
    stop.style.setProperty('--near', String(near));
    stop.classList.toggle('away', near < 0.4);
  });
}

const screens = stops.flatMap((stop, i) =>
  [...stop.querySelectorAll<HTMLImageElement>('.screen img')].map((img, nth) => ({ img, stop: i, nth })),
);

/** Puts a screen on its wall, once it has loaded. */
async function hang({ img, stop, nth }: (typeof screens)[number]) {
  if (!img.complete || !img.naturalWidth) return;
  const picture = await createImageBitmap(img).catch(() => img);
  world?.show(stop, nth, picture);
}

function resize() {
  if (!world) return;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (world.resize(Math.round(width * ratio), Math.round(height * ratio), width < height)) {
    framed = '';
    screens.forEach((s) => void hang(s));
  }
  measure();
}

/** Starts with as many pixels as the window has, up to about three and a half million. */
function sharpest() {
  return Math.min(devicePixelRatio || 1, 2, Math.sqrt(3.6e6 / Math.max(canvas.clientWidth * canvas.clientHeight, 1)));
}

let slow = 1 / 60;
let judged = 0;
let before: { ratio: number; slow: number } | null = null;
let settled = false;

/** Draws fewer pixels when frames come late. If that does not help, as on a phone saving power, goes back. */
function pace(dt: number, now: number) {
  slow += (dt - slow) * 0.04;
  if (settled || now - judged < 1800) return;
  judged = now;
  if (slow < 1 / 44) return;
  if (before && slow > before.slow * 0.88) {
    ratio = before.ratio;
    settled = true;
  } else {
    before = { ratio, slow };
    ratio *= 0.78;
    settled = ratio < 0.7;
  }
  resize();
}

let t = 0;
let shown = 0;
let last = 0;
let drawing = 0;
let skip = false;

function frame(now: number) {
  drawing = requestAnimationFrame(frame);
  if (!world) return;
  const goal = place(scrollY);
  // Hardly anything moves while someone reads at a wall, so every other frame will do.
  const resting = t > 3.9 && t < 9.4 && Math.abs(goal - t) < 0.001;
  skip = resting && !skip;
  if (skip) return;
  const dt = clamp((now - last) / 1000, 0.001, 0.05);
  last = now;
  if (!resting) pace(dt, now);
  // The camera follows the page with a little weight.
  t += (goal - t) * (1 - Math.exp(-dt * 6.5));
  shown = Math.min(1, shown + dt / 0.9);
  light(goal);
  fetchAhead(goal);
  world.draw(t, dt, shown);
}

/** Loads the screens of a stop well before the camera gets there. */
function fetchAhead(goal: number) {
  for (const { img, stop } of screens) if (img.loading === 'lazy' && goal > stop - 1.9) img.loading = 'eager';
}

/** For those who asked for less motion: one still picture for each stop, and a short fade between them. */
function still() {
  if (!world) return;
  const goal = place(scrollY);
  light(goal);
  fetchAhead(goal);
  const next = Math.round(clamp(goal, 0, stops.length - 1));
  if (next === picture) return;
  picture = next;
  canvas.style.opacity = '0';
  clearTimeout(fade);
  fade = window.setTimeout(() => {
    world?.still(picture);
    canvas.style.opacity = '1';
  }, 220);
}

function start() {
  try {
    world = new World(canvas);
  } catch {
    // No hall on this device: the page shows a still picture and the screens instead.
    world = null;
    root.classList.remove('live');
    return;
  }
  root.classList.add('live');
  ratio = before?.ratio ?? sharpest();
  framed = '';
  resize();
  run();
}

function run() {
  if (!world) return;
  cancelAnimationFrame(drawing);
  t = place(scrollY);
  last = performance.now();
  judged = last;
  picture = -1;
  if (calm.matches) still();
  else drawing = requestAnimationFrame(frame);
}

// The words come first; the hall takes a moment to get ready.
requestAnimationFrame(() => setTimeout(start));

calm.addEventListener('change', run);
addEventListener('scroll', () => calm.matches && still(), { passive: true });
addEventListener('resize', () => {
  resize();
  if (!calm.matches) return;
  picture = -1;
  still();
});
const watch = new ResizeObserver(measure);
stops.forEach((stop) => watch.observe(stop.firstElementChild!.firstElementChild!));
screens.forEach((s) =>
  s.img.addEventListener('load', async () => {
    await hang(s);
    if (calm.matches && picture === s.stop) world?.still(picture);
  }),
);

// A phone may take the graphics away while the page is in the background, and give them back.
canvas.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  world = null;
});
canvas.addEventListener('webglcontextrestored', start);

const point = (x: number, y: number, hover: boolean) =>
  world?.point({ x: (x / canvas.clientWidth) * 2 - 1, y: 1 - (y / canvas.clientHeight) * 2, hover });
addEventListener('pointermove', (e) => e.pointerType === 'mouse' && point(e.clientX, e.clientY, true), { passive: true });
document.addEventListener('mouseleave', () => world?.point(null));
addEventListener('touchmove', (e) => point(e.touches[0].clientX, e.touches[0].clientY, false), { passive: true });
addEventListener('touchend', () => world?.point(null), { passive: true });

/* What the chain shows, in public and in private. The silk goes along with it. */

const chain = document.querySelector<HTMLElement>('.chain')!;
chain.addEventListener('click', (e) => {
  const pressed = (e.target as HTMLElement).closest('button');
  if (!pressed) return;
  for (const b of chain.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b === pressed));
  chain.dataset.mode = pressed.value;
  if (!world) return;
  world.secret = pressed.value === 'private';
  if (calm.matches) world.still(picture);
});
