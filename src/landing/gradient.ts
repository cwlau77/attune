/** The hero band: a slow domain-warped colour field in WebGL2. The noise and warp follow
 *  React Bits' Grainient (ported by hand, no React). Renders at reduced resolution, pauses
 *  off-screen, and draws a single still frame under reduced motion. If WebGL2 is missing
 *  the band's CSS gradient shows instead. */
const VERT = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uTime;
out vec4 o;

vec2 hash2(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.103, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.xx + q.yz) * q.zy) * 2.0 - 1.0;
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = dot(hash2(i), f);
  float b = dot(hash2(i + vec2(1, 0)), f - vec2(1, 0));
  float c = dot(hash2(i + vec2(0, 1)), f - vec2(0, 1));
  float d = dot(hash2(i + vec2(1, 1)), f - vec2(1, 1));
  return 0.5 + 0.5 * mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = uv * vec2(uRes.x / uRes.y, 1.0) * 1.3;
  float t = uTime * 0.07;
  vec2 w1 = vec2(noise(p * 0.9 + vec2(t, -t * 0.7)), noise(p * 0.9 + vec2(4.1, 1.7) - t));
  vec2 w2 = vec2(noise(p * 1.6 + w1 * 1.8 + t * 0.6), noise(p * 1.6 + w1 * 1.8 + vec2(6.4, 2.2) - t * 0.5));
  vec2 q = uv + (w1 - 0.5) * 0.5 + (w2 - 0.5) * 0.35;
  float v = clamp(dot(q, normalize(vec2(1.0, 0.55))) * 0.95, 0.0, 1.0);

  vec3 c0 = vec3(0.49, 0.80, 1.00);   // sky
  vec3 c1 = vec3(0.45, 0.36, 1.00);   // indigo
  vec3 c2 = vec3(1.00, 0.42, 0.62);   // rose
  vec3 c3 = vec3(1.00, 0.74, 0.36);   // amber
  vec3 col = mix(c0, c1, smoothstep(0.05, 0.4, v));
  col = mix(col, c2, smoothstep(0.38, 0.68, v));
  col = mix(col, c3, smoothstep(0.66, 0.98, v));
  col += 0.05 * sin(6.2831 * (v * 1.5 - t * 0.8));
  o = vec4(col, 1.0);
}`;

export function mountGradient(canvas: HTMLCanvasElement, still: boolean): void {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "low-power" });
  if (!gl) {
    canvas.remove();
    return;
  }
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
    return s;
  };
  const prog = gl.createProgram()!;
  try {
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
  } catch (e) {
    console.warn("[attune] hero gradient off:", e);
    canvas.remove();
    return;
  }
  gl.useProgram(prog);
  gl.bindVertexArray(gl.createVertexArray());
  const uRes = gl.getUniformLocation(prog, "uRes");
  const uTime = gl.getUniformLocation(prog, "uTime");

  // Half resolution: the field is soft, so the saving is invisible.
  const resize = () => {
    const s = 0.5 * Math.min(devicePixelRatio, 2);
    canvas.width = Math.max(1, Math.round(canvas.clientWidth * s));
    canvas.height = Math.max(1, Math.round(canvas.clientHeight * s));
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(uRes, canvas.width, canvas.height);
  };
  const render = (ms: number) => {
    gl.uniform1f(uTime, 12 + ms / 1000);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  resize();
  new ResizeObserver(() => {
    resize();
    if (still) render(0);
  }).observe(canvas);
  if (still) {
    render(0);
    return;
  }

  let visible = true;
  new IntersectionObserver(([e]) => (visible = e.isIntersecting)).observe(canvas);
  const loop = (ms: number) => {
    requestAnimationFrame(loop);
    if (visible && !document.hidden) render(ms);
  };
  requestAnimationFrame(loop);
}
