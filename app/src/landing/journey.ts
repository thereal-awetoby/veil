/** Where the camera is, and what the hall does, at each point of the page. */

export type View = {
  eye: [number, number, number];
  at: [number, number, number];
  /** Where the middle of the view lands in the window, from -1 to 1 each way. */
  shift: [number, number];
  /** Which way the words are, and how far that way it starts to be darker for them. */
  words: [number, number, number];
  /** How far apart the star's halves are, how much it shines, and how violet the light is. */
  apart: number;
  lit: number;
  dusk: number;
};

export type Wall = { x: number; y: number; z: number; w: number; h: number; turn: number; stop: number };

/** What the words of a stop leave free, from -1 to 1 across the window: from `low` to `high` above them, and beside them from `edge` on. */
export type Free = { low: number; high: number; edge: number };

/** The page's stops in order: the top, the rate, how it is fixed, in private, the app, five features to come and the end. */
export const APP = 4;
const LAST = 10;

/** The first star. The camera flies through it, and then heads for the great one at the end of the hall. */
export const STAR = { x: 0, y: 1.55, z: 0, size: 1 };
export const GREAT = { x: 0, y: 6.4, size: 5 };
/** Where the first star is behind the camera, so the great one takes its place. */
export const THROUGH = 3.62;

export const FOV = 0.62;
const HALF = Math.tan(FOV / 2);
const WALL = { w: 5.4, h: 3.375, x: 2.3, turn: 0.25 };

const side = (stop: number) => ((stop - APP) % 2 ? -1 : 1);
/** Upright walls are seen from further back, so they stand further apart. */
const wallZ = (stop: number, tall: boolean) => (tall ? -24 - (stop - APP) * 13 : -18 - (stop - APP) * 10);

/** The walls: wide ones left and right on a wide screen, upright ones the camera weaves between on a phone. */
export function walls(tall: boolean): Wall[] {
  const list: Wall[] = [];
  for (let stop = APP; stop < LAST; stop++) {
    const s = side(stop);
    const z = wallZ(stop, tall);
    if (tall) list.push({ x: s * 1.25, y: 2.02, z, w: 2, h: stop === APP ? 3.7 : 3.42, turn: s * -0.1, stop });
    else {
      list.push({ x: s * WALL.x, y: 2.12, z, w: WALL.w, h: WALL.h, turn: s * -WALL.turn, stop });
      if (stop === APP) list.push({ x: 3.6, y: 1.42, z: z + 1.9, w: 1.12, h: 2.434, turn: -0.3, stop });
    }
  }
  return list;
}

type Key = { t: number } & View;

function keys(aspect: number, tall: boolean, free: readonly Free[]) {
  const list: Key[] = [];
  const key = (t: number, view: Partial<View> & Pick<View, 'eye' | 'at'>) =>
    list.push({ t, shift: [0, 0], words: [0, -1, 1], apart: 0, lit: 1, dusk: 0, ...view });

  /** Looks level from `high` up and as far back as it takes to fit something of this size above the words of a stop. */
  const above = (stop: number, thing: { low: number; top: number; wide: number; near: number }, high: number, x = 0) => {
    const { low, high: top } = free[stop];
    const room = Math.max(top - low, 0.3);
    const far = Math.max(thing.near, (thing.top - thing.low) / (HALF * room), thing.wide / (2 * HALF * aspect));
    const up = (top + low) / 2 - ((thing.low + thing.top) / 2 - high) / (far * HALF);
    return { far, look: { shift: [x, up] as [number, number], words: [0, -1, -low] as [number, number, number] } };
  };

  /** The same beside the words, for the star on a wide screen. */
  const beside = (stop: number, wide: number, near: number, high: number) => {
    const from = free[stop].edge + 0.05;
    const far = Math.max(near, wide / (HALF * aspect * (0.96 - from)));
    return { far, look: { shift: [(from + 0.96) / 2, 0.02] as [number, number], words: [-1, 0, -free[stop].edge - 0.06] as [number, number, number] }, high };
  };

  const top = above(0, { low: 0.3, top: 2.66, wide: tall ? 3.5 : 4.6, near: tall ? 9.5 : 8 }, 1.15);
  key(0, { eye: [0, 1.15, top.far], at: [0, 1.15, 0], ...top.look });

  const rate = tall ? above(1, { low: 0.5, top: 2.62, wide: 3.7, near: 11 }, 2.3) : beside(1, 3.4, 9.6, 2.3);
  key(1, { eye: [0, 2.3, rate.far], at: [0, 2.2, 0], ...rate.look, lit: 0.18 });

  const split = above(2, { low: 0.3, top: 2.8, wide: 3.1, near: 8 }, 1.55);
  key(2, { eye: [0, 1.55, split.far], at: [0, 1.55, 0], ...split.look, lit: 0.14, apart: 0.34 });

  const hidden = tall ? above(3, { low: 0.4, top: 2.66, wide: 3.5, near: 10 }, 1.3) : beside(3, 4.4, 8, 1.3);
  key(3, { eye: [0, 1.3, hidden.far], at: [0, 1.4, 0], ...hidden.look, dusk: 1 });
  key(3.32, { eye: [0, 1.55, 5], at: [0, 1.55, 0], lit: 0.7, dusk: 0.6 });
  key(3.6, { eye: [0, 1.6, -1.6], at: [0, 1.7, -8] });

  for (let stop = APP; stop < LAST; stop++) {
    const s = side(stop);
    const z = wallZ(stop, tall);
    if (tall) {
      const tallest = stop === APP ? 3.7 : 3.42;
      const wall = above(stop, { low: 2.02 - tallest / 2, top: 2.02 + tallest / 2, wide: 2.7, near: 9 }, 1.95);
      // The wall is off to one side, so the camera is too, and slides it to the middle.
      key(stop, { eye: [s * 1.05, 1.95, z + wall.far], at: [s * 1.25, 1.95, z], ...wall.look });
      continue;
    }
    // Straight down the hall, so that its far end is behind the wall and not behind the words. The
    // wall's near and far edges then go just beside the words and just inside the window.
    const x = 1.6;
    const across = Math.cos(WALL.turn) * (WALL.w / 2);
    const deep = Math.sin(WALL.turn) * (WALL.w / 2);
    const inner = free[stop].edge * s + 0.09;
    const outer = 0.95;
    let far = 7;
    let left = 0;
    for (; far < 30; far += 0.1) {
      const a = (WALL.x - across - x) / ((far + deep) * HALF * aspect);
      const b = (WALL.x + across - x) / ((far - deep) * HALF * aspect);
      left = inner - a;
      if (b + left <= outer) break;
    }
    key(stop, { eye: [s * x, 1.8, z + far], at: [s * x, 1.95, z], shift: [s * left, 0], words: [-s, 0, -free[stop].edge * s - 0.06] });
    if (stop < LAST - 1) key(stop + 0.55, { eye: [s * -x, 1.8, z + 2.2], at: [s * -1.2, 2, z - 8], words: [0, 0, 1] });
  }

  const past = wallZ(LAST - 1, tall) - 2;
  const end = above(LAST, { low: 1.2, top: 11.6, wide: 13, near: 38 }, 1.5);
  const great = past - 14 - end.far;
  key(LAST - 0.45, { eye: [tall ? 0.9 : 1.6, 1.9, past], at: [0, 2.4, great], words: [0, 0, 1] });
  key(LAST, { eye: [0, 1.5, great + end.far], at: [0, 1.5, great], ...end.look });
  return { list, great };
}

const flat = (k: View) => [...k.eye, ...k.at, ...k.shift, ...k.words, k.apart, k.lit, k.dusk];

/** Where the great star stands, and a smooth way through the keys that never overshoots one (Fritsch and Carlson's cubic). */
export function journey(aspect: number, tall: boolean, free: readonly Free[]) {
  const { list, great } = keys(aspect, tall, free);
  const ts = list.map((k) => k.t);
  const vs = list.map(flat);
  const slopes = vs.map((v, i) =>
    v.map((_, n) => {
      if (i === 0 || i === vs.length - 1) return 0;
      const a = ts[i] - ts[i - 1];
      const b = ts[i + 1] - ts[i];
      const before = (vs[i][n] - vs[i - 1][n]) / a;
      const after = (vs[i + 1][n] - vs[i][n]) / b;
      if (before * after <= 0) return 0;
      return (3 * (a + b)) / ((2 * b + a) / before + (b + 2 * a) / after);
    }),
  );
  const at = (t: number) => {
    const x = Math.min(Math.max(t, ts[0]), ts[ts.length - 1]);
    let i = 0;
    while (i < ts.length - 2 && x > ts[i + 1]) i++;
    const h = ts[i + 1] - ts[i];
    const u = (x - ts[i]) / h;
    const u2 = u * u;
    const u3 = u2 * u;
    return vs[i].map(
      (a, n) =>
        (2 * u3 - 3 * u2 + 1) * a + (u3 - 2 * u2 + u) * h * slopes[i][n] + (3 * u2 - 2 * u3) * vs[i + 1][n] + (u3 - u2) * h * slopes[i + 1][n],
    );
  };
  return { great, at };
}

export type Journey = ReturnType<typeof journey>;

/** The view at `t`, or between two journeys while the page changes shape. */
export function viewAt(t: number, now: Journey, before: Journey | null, blend: number): View {
  const b = now.at(t);
  const v = before && blend < 1 ? before.at(t).map((a, n) => a + (b[n] - a) * blend) : b;
  return {
    eye: [v[0], v[1], v[2]],
    at: [v[3], v[4], v[5]],
    shift: [v[6], v[7]],
    words: [v[8], v[9], v[10]],
    apart: v[11],
    lit: v[12],
    dusk: v[13],
  };
}
