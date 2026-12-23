import { DEPTH, GRID, REACH, starDistance } from './star';

/** How the star stands at one moment. The silk rests on it and is carried round by it. */
export type Stand = { x: number; y: number; z: number; turn: number };

/** A push from the pointer: where it is, how wide, and which way it moves. */
export type Push = { x: number; y: number; z: number; vx: number; vy: number; vz: number };

const GRAVITY = -5.2;
/** The silk rests this far off the star, so the smoothed surface that is drawn never cuts into it. */
const SKIN = 0.035;
const GRIP = 0.42;

/**
 * A square of silk: points joined by threads that hold their length, falling through air. Many small
 * steps with one pass over the threads each keep it from stretching.
 */
export class Silk {
  readonly n: number;
  /** x, y, z and a spare number for each point, as the graphics card reads them. */
  readonly points: Float32Array;
  private readonly before: Float32Array;
  private readonly speed: Float32Array;
  private readonly size: number;
  private readonly threads: Int32Array;
  private readonly lengths: Float32Array;
  private readonly give: Float32Array;
  private readonly away: Float32Array;
  private turned = 0;
  /** 0 lies free; 1 is held by its middle, at `hand`, and slides off the star. */
  held = 0;
  readonly hand = { x: 0, y: 0, z: 0 };
  private clock = 0;

  constructor(n: number, size: number) {
    this.n = n;
    this.size = size;
    this.points = new Float32Array(n * n * 4);
    this.before = new Float32Array(n * n * 3);
    this.speed = new Float32Array(n * n * 3);
    this.away = starDistance();
    const threads: number[] = [];
    const lengths: number[] = [];
    const give: number[] = [];
    const step = size / (n - 1);
    const join = (dx: number, dy: number, soft: number) => {
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const x2 = x + dx;
          const y2 = y + dy;
          if (x2 < 0 || x2 >= n || y2 >= n) continue;
          threads.push(y * n + x, y2 * n + x2);
          lengths.push(Math.hypot(dx, dy) * step);
          give.push(soft);
        }
      }
    };
    join(1, 0, 0);
    join(0, 1, 0);
    // Silk pulls out of square easily and hardly resists a fold.
    join(1, 1, 2e-6);
    join(-1, 1, 2e-6);
    join(2, 0, 4e-5);
    join(0, 2, 4e-5);
    this.threads = Int32Array.from(threads);
    this.lengths = Float32Array.from(lengths);
    this.give = Float32Array.from(give);
  }

  /** Spreads the silk flat in the air above a point, slightly uneven, and at rest. `turn` is how the star stands now. */
  spread(x: number, y: number, z: number, turn: number) {
    const { n, size, points, speed } = this;
    this.turned = turn;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const u = (i / (n - 1) - 0.5) * size;
        const v = (j / (n - 1) - 0.5) * size;
        const k = j * n + i;
        points[k * 4] = x + u;
        points[k * 4 + 1] = y + 0.1 * Math.sin(u * 2.3 + v * 1.1) + 0.07 * Math.sin(v * 3.1 - u * 0.7);
        points[k * 4 + 2] = z + v;
        speed[k * 3] = speed[k * 3 + 1] = speed[k * 3 + 2] = 0;
      }
    }
  }

  /** Where the middle of the silk is. */
  middle() {
    const p = ((this.n >> 1) * this.n + (this.n >> 1)) * 4;
    return this.points.subarray(p, p + 3);
  }

  /** Moves everything on by `time` seconds, in `parts` steps. */
  step(time: number, parts: number, stand: Stand, push: Push | null, wind: number) {
    const { n, points, before, speed, threads, lengths, give, away, hand } = this;
    const total = n * n;
    const dt = time / parts;
    const spin = (stand.turn - this.turned) / time;
    const cell = (GRID - 1) / (2 * REACH);
    this.turned = stand.turn;
    this.clock += time;

    // The air: each patch of silk feels the wind face on and slips through it edge on.
    const t = this.clock;
    const drag = 1 - Math.exp(-7.5 * time);
    const slip = 1 - Math.exp(-0.35 * time);
    for (let j = 0; j < n; j++) {
      const up = Math.max(j - 1, 0) * n;
      const down = Math.min(j + 1, n - 1) * n;
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        const l = (j * n + Math.max(i - 1, 0)) * 4;
        const r = (j * n + Math.min(i + 1, n - 1)) * 4;
        const u = (up + i) * 4;
        const d = (down + i) * 4;
        const ax = points[r] - points[l];
        const ay = points[r + 1] - points[l + 1];
        const az = points[r + 2] - points[l + 2];
        const bx = points[d] - points[u];
        const by = points[d + 1] - points[u + 1];
        const bz = points[d + 2] - points[u + 2];
        let nx = ay * bz - az * by;
        let ny = az * bx - ax * bz;
        let nz = ax * by - ay * bx;
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz) + 1e-9;
        nx /= len;
        ny /= len;
        nz /= len;
        const px = points[k * 4];
        const py = points[k * 4 + 1];
        const pz = points[k * 4 + 2];
        const wx = wind * (0.55 * Math.sin(t * 0.9 + py * 1.7 + pz) + 0.25 * Math.sin(t * 2.1 + py * 3.1));
        const wy = wind * 0.12 * Math.sin(t * 1.3 + px * 2);
        const wz = wind * (0.6 * Math.sin(t * 0.7 + py * 1.3 + px * 0.8 + 1) + 0.25 * Math.sin(t * 1.9 + px * 2.4));
        const s = k * 3;
        const rx = speed[s] - wx;
        const ry = speed[s + 1] - wy;
        const rz = speed[s + 2] - wz;
        const face = (rx * nx + ry * ny + rz * nz) * (drag - slip);
        speed[s] -= nx * face + rx * slip;
        speed[s + 1] -= ny * face + ry * slip;
        speed[s + 2] -= nz * face + rz * slip;
        if (push) {
          const qx = px - push.x;
          const qy = py - push.y;
          const qz = pz - push.z;
          const near = Math.exp(-(qx * qx + qy * qy + qz * qz) * 5);
          speed[s] += push.vx * near * time;
          speed[s + 1] += push.vy * near * time;
          speed[s + 2] += push.vz * near * time;
        }
      }
    }

    const cos = Math.cos(stand.turn);
    const sin = Math.sin(stand.turn);
    const middle = (n >> 1) * n + (n >> 1);
    const count = lengths.length;
    const grip = GRIP * (1 - this.held);
    for (let part = 0; part < parts; part++) {
      for (let k = 0, p = 0, s = 0; k < total; k++, p += 4, s += 3) {
        speed[s + 1] += GRAVITY * dt;
        before[s] = points[p];
        before[s + 1] = points[p + 1];
        before[s + 2] = points[p + 2];
        points[p] += speed[s] * dt;
        points[p + 1] += speed[s + 1] * dt;
        points[p + 2] += speed[s + 2] * dt;
      }

      // A hand holds a small round of silk by the middle, and gathers it as it lifts.
      if (this.held > 0) {
        for (let j = -2; j <= 2; j++) {
          for (let i = -2; i <= 2; i++) {
            const p = (middle + j * n + i) * 4;
            const pull = this.held * 0.5;
            points[p] += (hand.x + i * 0.012 - points[p]) * pull;
            points[p + 1] += (hand.y - (i * i + j * j) * 0.01 - points[p + 1]) * pull;
            points[p + 2] += (hand.z + j * 0.012 - points[p + 2]) * pull;
          }
        }
      }

      const scale = 1 / (dt * dt);
      const back = part & 1;
      for (let q = 0; q < count; q++) {
        const c = back ? count - 1 - q : q;
        const a = threads[c * 2] * 4;
        const b = threads[c * 2 + 1] * 4;
        const dx = points[b] - points[a];
        const dy = points[b + 1] - points[a + 1];
        const dz = points[b + 2] - points[a + 2];
        const len = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-9;
        const by = (len - lengths[c]) / (len * (2 + give[c] * scale));
        points[a] += dx * by;
        points[a + 1] += dy * by;
        points[a + 2] += dz * by;
        points[b] -= dx * by;
        points[b + 1] -= dy * by;
        points[b + 2] -= dz * by;
      }

      for (let k = 0, p = 0, s = 0; k < total; k++, p += 4, s += 3) {
        // Into the star's own directions, where it is a flat outline with a thickness.
        const wx = points[p] - stand.x;
        const wy = points[p + 1] - stand.y;
        const wz = points[p + 2] - stand.z;
        const lx = wx * cos - wz * sin;
        const lz = wx * sin + wz * cos;
        const depth = Math.abs(lz) - DEPTH;
        if (depth < SKIN && Math.abs(lx) < REACH - 0.05 && Math.abs(wy) < REACH - 0.05) {
          const gx = (lx + REACH) * cell;
          const gy = (wy + REACH) * cell;
          const ix = gx | 0;
          const iy = gy | 0;
          const fx = gx - ix;
          const fy = gy - iy;
          const o = iy * GRID + ix;
          const d00 = away[o];
          const d10 = away[o + 1];
          const d01 = away[o + GRID];
          const d11 = away[o + GRID + 1];
          const side = d00 * (1 - fx) * (1 - fy) + d10 * fx * (1 - fy) + d01 * (1 - fx) * fy + d11 * fx * fy;
          if (side < SKIN) {
            let ox = (d10 - d00) * (1 - fy) + (d11 - d01) * fy;
            let oy = (d01 - d00) * (1 - fx) + (d11 - d10) * fx;
            const flat = Math.sqrt(ox * ox + oy * oy) + 1e-9;
            ox /= flat;
            oy /= flat;
            let oz = 0;
            let out = 0;
            const front = lz < 0 ? -1 : 1;
            if (side > 0 && depth > 0) {
              const far = Math.sqrt(side * side + depth * depth);
              out = SKIN - far;
              ox *= side / far;
              oy *= side / far;
              oz = (front * depth) / far;
            } else if (side > depth) {
              out = SKIN - side;
            } else {
              out = SKIN - depth;
              ox = 0;
              oy = 0;
              oz = front;
            }
            if (out > 0) {
              const nx = ox * cos + oz * sin;
              const nz = -ox * sin + oz * cos;
              points[p] += nx * out;
              points[p + 1] += oy * out;
              points[p + 2] += nz * out;
              // Grip: the silk goes along with the surface it lies on.
              const mx = points[p] - before[s] - wz * spin * dt;
              const my = points[p + 1] - before[s + 1];
              const mz = points[p + 2] - before[s + 2] + wx * spin * dt;
              const into = mx * nx + my * oy + mz * nz;
              points[p] -= (mx - nx * into) * grip;
              points[p + 1] -= (my - oy * into) * grip;
              points[p + 2] -= (mz - nz * into) * grip;
            }
          }
        }
        if (points[p + 1] < 0.02) {
          points[p + 1] = 0.02;
          points[p] += (before[s] - points[p]) * 0.3;
          points[p + 2] += (before[s + 2] - points[p + 2]) * 0.3;
        }
        speed[s] = (points[p] - before[s]) / dt;
        speed[s + 1] = (points[p + 1] - before[s + 1]) / dt;
        speed[s + 2] = (points[p + 2] - before[s + 2]) / dt;
      }
    }
  }
}
