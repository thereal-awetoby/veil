import { invert, lens, look, times } from './gl';
import { FOV, GREAT, STAR, THROUGH, journey, viewAt, walls, type Free, type Journey } from './journey';
import { Scene, type Glass, type Shot } from './scene';
import { Silk, type Push } from './silk';

/** Tubes stand this far to each side and this far from one another. `HALL` in shaders.ts has the same numbers. */
const SIDE = 5;
const GAP = 4;
const ROW = 28;
const TALL = 3.4;

const clamp = (x: number, a = 0, b = 1) => Math.min(Math.max(x, a), b);
const ease = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

type Standing = Glass & { stop: number };

/** What the hall does from moment to moment: the silk falls and is lifted, the star turns, tubes and walls rise. */
export class World {
  private readonly scene: Scene;
  private readonly silk = new Silk(56, 4.7);
  private silkIs: 'off' | 'free' | 'lifted' = 'off';
  private pull = 0;
  private path: Journey | null = null;
  private before: Journey | null = null;
  private blend = 1;
  private glass: Standing[] = [];
  private tall: boolean | null = null;
  private aspect = 1.6;
  private readonly tubes = new Float32Array(ROW * 8);
  private clock = 0;
  private lean = [0, 0];
  private pointer: { x: number; y: number; hover: boolean } | null = null;
  private touched: { x: number; y: number } | null = null;
  /** Whether the private stop is veiled, and how far the light has turned to match. */
  secret = true;
  private hush = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.scene = new Scene(canvas);
  }

  /** `width` and `height` in real pixels. A phone gets upright walls. Returns whether the walls changed. */
  resize(width: number, height: number, tall: boolean) {
    this.scene.resize(width, height);
    this.aspect = width / height;
    if (this.tall === tall) return false;
    this.tall = tall;
    this.path = null;
    this.glass = walls(tall).map((wall) => ({ ...wall, rise: -99, light: 0, screen: this.scene.screen() }));
    return true;
  }

  /** Frames every stop to the space its words leave. After the first time, the camera eases over to the new framing. */
  frame(free: readonly Free[]) {
    this.before = this.path;
    this.blend = 0;
    this.path = journey(this.aspect, this.tall ?? false, free);
  }

  /** Puts a screen on the first or second wall of a stop. */
  show(stop: number, nth: number, picture: HTMLImageElement | ImageBitmap) {
    const wall = this.glass.filter((g) => g.stop === stop)[nth];
    // While a phone turns, the page can still hold the screen for the other way up.
    if (!wall || picture.width > picture.height !== wall.w > wall.h) return;
    this.scene.fill(wall.screen, picture);
    wall.screen.ready = Math.max(wall.screen.ready, 0.001);
  }

  /** Where the pointer is, from -1 to 1 each way with up positive, or nowhere. */
  point(at: { x: number; y: number; hover: boolean } | null) {
    this.pointer = at;
  }

  /** One picture without motion, with the silk already at rest. */
  still(t: number) {
    this.clock = 9;
    this.hush = this.secret ? 1 : 0;
    this.silkIs = this.veiled(t) ? 'free' : 'off';
    if (this.silkIs === 'free') {
      const stand = this.stand(t);
      this.silk.held = 0;
      this.silk.spread(0, 3.1, 0, stand.turn);
      for (let i = 0; i < 150; i++) this.silk.step(1 / 60, 7, stand, null, 0.4);
      this.scene.load(this.silk);
    }
    for (const { screen } of this.glass) if (screen.ready > 0) screen.ready = 1;
    this.blend = 1;
    this.draw(t, 0, 1);
  }

  private veiled(t: number) {
    return t < 0.14 || (t > 2.4 && t < 3.2 && this.secret);
  }

  private stand(t: number) {
    const great = t > THROUGH;
    if (great) {
      const size = GREAT.size * ease(THROUGH, THROUGH + 0.5, t);
      // It turns all the way round, slowly while it faces you and quickly while it is edge on.
      const half = this.clock * 0.42;
      return { x: GREAT.x, y: GREAT.y, z: this.path?.great ?? -150, turn: half - 0.4 * Math.sin(half * 2), size: Math.max(size, 0.01) };
    }
    // It sways under the silk, turns once as the silk comes off, and faces the camera that flies through it.
    const sway = 0.42 + 0.2 * ease(0.3, 1, t) - 0.34 * ease(1.45, 2, t) + 0.14 * ease(2.2, 2.9, t) - 0.42 * ease(3, 3.3, t);
    return { ...STAR, turn: sway * Math.sin(this.clock * 0.5) + Math.PI * 2 * ease(0.32, 1, t) };
  }

  /** Lets the silk fall where the page wants it, and has it lifted away where it does not. */
  private wants(t: number, dt: number) {
    const { silk } = this;
    const veiled = this.veiled(t);
    if (t > 3.5 || (t > 0.75 && t < 2.3)) this.silkIs = 'off';
    if (veiled && this.silkIs === 'off') silk.spread(0, this.clock < 1 ? 3.25 : 3.75, 0, this.stand(t).turn);
    if (veiled) {
      this.silkIs = 'free';
      silk.held = 0;
      this.pull = 0;
    } else if (this.silkIs === 'free') {
      this.silkIs = 'lifted';
      const middle = silk.middle();
      silk.hand.x = middle[0];
      silk.hand.y = middle[1];
      silk.hand.z = middle[2];
      silk.held = 1;
    }
    if (this.silkIs !== 'lifted') return;
    this.pull = Math.min(this.pull + dt * 7, 5.2);
    silk.hand.y += this.pull * dt;
    if (silk.hand.y > 9.5) this.silkIs = 'off';
  }

  /** Where the pointer meets the silk, and how fast it goes. */
  private push(shot: Pick<Shot, 'eye' | 'at' | 'shift'>, dt: number): Push | null {
    const { pointer } = this;
    if (!pointer) {
      this.touched = null;
      return null;
    }
    const back = invert(times(lens(FOV, this.aspect, 0.1, 50, shot.shift), look(shot.eye, shot.at)));
    const far = [0, 1, 2, 3].map((r) => back[r] * pointer.x + back[r + 4] * pointer.y + back[r + 8] + back[r + 12]);
    const way = [0, 1, 2].map((i) => far[i] / far[3] - shot.eye[i]);
    const z = 0.45;
    const go = (z - shot.eye[2]) / way[2];
    if (!(go > 0)) return null;
    const x = shot.eye[0] + way[0] * go;
    const y = shot.eye[1] + way[1] * go;
    const was = this.touched ?? { x, y };
    this.touched = { x, y };
    const limit = (v: number) => clamp(v / dt, -7, 7) * 9;
    return { x, y, z, vx: limit(x - was.x), vy: limit(y - was.y), vz: -Math.min(Math.hypot(limit(x - was.x), limit(y - was.y)) * 0.35, 14) };
  }

  /** One picture at place `t` of the journey, `dt` seconds after the last. `show` fades it up from black. */
  draw(t: number, dt: number, show: number) {
    if (!this.path) return;
    this.clock += dt;
    const { clock } = this;
    this.hush += ((this.secret ? 1 : 0) - this.hush) * (1 - Math.exp(-dt * 4));
    this.blend = Math.min(1, this.blend + dt / 0.8);
    const view = viewAt(t, this.path, this.before, ease(0, 1, this.blend));
    view.dusk *= this.hush;
    const eye: [number, number, number] = [...view.eye];

    // The camera leans a little towards the mouse.
    const hover = this.pointer?.hover ? this.pointer : { x: 0, y: 0 };
    const follow = 1 - Math.exp(-dt * 3);
    this.lean[0] += (hover.x - this.lean[0]) * follow;
    this.lean[1] += (hover.y - this.lean[1]) * follow;
    eye[0] += this.lean[0] * 0.28;
    eye[1] = Math.max(eye[1] + this.lean[1] * 0.12, 0.3);

    const stand = this.stand(t);
    if (dt > 0) this.wants(t, dt);
    if (this.silkIs !== 'off' && dt > 0) {
      this.silk.step(dt, Math.max(2, Math.round(dt * 480)), stand, this.push({ ...view, eye }, dt), 1);
      this.scene.load(this.silk);
    }

    // The tubes rise and fall like a rate that floats, and stand level once it is locked.
    const floats = ease(0.4, 0.85, t) * (1 - ease(0.985, 1.075, t));
    const first = Math.ceil((eye[2] + 1) / GAP) * GAP;
    for (let i = 0; i < ROW; i++) {
      const z = first - i * GAP;
      // At the start the lights come on one pair after another, from the far end.
      const on = ease(0, 0.5, clock * 1.15 - (1 - i / ROW) * 0.9);
      for (const side of [-1, 1]) {
        const wave = 0.5 * Math.sin(clock * 1.5 + z * 0.42 + side * 0.9) + 0.34 * Math.sin(clock * 2.3 - z * 0.9 + side * 2);
        this.tubes.set([side * SIDE, z, TALL * (1 + floats * wave), on], (i * 2 + (side > 0 ? 1 : 0)) * 4);
      }
    }

    for (const wall of this.glass) {
      const up = ease(wall.stop - 0.95, wall.stop - 0.35, t);
      wall.rise = (up - 1) * (wall.y + wall.h / 2 + 0.3);
      wall.light = 0.15 + 0.85 * ease(wall.stop - 0.6, wall.stop - 0.2, t);
      if (wall.screen.ready > 0) wall.screen.ready = Math.min(1, wall.screen.ready + dt * 2.5);
    }

    this.scene.draw(
      {
        ...view,
        eye,
        fov: FOV,
        tall: TALL,
        dim: 1 - ease(0.14, 0.44, Math.abs(t - Math.round(t))),
        stand,
        lit: t > THROUGH ? ease(THROUGH, THROUGH + 0.5, t) : view.lit * ease(0.1, 1.1, clock),
        tubes: this.tubes,
        walls: this.glass,
        thick: 1.1,
        silk: this.silkIs === 'off' ? 0 : 1 - ease(3.3, 3.45, t),
        show,
      },
      clock,
    );
  }
}
