import { type Mat4, type Program, type Target, finish, invert, lens, look, program, samplers, set, texture, times } from './gl';
import { SHADERS } from './shaders';
import type { Silk, Stand } from './silk';
import { DEPTH, GRID, REACH, starDistance, starMesh } from './star';

/** Everything about one frame that can change. */
export type Shot = {
  eye: readonly number[];
  at: readonly number[];
  /** Height of the view, in radians. */
  fov: number;
  /** Where the middle of the view lands on the screen, -1 to 1 each way. */
  shift: readonly [number, number];
  /** Which way the words are and where they start, and how much darker it is there. */
  words: readonly number[];
  dim: number;
  stand: Stand & { size: number };
  /** How far apart the star's halves are, and how much it shines rather than reflects. */
  apart: number;
  lit: number;
  /** 0 is blue, 1 is violet. */
  dusk: number;
  /** x, z, height and light of each tube. */
  tubes: Float32Array;
  tall: number;
  walls: Glass[];
  /** How dense the silk is, and how much of it shows. */
  thick: number;
  silk: number;
  /** Fades the picture up from black. */
  show: number;
};

/** A wall as it stands now: where, how big, how far below its place, how bright, and the screen on it once it is loaded. */
export type Glass = { x: number; y: number; z: number; w: number; h: number; turn: number; rise: number; light: number; screen: Screen };
export type Screen = { texture: WebGLTexture; ready: number };

/** Points along each side of the drawn silk, which is smoother than the simulated one. */
const FINE = 150;

/** Draws the hall. Throws when the browser or the card cannot. */
export class Scene {
  private readonly gl: WebGL2RenderingContext;
  private readonly programs = {} as Record<keyof typeof SHADERS, Program>;
  private readonly star: { array: WebGLVertexArrayObject; count: number };
  private readonly sheet: { array: WebGLVertexArrayObject; count: number };
  private readonly tubes: { array: WebGLVertexArrayObject; buffer: WebGLBuffer };
  private readonly empty: WebGLVertexArrayObject;
  private readonly points: WebGLTexture;
  private readonly away: WebGLTexture;
  private counted = 0;
  private readonly canvas: HTMLCanvasElement;
  private width = 0;
  private height = 0;
  private samples = 0;
  private drawn: { frame: WebGLFramebuffer; color: WebGLRenderbuffer; depth: WebGLRenderbuffer } | null = null;
  private flat: Target | null = null;
  private mirror: (Target & { depth: WebGLRenderbuffer }) | null = null;
  private glow: Target[] = [];
  private beams: Target | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('No WebGL 2');
    this.gl = gl;
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('No bright colours');
    const most = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES) as Int32Array | null;
    this.samples = Math.min(4, most?.[0] ?? 0);

    const names = Object.keys(SHADERS) as (keyof typeof SHADERS)[];
    for (const name of names) this.programs[name] = program(gl, SHADERS[name]);
    for (const name of names) finish(gl, this.programs[name]);

    const mesh = starMesh();
    this.star = { array: this.array(mesh.vertices, mesh.indices, [3, 3, 1]), count: mesh.indices.length };
    const uv = new Float32Array(FINE * FINE * 2);
    const cells = new Uint16Array((FINE - 1) * (FINE - 1) * 6);
    for (let y = 0, i = 0, c = 0; y < FINE; y++) {
      for (let x = 0; x < FINE; x++, i++) {
        uv[i * 2] = x / (FINE - 1);
        uv[i * 2 + 1] = y / (FINE - 1);
        if (x < FINE - 1 && y < FINE - 1) {
          cells.set([i, i + 1, i + FINE, i + FINE, i + 1, i + FINE + 1], c);
          c += 6;
        }
      }
    }
    this.sheet = { array: this.array(uv, cells, [2]), count: cells.length };
    this.empty = gl.createVertexArray();

    const buffer = gl.createBuffer();
    const array = gl.createVertexArray();
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 1);
    this.tubes = { array, buffer };

    this.points = texture(gl, gl.NEAREST);
    this.away = texture(gl, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, GRID, GRID, 0, gl.RED, gl.FLOAT, starDistance());
    gl.bindVertexArray(null);
  }

  private array(vertices: Float32Array, indices: Uint16Array, parts: number[]) {
    const { gl } = this;
    const array = gl.createVertexArray();
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    const stride = parts.reduce((a, b) => a + b) * 4;
    let offset = 0;
    parts.forEach((size, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride, offset);
      offset += size * 4;
    });
    return array;
  }

  private target(width: number, height: number, mips = false): Target {
    const { gl } = this;
    const id = texture(gl, gl.LINEAR, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texStorage2D(gl.TEXTURE_2D, mips ? Math.floor(Math.log2(Math.max(width, height))) + 1 : 1, gl.RGBA16F, width, height);
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, id, 0);
    return { width, height, texture: id, frame };
  }

  /** Sets how many pixels to draw. The canvas stretches to its place on the page. */
  resize(width: number, height: number) {
    if (width === this.width && height === this.height) return;
    const { gl, canvas } = this;
    this.free();
    this.width = canvas.width = width;
    this.height = canvas.height = height;

    const store = (format: number) => {
      const id = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, id);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, format, width, height);
      return id;
    };
    const frame = gl.createFramebuffer();
    const color = store(gl.RGBA16F);
    const depth = store(gl.DEPTH_COMPONENT24);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('No place to draw');
    this.drawn = { frame, color, depth };
    this.flat = this.target(width, height);

    const w = Math.max(2, width >> 2);
    const h = Math.max(2, height >> 2);
    const mirror = this.target(w, h, true);
    const low = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, low);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, low);
    this.mirror = { ...mirror, depth: low };

    for (let i = 1, gw = width >> 1, gh = height >> 1; i <= 6 && Math.min(gw, gh) > 6; i++, gw >>= 1, gh >>= 1) this.glow.push(this.target(gw, gh));
    this.beams = this.target(w, h);
  }

  private free() {
    const { gl, drawn, flat, mirror, glow, beams } = this;
    if (drawn) {
      gl.deleteFramebuffer(drawn.frame);
      gl.deleteRenderbuffer(drawn.color);
      gl.deleteRenderbuffer(drawn.depth);
    }
    if (mirror) gl.deleteRenderbuffer(mirror.depth);
    for (const t of [flat, mirror, beams, ...glow]) {
      if (!t) continue;
      gl.deleteTexture(t.texture);
      gl.deleteFramebuffer(t.frame);
    }
    this.glow = [];
  }

  /** A place for a picture. It draws as dark glass until the picture is there. */
  screen(): Screen {
    const { gl } = this;
    const id = texture(gl, gl.LINEAR, gl.LINEAR_MIPMAP_LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    gl.generateMipmap(gl.TEXTURE_2D);
    const sharp = gl.getExtension('EXT_texture_filter_anisotropic');
    if (sharp) gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    return { texture: id, ready: 0 };
  }

  fill(screen: Screen, picture: HTMLImageElement | ImageBitmap) {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, screen.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  /** Hands the silk's points to the card. */
  load(silk: Silk) {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.points);
    if (this.counted !== silk.n) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, silk.n, silk.n, 0, gl.RGBA, gl.FLOAT, silk.points);
    else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, silk.n, silk.n, gl.RGBA, gl.FLOAT, silk.points);
    this.counted = silk.n;
  }

  private use(name: keyof typeof SHADERS, values: Parameters<typeof set>[2], textures: Record<string, WebGLTexture> = {}) {
    const p = this.programs[name];
    this.gl.useProgram(p.id);
    set(this.gl, p, values);
    samplers(this.gl, p, textures);
  }

  private pass(target: Target | null) {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target?.frame ?? null);
    gl.viewport(0, 0, target?.width ?? this.width, target?.height ?? this.height);
    gl.bindVertexArray(this.empty);
  }

  /** The star and the silk over it, upright or upside down for the floor. */
  private subject(shot: Shot, clip: Mat4, flip: 1 | -1) {
    const { gl } = this;
    const { stand } = shot;
    const both = {
      uClip: clip,
      uEye: shot.eye,
      uDusk: shot.dusk,
      uTall: shot.tall,
      uStand: [stand.x, stand.y, stand.z, stand.turn],
      uFlip: flip,
      uLit: shot.lit,
    };
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    this.use('star', { ...both, uApart: shot.apart, uSize: stand.size });
    gl.bindVertexArray(this.star.array);
    gl.drawElements(gl.TRIANGLES, this.star.count, gl.UNSIGNED_SHORT, 0);
    return both;
  }

  private cloth(shot: Shot, both: ReturnType<Scene['subject']>, layers: boolean) {
    if (shot.silk <= 0 || !this.counted) return;
    const { gl } = this;
    const values = { ...both, uCount: this.counted, uReach: REACH, uDepth: DEPTH, uFade: shot.silk, uThick: shot.thick, uStain: 0, uCover: 1 };
    const textures = { uPoints: this.points, uAway: this.away };
    const draw = (over: Record<string, number>) => {
      this.use('silk', { ...values, ...over }, textures);
      gl.drawElements(gl.TRIANGLES, this.sheet.count, gl.UNSIGNED_SHORT, 0);
    };
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.sheet.array);
    if (layers) {
      // The folds behind first, faintly and in any order. Then only the nearest one: it dyes what shows through it, and gives its own light.
      gl.depthMask(false);
      draw({ uFade: shot.silk * 0.4 });
      gl.depthMask(true);
      gl.colorMask(false, false, false, false);
      draw({});
      gl.colorMask(true, true, true, true);
      gl.depthFunc(gl.LEQUAL);
      gl.blendFunc(gl.ZERO, gl.SRC_COLOR);
      draw({ uStain: 1 });
      gl.blendFunc(gl.ONE, gl.ONE);
      draw({ uCover: 0 });
    } else draw({});
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  private glass(shot: Shot, clip: Mat4, flip: 1 | -1) {
    if (!shot.walls.length) return;
    const { gl } = this;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (flip > 0) gl.enable(gl.DEPTH_TEST);
    else gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(this.empty);
    // Far ones first, so the soft edges of near ones lie over them.
    for (const wall of [...shot.walls].sort((a, b) => a.z - b.z)) {
      if (wall.z > shot.eye[2] + 1 || wall.rise < -wall.y - wall.h / 2) continue;
      this.use(
        'wall',
        {
          uClip: clip,
          uEye: shot.eye,
          uDusk: shot.dusk,
          uTall: shot.tall,
          uPlace: [wall.x, wall.y, wall.z, wall.turn],
          uSpan: [wall.w, wall.h],
          uFlip: flip,
          uRise: wall.rise,
          uLight: wall.light,
          uReady: wall.screen.ready,
          uRound: Math.min(wall.w, wall.h) * 0.05,
        },
        { uScreen: wall.screen.texture },
      );
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.disable(gl.BLEND);
  }

  draw(shot: Shot, time: number) {
    const { gl, drawn, flat, mirror, beams, glow, width, height } = this;
    if (!drawn || !flat || !mirror || !beams) return;
    const view = look(shot.eye, shot.at);
    const clip = times(lens(shot.fov, width / height, 0.1, 400, shot.shift), view);

    gl.bindFramebuffer(gl.FRAMEBUFFER, mirror.frame);
    gl.viewport(0, 0, mirror.width, mirror.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.cloth(shot, this.subject(shot, clip, -1), false);
    gl.bindTexture(gl.TEXTURE_2D, mirror.texture);
    gl.generateMipmap(gl.TEXTURE_2D);

    gl.bindFramebuffer(gl.FRAMEBUFFER, drawn.frame);
    gl.viewport(0, 0, width, height);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.empty);
    const { x, y, z, turn, size } = shot.stand;
    this.use(
      'room',
      { uBack: invert(clip), uEye: shot.eye, uDusk: shot.dusk, uSoft: Math.log2(height / 260), uStand: [x, y, z, turn], uSize: size },
      { uMirror: mirror.texture },
    );
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    this.glass(shot, clip, -1);
    const both = this.subject(shot, clip, 1);
    this.glass(shot, clip, 1);

    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(this.tubes.array);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.tubes.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, shot.tubes, gl.DYNAMIC_DRAW);
    const d = shot.dusk;
    const tint = [1.9 + 1.2 * d, 2.9 - 0.6 * d, 4.6];
    for (const down of [1, 0]) {
      this.use('tube', { uClip: clip, uEye: shot.eye, uDown: down, uSharp: (Math.tan(shot.fov / 2) * 1.5) / height, uTint: tint });
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, shot.tubes.length / 4);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    this.cloth(shot, both, true);

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, drawn.frame);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, flat.frame);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    // Phones can then skip writing the big picture back to memory.
    gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
    gl.disable(gl.DEPTH_TEST);

    let from = flat;
    for (const to of glow) {
      this.pass(to);
      this.use('down', { uStep: [0.5 / from.width, 0.5 / from.height], uFirst: from === flat ? 1 : 0 }, { uFrom: from.texture });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      from = to;
    }
    // Where the star's middle is on the screen, for the light that streams out of it.
    const w = clip[3] * x + clip[7] * y + clip[11] * z + clip[15];
    const sun = [((clip[0] * x + clip[4] * y + clip[8] * z + clip[12]) / w) * 0.5 + 0.5, ((clip[1] * x + clip[5] * y + clip[9] * z + clip[13]) / w) * 0.5 + 0.5];
    this.pass(beams);
    const wide = size / (Math.max(w, 0.1) * Math.tan(shot.fov / 2) * 2);
    this.use('rays', { uSun: sun, uAspect: width / height, uWide: Math.min(wide, 0.6) }, { uFrom: glow[1].texture });
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = glow.length - 1; i > 0; i--) {
      this.pass(glow[i - 1]);
      this.use('up', { uStep: [0.5 / glow[i].width, 0.5 / glow[i].height] }, { uFrom: glow[i].texture });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.BLEND);

    this.pass(null);
    this.use(
      'look',
      { uSeed: (time * 7.13) % 1, uBeam: w > 0 ? (size > 1 ? 0.16 : 0.3) * shot.lit : 0, uShow: shot.show, uWords: shot.words, uDim: shot.dim },
      { uFrom: flat.texture, uGlow: glow[0].texture, uBeams: beams.texture },
    );
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
