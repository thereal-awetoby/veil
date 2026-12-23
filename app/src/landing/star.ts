/** Veil's star as a solid: the logo's outline swept into a rounded tube, and how far a point is from it. */

/** Half the height of the logo's drawing. The star is built one unit from its middle to its edge. */
const HALF = 11.84;
const RADIUS = 11.9;
/** Each quarter of the outline is a flat tip, then a curve on this circle. The hole's curve is on the other one. */
const CURVE = [16.8553, -10.9315] as const;
const HOLE = [11.7929, -11.7929] as const;
/** Angles where a quarter starts, where the hole's tip is, and where the flat tip ends. */
const START = Math.atan2(-11.84, -0.14);
const TIP = -Math.PI / 2;
const BEND = Math.atan2(-11.84, 4.99);

/** Half the depth of the star. */
export const DEPTH = 0.15;

type Edge = { r: number; nx: number; ny: number };

/** Where a ray from the middle first meets a circle that curves towards it, and the way out of the solid there. */
function onCircle(angle: number, [cx, cy]: readonly [number, number], out: 1 | -1): Edge {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const along = dx * cx + dy * cy;
  const r = along - Math.sqrt(along * along - cx * cx - cy * cy + RADIUS * RADIUS);
  return { r, nx: (out * (cx - dx * r)) / RADIUS, ny: (out * (cy - dy * r)) / RADIUS };
}

/** The outer edge and the hole's edge at an angle within the first quarter. `flat` is the straight tip. */
const outer = (angle: number, flat: boolean): Edge =>
  flat ? { r: -HALF / Math.sin(angle), nx: 0, ny: -1 } : onCircle(angle, CURVE, 1);
const inner = (angle: number): Edge =>
  angle < TIP ? turned(onCircle(angle + Math.PI / 2, HOLE, -1), -Math.PI / 2) : onCircle(angle, HOLE, -1);

function turned(e: Edge, by: number): Edge {
  const c = Math.cos(by);
  const s = Math.sin(by);
  return { r: e.r, nx: e.nx * c - e.ny * s, ny: e.nx * s + e.ny * c };
}

/** Points round the tube. */
const ROUND = 28;
/** 1 is an ellipse; lower is closer to a rounded box. */
const SQUARE = 0.62;

export type Mesh = { vertices: Float32Array; indices: Uint16Array };

/**
 * Seven numbers a vertex: position, normal, and which half of the star it belongs to. The halves are
 * what the star comes apart into, cut across two of its curves and closed at the cuts.
 */
export function starMesh(): Mesh {
  const vertices: number[] = [];
  const indices: number[] = [];

  const ring = (angle: number, quarter: number, flat: boolean, half: number) => {
    const a = turned(outer(angle, flat), quarter);
    const b = turned(inner(angle), quarter);
    const dx = Math.cos(angle + quarter);
    const dy = Math.sin(angle + quarter);
    const mid = (a.r + b.r) / 2 / HALF;
    const wide = (a.r - b.r) / 2 / HALF;
    for (let k = 0; k <= ROUND; k++) {
      const t = (k / ROUND) * Math.PI * 2;
      const c = Math.cos(t);
      const s = Math.sin(t);
      const x = Math.sign(c) * Math.abs(c) ** SQUARE;
      const z = Math.sign(s) * Math.abs(s) ** SQUARE;
      const side = c > 0 ? a : b;
      // The slope of a rounded box, turned from the ray to the edge's own direction.
      const u = Math.abs(c) ** (2 - SQUARE) / wide;
      const w = (Math.sign(s) * Math.abs(s) ** (2 - SQUARE)) / DEPTH;
      const long = Math.hypot(u, w);
      // The drawing's y points down.
      vertices.push(dx * (mid + wide * x), -dy * (mid + wide * x), DEPTH * z);
      vertices.push((side.nx * u) / long, (-side.ny * u) / long, w / long, half);
    }
    return vertices.length / 7 - ROUND - 1;
  };

  const strip = (from: number, to: number) => {
    for (let k = 0; k < ROUND; k++) indices.push(from + k, from + k + 1, to + k, from + k + 1, to + k + 1, to + k);
  };

  const cut = (angle: number, quarter: number, half: number, way: number) => {
    const first = vertices.length / 7;
    const from = ring(angle, quarter, false, half);
    const nx = -Math.sin(angle + quarter) * way;
    const ny = -Math.cos(angle + quarter) * way;
    for (let k = 0; k <= ROUND; k++) vertices.splice((from + k) * 7 + 3, 3, nx, ny, 0);
    for (let k = 1; k < ROUND - 1; k++) indices.push(first, first + k, first + k + 1);
  };

  const range = (from: number, to: number, steps: number) =>
    Array.from({ length: steps + 1 }, (_, i) => from + ((to - from) * i) / steps);
  const end = START + Math.PI / 2;
  const middle = -Math.PI / 4;

  for (let q = 0; q < 4; q++) {
    const quarter = (q * Math.PI) / 2;
    // Cut in quarters 0 and 2, so that each half keeps two whole tips.
    const before = q === 0 || q === 3 ? 0 : 1;
    const after = q === 0 || q === 1 ? 1 : 0;
    const spans: [number[], boolean, number][] = [
      [range(START, TIP, 1), true, before],
      [range(TIP, BEND, 6), true, before],
      [range(BEND, middle, 14), false, before],
      [range(middle, end, 18), false, after],
    ];
    for (const [angles, flat, half] of spans) {
      const starts = angles.map((angle) => ring(angle, quarter, flat, half));
      for (let i = 1; i < starts.length; i++) strip(starts[i - 1], starts[i]);
    }
    if (before !== after) {
      cut(middle, quarter, before, 1);
      cut(middle, quarter, after, -1);
    }
  }
  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) };
}

/** Cells along each side of the distance grid, and how far it reaches from the middle. */
export const GRID = 96;
export const REACH = 1.5;

/** Distance to the star's outline seen from the front, with the hole filled in. Negative inside. */
export function starDistance(): Float32Array {
  const line: number[] = [];
  for (let q = 0; q < 4; q++) {
    const quarter = (q * Math.PI) / 2;
    const add = (angle: number, flat: boolean) => {
      const { r } = outer(angle, flat);
      line.push((Math.cos(angle + quarter) * r) / HALF, (-Math.sin(angle + quarter) * r) / HALF);
    };
    add(START, true);
    for (let i = 0; i < 20; i++) add(BEND + ((START + Math.PI / 2 - BEND) * i) / 20, false);
  }
  const grid = new Float32Array(GRID * GRID);
  const count = line.length / 2;
  for (let gy = 0; gy < GRID; gy++) {
    for (let gx = 0; gx < GRID; gx++) {
      const x = ((gx / (GRID - 1)) * 2 - 1) * REACH;
      const y = ((gy / (GRID - 1)) * 2 - 1) * REACH;
      let near = Infinity;
      let inside = false;
      for (let i = 0, j = count - 1; i < count; j = i++) {
        const ax = line[j * 2];
        const ay = line[j * 2 + 1];
        const bx = line[i * 2];
        const by = line[i * 2 + 1];
        const ex = bx - ax;
        const ey = by - ay;
        const t = Math.min(1, Math.max(0, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey)));
        const px = x - ax - ex * t;
        const py = y - ay - ey * t;
        near = Math.min(near, px * px + py * py);
        if (ay > y !== by > y && x < ax + ((y - ay) / ey) * ex) inside = !inside;
      }
      grid[gy * GRID + gx] = Math.sqrt(near) * (inside ? -1 : 1);
    }
  }
  return grid;
}
