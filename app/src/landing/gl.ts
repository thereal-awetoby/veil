/** The little of WebGL that the landing page needs. */

export type Program = { id: WebGLProgram; at: Record<string, WebGLUniformLocation | null> };
export type Target = { width: number; height: number; texture: WebGLTexture; frame: WebGLFramebuffer };

export function program(gl: WebGL2RenderingContext, [vertex, fragment]: readonly [string, string]): Program {
  const id = gl.createProgram();
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(kind)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(id, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(id);
  return { id, at: {} };
}

/** Throws with the driver's words when a program did not build. Asking waits for the driver, so ask once, after starting them all. */
export function finish(gl: WebGL2RenderingContext, p: Program) {
  if (!gl.getProgramParameter(p.id, gl.LINK_STATUS)) {
    const logs = (gl.getAttachedShaders(p.id) ?? []).map((s) => gl.getShaderInfoLog(s));
    throw new Error([gl.getProgramInfoLog(p.id), ...logs].filter(Boolean).join('\n'));
  }
  const count = gl.getProgramParameter(p.id, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < count; i++) {
    const name = gl.getActiveUniform(p.id, i)!.name;
    p.at[name] = gl.getUniformLocation(p.id, name);
  }
}

/** Sets uniforms by name. Arrays go by their length; a number is one float. Textures are given as unit numbers with `samplers`. */
export function set(gl: WebGL2RenderingContext, p: Program, values: Record<string, number | readonly number[] | Float32Array>) {
  for (const name in values) {
    const where = p.at[name];
    if (!where) continue;
    const v = values[name];
    if (typeof v === 'number') gl.uniform1f(where, v);
    else if (v.length === 2) gl.uniform2fv(where, v);
    else if (v.length === 3) gl.uniform3fv(where, v);
    else if (v.length === 4) gl.uniform4fv(where, v);
    else gl.uniformMatrix4fv(where, false, v);
  }
}

export function samplers(gl: WebGL2RenderingContext, p: Program, textures: Record<string, WebGLTexture>) {
  let unit = 0;
  for (const name in textures) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, textures[name]);
    gl.uniform1i(p.at[name] ?? null, unit++);
  }
}

export function texture(gl: WebGL2RenderingContext, filter: number, small = filter): WebGLTexture {
  const id = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, id);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, small);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return id;
}

/** Column-major 4x4 matrices, as WebGL takes them. */
export type Mat4 = Float32Array;

export function times(a: Mat4, b: Mat4): Mat4 {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[r + 4] * b[c * 4 + 1] + a[r + 8] * b[c * 4 + 2] + a[r + 12] * b[c * 4 + 3];
    }
  }
  return o;
}

/** `shift` slides the picture across the screen, in halves of its width and height, without turning the eye. */
export function lens(fov: number, aspect: number, near: number, far: number, shift: readonly [number, number]): Mat4 {
  const f = 1 / Math.tan(fov / 2);
  // prettier-ignore
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    -shift[0], -shift[1], (far + near) / (near - far), -1,
    0, 0, (2 * far * near) / (near - far), 0,
  ]);
}

export function look(eye: readonly number[], at: readonly number[], roll = 0): Mat4 {
  const unit = (x: number, y: number, z: number) => {
    const l = Math.hypot(x, y, z) || 1;
    return [x / l, y / l, z / l];
  };
  const back = unit(eye[0] - at[0], eye[1] - at[1], eye[2] - at[2]);
  const up = [Math.sin(roll), Math.cos(roll), 0];
  const right = unit(up[1] * back[2] - up[2] * back[1], up[2] * back[0] - up[0] * back[2], up[0] * back[1] - up[1] * back[0]);
  const top = [back[1] * right[2] - back[2] * right[1], back[2] * right[0] - back[0] * right[2], back[0] * right[1] - back[1] * right[0]];
  const move = (v: number[]) => -(v[0] * eye[0] + v[1] * eye[1] + v[2] * eye[2]);
  // prettier-ignore
  return new Float32Array([
    right[0], top[0], back[0], 0,
    right[1], top[1], back[1], 0,
    right[2], top[2], back[2], 0,
    move(right), move(top), move(back), 1,
  ]);
}

export function invert(m: Mat4): Mat4 {
  const o = new Float32Array(16);
  const s = [
    m[0] * m[5] - m[1] * m[4], m[0] * m[6] - m[2] * m[4], m[0] * m[7] - m[3] * m[4],
    m[1] * m[6] - m[2] * m[5], m[1] * m[7] - m[3] * m[5], m[2] * m[7] - m[3] * m[6],
  ];
  const c = [
    m[8] * m[13] - m[9] * m[12], m[8] * m[14] - m[10] * m[12], m[8] * m[15] - m[11] * m[12],
    m[9] * m[14] - m[10] * m[13], m[9] * m[15] - m[11] * m[13], m[10] * m[15] - m[11] * m[14],
  ];
  const d = 1 / (s[0] * c[5] - s[1] * c[4] + s[2] * c[3] + s[3] * c[2] - s[4] * c[1] + s[5] * c[0]);
  o[0] = (m[5] * c[5] - m[6] * c[4] + m[7] * c[3]) * d;
  o[1] = (m[2] * c[4] - m[1] * c[5] - m[3] * c[3]) * d;
  o[2] = (m[13] * s[5] - m[14] * s[4] + m[15] * s[3]) * d;
  o[3] = (m[10] * s[4] - m[9] * s[5] - m[11] * s[3]) * d;
  o[4] = (m[6] * c[2] - m[4] * c[5] - m[7] * c[1]) * d;
  o[5] = (m[0] * c[5] - m[2] * c[2] + m[3] * c[1]) * d;
  o[6] = (m[14] * s[2] - m[12] * s[5] - m[15] * s[1]) * d;
  o[7] = (m[8] * s[5] - m[10] * s[2] + m[11] * s[1]) * d;
  o[8] = (m[4] * c[4] - m[5] * c[2] + m[7] * c[0]) * d;
  o[9] = (m[1] * c[2] - m[0] * c[4] - m[3] * c[0]) * d;
  o[10] = (m[12] * s[4] - m[13] * s[2] + m[15] * s[0]) * d;
  o[11] = (m[9] * s[2] - m[8] * s[4] - m[11] * s[0]) * d;
  o[12] = (m[5] * c[1] - m[4] * c[3] - m[6] * c[0]) * d;
  o[13] = (m[0] * c[3] - m[1] * c[1] + m[2] * c[0]) * d;
  o[14] = (m[13] * s[1] - m[12] * s[3] - m[14] * s[0]) * d;
  o[15] = (m[8] * s[3] - m[9] * s[1] + m[10] * s[0]) * d;
  return o;
}
