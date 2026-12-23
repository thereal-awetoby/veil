/** The hall in GLSL: a dark sky with light along the horizon, a black mirror floor, rows of tubes, the star and the silk. */

const HEAD = `#version 300 es
precision highp float;
precision highp sampler2D;
`;

/** Shared by everything that reflects the hall. `uDusk` turns the light from blue to violet. */
const HALL = `
uniform float uDusk, uTall;
const float SIDE = 5.0, GAP = 4.0;

vec3 dusk(vec3 blue, vec3 violet) { return mix(blue, violet, uDusk); }

// The sky by how steeply a ray climbs, 0 at the horizon.
vec3 sky(float e) {
  e = abs(e);
  return dusk(vec3(.0005, .0011, .0050), vec3(.0013, .0006, .0050))
    + dusk(vec3(.0012, .0070, .0480), vec3(.0085, .0034, .0450)) * exp(-e * 5.0)
    + dusk(vec3(.0040, .0420, .3400), vec3(.0580, .0200, .2900)) * exp(-e * 19.)
    + dusk(vec3(.0400, .2300, 1.000), vec3(.3000, .1300, .8600)) * exp(-e * 90.)
    + dusk(vec3(.7000, 1.250, 1.900), vec3(1.450, 1.000, 1.900)) * exp(-e * 700.);
}

// What a ray from p meets on its way out: the tubes on both sides, then the sky or its mirror image.
vec3 hall(vec3 p, vec3 d, float soft) {
  float e = d.y / max(length(d.xz), 1e-3);
  vec3 c = sky(abs(e) + soft * .015) * (d.y < 0. ? .45 : 1.);
  float far = (d.x > 0. ? SIDE - p.x : -SIDE - p.x) / (abs(d.x) < 1e-3 ? 1e-3 : d.x);
  vec3 hit = p + d * far;
  float y = abs(hit.y);
  float across = abs(fract(hit.z / GAP) - .5) * GAP;
  float wide = .05 + soft * (.06 + far * .035);
  float tube = exp(-pow((GAP * .5 - across) / wide, 2.)) * smoothstep(uTall + wide, uTall - wide, y) * exp(-max(far - 6., 0.) * .035);
  c += dusk(vec3(1.7, 2.5, 3.6), vec3(2.7, 2.1, 3.6)) * tube * (.05 / wide) * 2.2 * (hit.y < 0. ? .4 : 1.);
  // A wide soft light overhead, so rounded edges always have something to catch.
  c += dusk(vec3(.55, .72, 1.05), vec3(.80, .66, 1.10)) * pow(max(d.y, 0.), 3.) * (.35 + .65 * smoothstep(.55, .95, d.y));
  return c;
}
`;

const FULL = `${HEAD}
out vec2 vAt;
void main() {
  vAt = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
  gl_Position = vec4(vAt * 2. - 1., 0., 1.);
}`;

/** Sky and floor. The floor mirrors the sky exactly, and the star and silk from `uMirror`, softened. */
const ROOM = `${HEAD}${HALL}
uniform mat4 uBack;
uniform vec3 uEye;
uniform sampler2D uMirror;
uniform float uSoft;
uniform vec4 uStand;
uniform float uSize;
in vec2 vAt;
out vec4 color;
void main() {
  vec4 a = uBack * vec4(vAt * 2. - 1., 1., 1.);
  vec3 d = normalize(a.xyz / a.w - uEye);
  float e = d.y / max(length(d.xz), 1e-3);
  vec3 c = sky(e);
  if (d.y < 0.) {
    float shine = .34 + .66 * pow(1. - min(-d.y, 1.), 4.);
    c = c * shine + dusk(vec3(.0006, .0010, .0030), vec3(.0009, .0006, .0030));
    vec4 m = vec4(0.);
    // A ring of taps, stretched upwards, smears the reflection the way brushed black glass does.
    for (int i = 0; i < 12; i++) {
      float w = float(i) * 2.399963;
      m += textureLod(uMirror, vAt + vec2(cos(w) * .007, sin(w) * .016) * sqrt(float(i) + .5) * .45, uSoft);
    }
    m /= 12.;
    // Higher parts of the star, which show lower down, mirror more faintly.
    float low = (uEye.y + d.y / min(d.z, -.05) * (uStand.z - uEye.z)) / uSize;
    m *= exp(min(low + .5, 0.) * .85);
    c = c * (1. - m.a * .9) + m.rgb * shine * .5;
  }
  color = vec4(c, 1.);
}`;

/** Tubes of light, drawn as upright strips that turn to the eye. `uDown` draws their reflections instead, softer the taller they are. */
const TUBE_V = `${HEAD}
uniform mat4 uClip;
uniform vec3 uEye;
uniform float uDown, uSharp;
layout(location = 0) in vec4 aTube; // x, z, height, light
out vec4 vAt; // across, height, light, blur of one pixel
out float vEnd;
void main() {
  float s = float(gl_VertexID & 1) * 2. - 1.;
  float high = float(gl_VertexID >> 1) * aTube.z;
  vec3 p = vec3(aTube.x, high * (1. - 2. * uDown), aTube.y);
  vec2 to = uEye.xz - p.xz;
  float far = length(to);
  float dot = far * uSharp;
  float wide = uDown > 0. ? .06 + aTube.z * .30 : .034 + dot * 1.5;
  p.xz += vec2(to.y, -to.x) / far * s * wide;
  vAt = vec4(s * wide, high, aTube.w * exp(-far * .012), dot);
  vEnd = aTube.z;
  gl_Position = uClip * vec4(p, 1.);
}`;
const TUBE_F = `${HEAD}
uniform vec3 uTint;
uniform float uDown;
in vec4 vAt;
in float vEnd;
out vec4 color;
void main() {
  float x = abs(vAt.x), light;
  if (uDown > 0.) {
    float soft = .030 + vAt.y * .075 + vAt.w;
    light = .030 / soft * exp(-x * x / (soft * soft) * 1.2) * .42 * exp(-vAt.y * .30) * smoothstep(0., 1.4, vEnd - vAt.y);
  } else light = smoothstep(.030 + vAt.w, .030 - vAt.w, x) * min(1., .030 / vAt.w);
  color = vec4(uTint * light * vAt.z, 0.);
}`;

const STAR_V = `${HEAD}
uniform mat4 uClip;
uniform vec4 uStand; // middle, turn
uniform float uApart, uFlip, uSize;
layout(location = 0) in vec3 aAt;
layout(location = 1) in vec3 aOut;
layout(location = 2) in float aHalf;
centroid out vec3 vAt, vOut;
out float vHalf;
vec3 turn(vec3 p) { float c = cos(uStand.w), s = sin(uStand.w); return vec3(p.x * c + p.z * s, p.y, p.z * c - p.x * s); }
void main() {
  vec3 own = aAt + (aHalf * 2. - 1.) * vec3(-.7071, -.7071, 0.) * uApart;
  vAt = turn(own) * uSize + uStand.xyz;
  vOut = turn(aOut);
  vHalf = aHalf;
  gl_Position = uClip * vec4(vAt.x, vAt.y * uFlip, vAt.z, 1.);
}`;
const STAR_F = `${HEAD}${HALL}
uniform vec3 uEye;
uniform float uLit, uApart;
centroid in vec3 vAt, vOut;
in float vHalf;
out vec4 color;
void main() {
  vec3 v = normalize(uEye - vAt);
  vec3 n = normalize(vOut);
  if (dot(n, v) < 0.) n = -n;
  float nv = max(dot(n, v), 0.);
  float rim = pow(1. - nv, 4.);
  vec3 silver = dusk(vec3(.80, .86, .96), vec3(.88, .82, .98));
  vec3 r = reflect(-v, n);
  // The hall is darker behind the camera, which gives the polished front its depth.
  vec3 c = hall(vAt, r, 3.) * mix(silver, vec3(1.), rim) * mix(1.35, .62, smoothstep(-.1, .8, r.z)) * (1. + .5 * rim);
  // A little colour where the surface turns away, as on polished metal.
  c += (.5 + .5 * cos(6.283 * (nv * 1.3 + vec3(.0, .33, .67) + .55))) * vec3(.10, .16, .34) * pow(1. - nv, 2.) * .55;
  // Taken apart, one half stays silver and the other lights up blue.
  float blue = vHalf * smoothstep(.02, .30, uApart);
  vec3 glow = mix(dusk(vec3(.90, .95, 1.), vec3(.97, .92, 1.)), vec3(.10, .34, 1.) * 1.5, blue);
  vec3 side = mix(dusk(vec3(.10, .24, .80), vec3(.34, .20, .82)), vec3(.02, .08, .50), blue);
  float lit = max(uLit, blue * .8);
  c = mix(c, mix(side, glow * 1.45, smoothstep(.15, .85, nv)) + c * .25, lit);
  color = vec4(c, 1.);
}`;

/** The silk: a smooth surface through the points of `Silk`, thin enough to see the star through. */
const SILK_V = `${HEAD}
uniform mat4 uClip;
uniform sampler2D uPoints, uAway;
uniform float uCount, uReach, uDepth, uFlip;
uniform vec4 uStand;
layout(location = 0) in vec2 aAt;
// Measured inside each triangle, or the outline sparkles.
centroid out vec3 vAt, vOut, vLong;
centroid out vec2 vWeave;
centroid out float vFold, vNear;
void basis(float t, out vec4 w, out vec4 d, out vec4 b) {
  float t2 = t * t, t3 = t2 * t;
  w = vec4(1. - 3. * t + 3. * t2 - t3, 4. - 6. * t2 + 3. * t3, 1. + 3. * t + 3. * t2 - 3. * t3, t3) / 6.;
  d = vec4(-1. + 2. * t - t2, -4. * t + 3. * t2, 1. + 2. * t - 3. * t2, t2) / 2.;
  b = vec4(1. - t, -2. + 3. * t, 1. - 3. * t, t);
}
void main() {
  vec2 g = aAt * (uCount - 1.);
  vec2 i = min(floor(g), uCount - 2.);
  vec2 t = g - i;
  vec4 wx, dx, bx, wy, dy, by;
  basis(t.x, wx, dx, bx);
  basis(t.y, wy, dy, by);
  vec3 p = vec3(0.), pu = vec3(0.), pv = vec3(0.), bend = vec3(0.);
  for (int y = 0; y < 4; y++) {
    vec3 r = vec3(0.), ru = vec3(0.), rb = vec3(0.);
    for (int x = 0; x < 4; x++) {
      vec3 q = texelFetch(uPoints, clamp(ivec2(i) + ivec2(x - 1, y - 1), ivec2(0), ivec2(uCount - 1.)), 0).xyz;
      r += q * wx[x];
      ru += q * dx[x];
      rb += q * bx[x];
    }
    p += r * wy[y];
    pu += ru * wy[y];
    pv += r * dy[y];
    bend += rb * wy[y] + r * by[y];
  }
  vec3 n = normalize(cross(pv, pu) + vec3(0., 1e-9, 0.));
  vAt = p;
  vOut = n;
  vLong = pu;
  vFold = dot(bend, n) * uCount * .16;
  vWeave = aAt;
  // How far this patch hangs from the star, which lights it from inside.
  vec3 w = p - uStand.xyz;
  float c = cos(uStand.w), s = sin(uStand.w);
  vec3 own = vec3(w.x * c - w.z * s, w.y, w.x * s + w.z * c);
  float side = max(textureLod(uAway, own.xy / uReach * .5 + .5, 0.).r, 0.);
  side = max(side, max(abs(own.x), abs(own.y)) - uReach + .5);
  vNear = length(vec2(side, max(abs(own.z) - uDepth, 0.)));
  gl_Position = uClip * vec4(p.x, p.y * uFlip, p.z, 1.);
}`;
const SILK_F = `${HEAD}${HALL}
uniform vec3 uEye;
uniform vec4 uStand;
uniform float uLit, uThick, uFade, uStain, uCover;
centroid in vec3 vAt, vOut, vLong;
centroid in vec2 vWeave;
centroid in float vFold, vNear;
out vec4 color;
void main() {
  vec3 v = normalize(uEye - vAt);
  vec3 n = normalize(vOut);
  float fold = vFold;
  if (dot(n, v) < 0.) { n = -n; fold = -fold; }
  float nv = clamp(dot(n, v), .06, 1.);
  vec3 dye = dusk(vec3(.40, .58, 1.), vec3(.58, .46, 1.));
  // Light from the horizon comes through from behind, and the star lights the silk from inside.
  vec3 through = dye * (sky(.03) * .50 * pow(max(-n.z * .5 + .5, 0.), 2.) + sky(.16) * 1.5);
  through += uLit * (dusk(vec3(.34, .50, .90), vec3(.52, .40, .92)) * exp(-vNear * 9.) * .42 + dusk(vec3(.07, .17, .60), vec3(.24, .12, .62)) * exp(-vNear * 2.2) * .34);
  // Light in front slides along the threads and gathers on the folds.
  vec3 along = normalize(vLong - n * dot(vLong, n));
  vec3 r = reflect(-v, normalize(n + along * .10));
  vec3 gloss = hall(vAt, r, 2.6) * (.08 + .80 * pow(1. - nv, 3.));
  vec3 top = dusk(vec3(.42, .60, 1.), vec3(.62, .50, 1.));
  gloss += top * pow(max(dot(r, normalize(vec3(-.45, .80, .40))), 0.), 14.) * .50;
  gloss += top * pow(max(dot(r, normalize(vec3(.92, .30, .25))), 0.), 18.) * .60;
  vec3 sheen = dye * pow(1. - nv, 2.4) * (sky(.05) * 1.1 + .04);
  float shade = clamp(1. + fold * .9, .20, 1.8);
  vec3 c = (through + gloss + sheen) * shade;
  float a = 1. - exp(-uThick / nv);
  float weave = .97 + .03 * sin(vWeave.x * 2400.) * sin(vWeave.y * 2400.);
  if (uStain > 0.) color = vec4(mix(vec3(1.), exp(-uThick / nv * (1.55 - dye * 1.15)), uFade), 1.);
  else color = vec4(c * a * weave, a * uCover) * uFade;
}`;

/** A wall of glass with a screen on it, or its reflection, softer the higher the part it mirrors. */
const WALL_V = `${HEAD}
uniform mat4 uClip;
uniform vec4 uPlace; // middle, turn
uniform vec2 uSpan;
uniform float uFlip, uRise;
out vec2 vOn;
out vec3 vAt, vOut;
void main() {
  vec2 at = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.;
  float margin = uFlip < 0. ? 1.12 : 1.;
  vOn = at * margin;
  vec2 p = vOn * uSpan * .5;
  float c = cos(uPlace.w), s = sin(uPlace.w);
  vAt = vec3(p.x * c, p.y, -p.x * s) + uPlace.xyz;
  vAt.y += uRise;
  vOut = vec3(s, 0., c);
  gl_Position = uClip * vec4(vAt.x, vAt.y * uFlip, vAt.z, 1.);
}`;
const WALL_F = `${HEAD}${HALL}
uniform sampler2D uScreen;
uniform vec3 uEye;
uniform vec2 uSpan;
uniform float uFlip, uLight, uReady, uRound;
in vec2 vOn;
in vec3 vAt, vOut;
out vec4 color;
// The brightness that the film curve in the final look turns into y, so a screen keeps its own colours.
vec3 unfilm(vec3 y) {
  y *= 1.08 - .26 * y;
  vec3 a = 2.51 - 2.43 * y, b = .03 - .59 * y;
  return (sqrt(b * b + .56 * y * a) - b) / (2. * a) / .92;
}
float edge(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
void main() {
  if (vAt.y < 0.) discard;
  vec2 b = uSpan * .5;
  float d = edge(vOn * b, b, uRound);
  vec2 uv = vOn * vec2(.5, -.5) + .5;
  if (uFlip < 0.) {
    float soft = vAt.y * .13 + .02;
    float size = float(textureSize(uScreen, 0).x) / uSpan.x;
    // A ring of taps, as a small copy of the screen alone would show its pixels.
    vec3 c = vec3(0.);
    for (int i = 0; i < 9; i++) {
      float w = float(i) * 2.399963;
      vec2 off = vec2(cos(w), sin(w)) * sqrt(float(i) + .3) * .30 * soft / uSpan;
      c += textureLod(uScreen, uv + off, log2(max(soft * size * .5, 1.))).rgb;
    }
    c /= 9.;
    float a = smoothstep(soft, -soft, d) / (1. + vAt.y * 1.1);
    color = vec4(c * min(1., .30 / (max(c.r, max(c.g, c.b)) + .1)) * uReady * uLight * a * .42, a * .42);
    return;
  }
  float pixel = fwidth(d);
  float a = smoothstep(pixel, -pixel, d);
  if (a <= 0.) discard;
  vec3 v = normalize(uEye - vAt), n = normalize(vOut);
  float nv = abs(dot(n, v));
  vec3 c = unfilm(texture(uScreen, uv, -.6).rgb) * uReady * uLight + dusk(vec3(.0025, .0040, .0100), vec3(.0040, .0028, .0100));
  c += hall(vAt, reflect(-v, n), .7) * (.02 + .5 * pow(1. - nv, 4.));
  // The edge of the glass catches the light, more towards the top.
  float rim = smoothstep(.030, .0, abs(d + .010));
  c += dusk(vec3(.10, .20, .52), vec3(.24, .16, .54)) * rim * (.5 + .9 * smoothstep(-1., 1., vOn.y)) * (.4 + uLight);
  color = vec4(c * a, a);
}`;

/** Halves a picture, or doubles and softens it, for the glow round bright things. */
const DOWN = `${HEAD}
uniform sampler2D uFrom;
uniform vec2 uStep;
uniform float uFirst;
in vec2 vAt;
out vec4 color;
vec3 at(float x, float y) { return min(textureLod(uFrom, vAt + vec2(x, y) * uStep, 0.).rgb, vec3(12.)); }
void main() {
  vec3 c = (at(0., 0.) * 4. + at(-1., -1.) + at(1., -1.) + at(-1., 1.) + at(1., 1.)) / 8.;
  // Only light glows. A white button on a wall does not, or its label would wash out.
  if (uFirst > 0.) c *= smoothstep(.75, 1.45, max(c.r, max(c.g, c.b)));
  color = vec4(c, 1.);
}`;
const UP = `${HEAD}
uniform sampler2D uFrom;
uniform vec2 uStep;
in vec2 vAt;
out vec4 color;
vec3 at(float x, float y) { return textureLod(uFrom, vAt + vec2(x, y) * uStep, 0.).rgb; }
void main() {
  vec3 c = at(-2., 0.) + at(2., 0.) + at(0., -2.) + at(0., 2.) + 2. * (at(-1., -1.) + at(1., -1.) + at(-1., 1.) + at(1., 1.));
  color = vec4(c / 12., 1.);
}`;

/** Light streaming out from the star, dragged from the glow. */
const RAYS = `${HEAD}
uniform sampler2D uFrom;
uniform vec2 uSun;
uniform float uAspect, uWide;
in vec2 vAt;
out vec4 color;
void main() {
  vec3 c = vec3(0.);
  vec2 to = (uSun - vAt) / 32.;
  float all = 0.;
  for (int i = 0; i < 32; i++) {
    float f = float(i);
    float w = exp(-f * .04);
    vec2 at = vAt + to * f;
    vec2 near = (at - uSun) * vec2(uAspect, 1.) / uWide;
    c += max(textureLod(uFrom, at, 0.).rgb - .25, 0.) * w * exp(-dot(near, near) * 1.6);
    all += w;
  }
  vec2 off = (vAt - uSun) * vec2(uAspect, 1.);
  color = vec4(c / all * exp(-dot(off, off) / (uWide * uWide) * .22), 1.);
}`;

const LOOK = `${HEAD}
uniform sampler2D uFrom, uGlow, uBeams;
uniform float uSeed, uBeam, uShow, uDim;
uniform vec3 uWords;
in vec2 vAt;
out vec4 color;
vec3 film(vec3 x) { return clamp((x * (2.51 * x + .03)) / (x * (2.43 * x + .59) + .14), 0., 1.); }
void main() {
  vec3 c = texture(uFrom, vAt).rgb;
  c += texture(uGlow, vAt).rgb * .066 + texture(uBeams, vAt).rgb * uBeam;
  vec2 m = vAt - .5;
  c *= 1. - dot(m, m) * .55;
  c = film(c * .92);
  c = pow(c, vec3(1. / 2.2));
  // It is darker where the words are.
  c *= mix(vec3(1.), vec3(.05, .10, .24), uDim * smoothstep(-.06, .15, dot(m * 2., uWords.xy) - uWords.z));
  // Fine noise keeps the dark blends from banding.
  vec3 q = fract(vec3(gl_FragCoord.xyx) * .1031 + uSeed);
  q += dot(q, q.yzx + 33.33);
  color = vec4((c + (fract((q.x + q.y) * q.z) - .5) / 90.) * uShow, 1.);
}`;

export const SHADERS = {
  room: [FULL, ROOM],
  tube: [TUBE_V, TUBE_F],
  star: [STAR_V, STAR_F],
  silk: [SILK_V, SILK_F],
  wall: [WALL_V, WALL_F],
  down: [FULL, DOWN],
  up: [FULL, UP],
  rays: [FULL, RAYS],
  look: [FULL, LOOK],
} as const;
