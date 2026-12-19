/*
 * Liquid glass buttons, drawn with WebGL 2 (ported from VASH's lib/glass).
 *
 * Each button is a rounded rectangle of clear glass with a convex bevel. A fragment shader works out a
 * surface normal per pixel from the bevel's slope and lights it: Fresnel on the edge, the key light at
 * the top left and the light that passed through at the bottom right, a caustic along the bottom, a
 * soft shadow underneath. Hover adds a light at the pointer; a press sends a ripple through the surface.
 * One shared WebGL 2 canvas renders every button into that button's own 2D canvas.
 *
 * In Chromium a button that sits on the page itself also bends what is behind it: a displacement map
 * from the same bevel feeds an SVG filter used as its backdrop-filter, with red, green and blue bent by
 * slightly different amounts. Buttons inside another glass surface keep the lighting without the bend.
 *
 * Without WebGL 2 nothing is attached and the buttons keep their CSS glass.
 */

export type GlassVariant = "primary" | "secondary" | "danger" | "warn";

const PAD = 12;
const RIPPLE_SECONDS = 0.9;

const VERTEX = `#version 300 es
in vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uDpr;
uniform float uPad;
uniform vec2 uSize;
uniform float uRadius;
uniform float uDark;
uniform float uVariant; // 0 primary, 1 secondary, 2 danger, 3 warn
uniform vec2 uPointer;
uniform float uHover;
uniform float uPress;
uniform vec3 uRipple;   // x, y, age in seconds; age < 0 means none
out vec4 outColor;

float box(vec2 q, vec2 b, float r) {
  vec2 d = abs(q) - b + r;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
}
vec4 over(vec4 dst, vec4 src) { return src + dst * (1.0 - src.a); }

void main() {
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uDpr - uPad;
  vec2 hs = uSize * 0.5;
  vec2 q = p - hs;
  float r = min(uRadius, min(hs.x, hs.y));
  float d = box(q, hs, r);
  float cover = clamp(0.5 - d * uDpr, 0.0, 1.0);

  float lift = 1.0 - uPress;
  float sd = box(q - vec2(0.0, 1.0 + 2.0 * lift), hs, r);
  float blur = 5.0 + 9.0 * lift;
  float shadowA = (1.0 - smoothstep(-blur * 0.4, blur, sd)) * mix(0.085, 0.45, uDark) * (0.6 + 0.4 * lift);

  // Bevel: height 1 - (1 - t)^3 across its width, steepest at the edge.
  float depth = -d;
  float bw = max(r * 0.9, 4.0);
  float t = clamp(depth / bw, 0.0, 1.0);
  float slope = 3.0 * (1.0 - t) * (1.0 - t);
  float e = 0.5;
  vec2 g = vec2(box(q + vec2(e, 0.0), hs, r) - box(q - vec2(e, 0.0), hs, r),
                box(q + vec2(0.0, e), hs, r) - box(q - vec2(0.0, e), hs, r));
  vec2 outward = length(g) > 0.0001 ? normalize(g) : vec2(0.0);
  vec2 tilt = outward * slope * 0.55;

  float glint = 0.0;
  if (uRipple.z >= 0.0) {
    vec2 rv = p - uRipple.xy;
    float rl = length(rv);
    float x = rl - uRipple.z * 240.0;
    float wave = exp(-x * x / 140.0) * exp(-uRipple.z * 4.5);
    tilt += (rl > 0.001 ? rv / rl : vec2(0.0)) * sin(x * 0.32) * wave * 0.6;
    glint = wave * 0.22;
  }
  vec3 n = normalize(vec3(tilt, 1.0));

  vec2 keyDir = normalize(vec2(-0.45, -0.8));
  vec3 L = normalize(vec3(keyDir, 0.7));
  vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
  float spec = pow(max(dot(n, H), 0.0), 80.0);
  float fres = pow(1.0 - n.z, 1.3);
  float facing = dot(n.xy, keyDir) / max(length(n.xy), 0.0001);
  float enter = max(facing, 0.0);
  float leave = max(-facing, 0.0);

  float caustic = (1.0 - smoothstep(0.0, bw * 1.4, depth)) * smoothstep(-hs.y * 0.2, hs.y, q.y);
  float sheen = (1.0 - smoothstep(0.0, uSize.y * 0.62, p.y)) * smoothstep(0.0, bw * 0.6, depth);

  float pointer = 0.0;
  if (uHover > 0.0) {
    vec2 pv = uPointer - p;
    float pd = length(pv);
    float face = pd > 0.001 ? max(dot(n.xy, pv / pd), 0.0) / max(length(n.xy), 0.0001) * fres : 0.0;
    pointer = (exp(-pd * pd / 5000.0) * 0.06 + face * exp(-pd / 90.0) * 0.6) * uHover;
  }

  float line = 1.0 - smoothstep(0.0, 1.1, depth);
  float inner = smoothstep(0.4, 1.2, depth) * (1.0 - smoothstep(1.2, 2.4, depth));

  // Primary is prominent glass: tinted graphite on a light page, white on a dark one, with a stronger edge.
  float k = uVariant < 0.5 ? 1.3 : 1.0;
  vec3 body = vec3(1.0);
  float bodyA = mix(0.12, 0.04, uDark);
  if (uVariant < 0.5) {
    body = mix(vec3(0.114, 0.114, 0.122), vec3(0.96, 0.96, 0.97), uDark);
    bodyA = 0.9;
  } else if (uVariant > 2.5) {
    body = vec3(1.0, 0.62, 0.04);
    bodyA = mix(0.13, 0.18, uDark);
  } else if (uVariant > 1.5) {
    body = vec3(1.0, 0.23, 0.19);
    bodyA = mix(0.11, 0.18, uDark);
  }
  bodyA = min(bodyA + 0.05 * uHover + 0.04 * uPress, 1.0);

  float shade = fres * (0.07 + 0.16 * leave) * mix(1.0, 0.45, uDark) * k + line * mix(0.16, 0.0, uDark) * k;
  shade *= 1.0 - 0.3 * uPress;

  float hi = fres * (enter * 0.75 + leave * 0.35) * k + spec * 0.9 + caustic * 0.22 * k
           + sheen * mix(0.1, 0.07, uDark) + inner * enter * 0.8 + pointer + glint;
  hi += line * mix(0.0, 0.32, uDark) * k;
  hi *= 1.0 - 0.3 * uPress;

  vec4 glass = vec4(body * bodyA, bodyA);
  glass = over(glass, vec4(0.0, 0.0, 0.0, clamp(shade, 0.0, 1.0)));
  float lit = clamp(hi, 0.0, 1.0);
  glass = over(glass, vec4(vec3(lit), lit));
  glass *= cover;

  vec4 shadow = vec4(0.0, 0.0, 0.0, shadowA * (1.0 - cover));
  outColor = over(shadow, glass);
}`;

const UNIFORMS = ["uRes", "uDpr", "uPad", "uSize", "uRadius", "uDark", "uVariant", "uPointer", "uHover", "uPress", "uRipple"] as const;
const VARIANT: Record<GlassVariant, number> = { primary: 0, secondary: 1, danger: 2, warn: 3 };

interface Renderer {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  at: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
}

interface Frame {
  width: number;
  height: number;
  dpr: number;
  radius: number;
  variant: GlassVariant;
  pointer: { x: number; y: number };
  hover: number;
  press: number;
  dark: boolean;
  ripple: { x: number; y: number; age: number } | null;
}

/* undefined: not tried. null: unavailable or lost. */
let renderer: Renderer | null | undefined;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn("[glass] shader:", gl.getShaderInfoLog(shader));
    return null;
  }
  return shader;
}

function createRenderer(): Renderer | null {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true });
  if (!gl) return null;
  const vs = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
  if (!vs || !fs) return null;
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindVertexArray(gl.createVertexArray());
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const a = gl.getAttribLocation(program, "a");
  gl.enableVertexAttribArray(a);
  gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    renderer = null;
    for (const s of [...surfaces]) s.detach();
  });
  const at = Object.fromEntries(UNIFORMS.map((u) => [u, gl.getUniformLocation(program, u)])) as Renderer["at"];
  return { canvas, gl, at };
}

export function glassAvailable(): boolean {
  if (typeof window === "undefined") return false;
  if (renderer === undefined) renderer = createRenderer();
  return renderer !== null;
}

function drawGlass(target: CanvasRenderingContext2D, f: Frame): boolean {
  if (!glassAvailable() || !renderer) return false;
  const { canvas, gl, at } = renderer;
  const w = target.canvas.width;
  const h = target.canvas.height;
  if (w === 0 || h === 0) return true;
  if (canvas.width < w) canvas.width = w;
  if (canvas.height < h) canvas.height = h;
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.uniform2f(at.uRes, w, h);
  gl.uniform1f(at.uDpr, f.dpr);
  gl.uniform1f(at.uPad, PAD);
  gl.uniform2f(at.uSize, f.width, f.height);
  gl.uniform1f(at.uRadius, f.radius);
  gl.uniform1f(at.uDark, f.dark ? 1 : 0);
  gl.uniform1f(at.uVariant, VARIANT[f.variant]);
  gl.uniform2f(at.uPointer, f.pointer.x, f.pointer.y);
  gl.uniform1f(at.uHover, f.hover);
  gl.uniform1f(at.uPress, f.press);
  gl.uniform3f(at.uRipple, f.ripple ? f.ripple.x : 0, f.ripple ? f.ripple.y : 0, f.ripple ? f.ripple.age : -1);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  target.clearRect(0, 0, w, h);
  target.drawImage(canvas, 0, canvas.height - h, w, h, 0, 0, w, h);
  return true;
}

/* Refraction (Chromium only): the bevel bends the backdrop through an SVG displacement filter. */
const SVG_NS = "http://www.w3.org/2000/svg";
const refracts = typeof navigator !== "undefined" && "userAgentData" in navigator && CSS.supports("backdrop-filter", "url(#a)");
const maps = new Map<string, string>();
let defs: SVGDefsElement | null = null;
let filterCount = 0;

function sdBox(x: number, y: number, hx: number, hy: number, r: number): number {
  const dx = Math.abs(x) - hx + r;
  const dy = Math.abs(y) - hy + r;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

function mapUrl(width: number, height: number, radius: number): string {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const key = `${w}x${h}r${radius}`;
  const cached = maps.get(key);
  if (cached) return cached;
  const hx = w / 2;
  const hy = h / 2;
  const r = Math.min(radius, hx, hy);
  const bw = Math.max(r * 0.9, 4);
  const px = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const x = i + 0.5 - hx;
      const y = j + 0.5 - hy;
      const t = Math.min(Math.max(-sdBox(x, y, hx, hy, r) / bw, 0), 1);
      const slope = (1 - t) * (1 - t);
      const gx = sdBox(x + 0.5, y, hx, hy, r) - sdBox(x - 0.5, y, hx, hy, r);
      const gy = sdBox(x, y + 0.5, hx, hy, r) - sdBox(x, y - 0.5, hx, hy, r);
      const len = Math.hypot(gx, gy) || 1;
      const o = (j * w + i) * 4;
      px[o] = Math.round(128 - (gx / len) * slope * 127);
      px[o + 1] = Math.round(128 - (gy / len) * slope * 127);
      px[o + 2] = 128;
      px[o + 3] = 255;
    }
  }
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.getContext("2d")?.putImageData(new ImageData(px, w, h), 0, 0);
  const url = c.toDataURL("image/png");
  maps.set(key, url);
  return url;
}

function svgEl(name: string, attrs: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function ensureDefs(): SVGDefsElement {
  if (defs && defs.isConnected) return defs;
  const svg = svgEl("svg", { "aria-hidden": "true", width: 0, height: 0 }) as SVGSVGElement;
  svg.style.position = "absolute";
  svg.style.pointerEvents = "none";
  defs = svgEl("defs", {}) as SVGDefsElement;
  svg.append(defs);
  document.body.append(svg);
  return defs;
}

function channel(scale: number, keep: number, result: string): SVGElement[] {
  const rows = [0, 1, 2].map((c) => (c === keep ? [0, 1, 2, 3, 4].map((i) => (i === c ? 1 : 0)) : [0, 0, 0, 0, 0]));
  return [
    svgEl("feDisplacementMap", { in: "SourceGraphic", in2: "map", scale, xChannelSelector: "R", yChannelSelector: "G", result: `${result}d` }),
    svgEl("feColorMatrix", { in: `${result}d`, type: "matrix", values: [...rows.flat(), 0, 0, 0, 1, 0].join(" "), result }),
  ];
}

function createRefraction(host: HTMLElement) {
  const id = `anchor-glass-${++filterCount}`;
  let filter: SVGElement | null = null;
  return {
    apply(width: number, height: number, radius: number) {
      if (width < 1 || height < 1) return;
      filter?.remove();
      const s = Math.min(Math.max(height * 0.42, 12), 26);
      filter = svgEl("filter", { id, x: 0, y: 0, width, height, filterUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" });
      filter.append(
        svgEl("feImage", { href: mapUrl(width, height, radius), x: 0, y: 0, width, height, preserveAspectRatio: "none", result: "map" }),
        ...channel(s, 0, "r"),
        ...channel(s * 0.92, 1, "g"),
        ...channel(s * 0.84, 2, "b"),
        svgEl("feComposite", { in: "r", in2: "g", operator: "arithmetic", k2: 1, k3: 1, result: "rg" }),
        svgEl("feComposite", { in: "rg", in2: "b", operator: "arithmetic", k2: 1, k3: 1, result: "rgb" }),
        svgEl("feColorMatrix", { in: "rgb", type: "saturate", values: 1.25 }),
      );
      ensureDefs().append(filter);
      host.style.backdropFilter = `url(#${id})`;
    },
    remove() {
      filter?.remove();
      filter = null;
      host.style.backdropFilter = "";
    },
  };
}

/* Surfaces: one per button. */
interface Surface {
  draw(now: number): void;
  step(now: number): boolean;
  detach(): void;
}

const surfaces = new Set<Surface>();
const animating = new Set<Surface>();
let raf = 0;
let themeWatch: MutationObserver | null = null;
const isDark = () => document.documentElement.getAttribute("data-theme") === "dark";

function loop(now: number) {
  raf = 0;
  for (const s of animating) {
    if (!s.step(now)) animating.delete(s);
    s.draw(now);
  }
  if (animating.size) raf = requestAnimationFrame(loop);
}

function animate(s: Surface) {
  animating.add(s);
  if (!raf) raf = requestAnimationFrame(loop);
}

/** Draws glass into `canvas` behind `host` and keeps it in step with hover, press, size and theme. */
export function attachGlass(host: HTMLElement, canvas: HTMLCanvasElement, variant: GlassVariant): () => void {
  if (!glassAvailable()) return () => {};
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};
  if (!themeWatch) {
    // Redraw every surface when the theme flips.
    themeWatch = new MutationObserver(() => {
      const now = performance.now();
      for (const s of surfaces) s.draw(now);
    });
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  const radius = parseFloat(getComputedStyle(host).borderTopLeftRadius) || 10;
  const refraction = refracts && !host.closest(".glass") ? createRefraction(host) : null;
  const pointer = { x: 0, y: 0 };
  let width = 0;
  let height = 0;
  let dpr = 1;
  let hover = 0;
  let hoverTo = 0;
  let press = 0;
  let pressTo = 0;
  let last = performance.now();
  let ripple: { x: number; y: number; start: number } | null = null;
  const disabled = () => host.matches(":disabled");

  const surface: Surface = {
    draw(now) {
      const age = ripple ? (now - ripple.start) / 1000 : 0;
      const ok = drawGlass(ctx, {
        width, height, dpr, radius, variant, pointer, hover, press,
        dark: isDark(),
        ripple: ripple && age < RIPPLE_SECONDS ? { x: ripple.x, y: ripple.y, age } : null,
      });
      if (!ok) surface.detach();
    },
    step(now) {
      const dt = Math.min(now - last, 64);
      last = now;
      hover = calm.matches ? hoverTo : hoverTo + (hover - hoverTo) * Math.exp(-dt / 70);
      press = calm.matches ? pressTo : pressTo + (press - pressTo) * Math.exp(-dt / 35);
      if (Math.abs(hover - hoverTo) < 0.005) hover = hoverTo;
      if (Math.abs(press - pressTo) < 0.005) press = pressTo;
      if (ripple && (now - ripple.start) / 1000 >= RIPPLE_SECONDS) ripple = null;
      return hover !== hoverTo || press !== pressTo || ripple !== null;
    },
    detach() {
      resize.disconnect();
      for (const [type, fn] of listeners) host.removeEventListener(type, fn as EventListener);
      refraction?.remove();
      host.classList.remove("glass-webgl");
      surfaces.delete(surface);
      animating.delete(surface);
    },
  };

  function measure() {
    width = host.offsetWidth;
    height = host.offsetHeight;
    if (!width || !height) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.style.width = `${width + PAD * 2}px`;
    canvas.style.height = `${height + PAD * 2}px`;
    canvas.width = Math.round((width + PAD * 2) * dpr);
    canvas.height = Math.round((height + PAD * 2) * dpr);
    refraction?.apply(width, height, radius);
    surface.draw(performance.now());
    host.classList.add("glass-webgl");
  }

  function locate(e: PointerEvent) {
    const r = host.getBoundingClientRect();
    pointer.x = ((e.clientX - r.left) * width) / (r.width || 1);
    pointer.y = ((e.clientY - r.top) * height) / (r.height || 1);
  }
  const kick = () => {
    last = performance.now();
    animate(surface);
  };

  const listeners: [string, (e: PointerEvent) => void][] = [
    ["pointerenter", (e) => { if (e.pointerType !== "mouse" || disabled()) return; locate(e); hoverTo = 1; kick(); }],
    ["pointermove", (e) => { if (e.pointerType !== "mouse" || hoverTo === 0) return; locate(e); animate(surface); }],
    ["pointerleave", () => { hoverTo = 0; pressTo = 0; kick(); }],
    ["pointerdown", (e) => {
      if (disabled()) return;
      locate(e);
      pressTo = 1;
      if (!calm.matches) ripple = { x: pointer.x, y: pointer.y, start: performance.now() };
      kick();
    }],
    ["pointerup", () => { pressTo = 0; kick(); }],
    ["pointercancel", () => { pressTo = 0; kick(); }],
  ];
  for (const [type, fn] of listeners) host.addEventListener(type, fn as EventListener);

  const resize = new ResizeObserver(measure);
  resize.observe(host);
  surfaces.add(surface);
  return () => surface.detach();
}
