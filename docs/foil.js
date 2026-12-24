// Draws foil. One shared WebGL context paints each card's art into that card's own 2D
// canvas, because browsers only allow a page a handful of live contexts.
//
// It is an extra, never a requirement: without real graphics hardware, or if anything goes
// wrong, the CSS foil in app.css is what you see. Nothing draws unless a light moved.

import { el, reducedMotion } from "./ui.js";
import { REST, pointerLight, nextQuality } from "./light.js";
import { VERTEX, FRAGMENT } from "./shader.js";
                                        

export const foilReady = () => ready;

const FOILS = ["holo", "gold", "chrome", "aurora", "cracked", "galaxy", "refractor"];
const TEXTURES = ["cosmos", "waves", "rays", "pin", "ichimatsu", "lattice", "dots"];
const SHARP = [1, 0.7, 0.5, 0.5];   // canvas scale at each quality step; the last also halves the rate
const BIGGEST = 700;                // px: the flood across the screen needn't be sharper than this

            
                                                                              
                                                                                       
                                                       
  
const arts = new WeakMap                  ();
const seen = new Set     ();        // on screen, or nearly

let gl                                = null;
let at                                              = {};
let ready = false, quality = 0, skip = false;
let recent           = [];

// ── starting up ─────────────────────────────────────────────────
/** Compile while nobody is waiting. The CSS foil shows until this is done. */
export function startFoil(then            ) {
  onReady = () => { onReady = null; then(); };
  const glass = document.createElement("canvas");
  // Software WebGL would draw this far slower than the CSS foil does, so decline it.
  gl = glass.getContext("webgl2", { alpha: false, antialias: false, depth: false, failIfMajorPerformanceCaveat: true });
  // Some browsers hand out a software renderer despite that flag. It does say so by name.
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  const name = gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : "software";
  if (!gl || /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name)) return;
  glass.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();             // ask for it back
    ready = false;
    document.querySelectorAll(".art.lit").forEach(a => a.classList.remove("lit"));
  });
  glass.addEventListener("webglcontextrestored", compile);
  compile();
}

function compile() {
  const g = gl , program = g.createProgram() ;
  for (const [type, source] of [[g.VERTEX_SHADER, VERTEX], [g.FRAGMENT_SHADER, FRAGMENT]]         ) {
    const s = g.createShader(type) ;
    g.shaderSource(s, source); g.compileShader(s); g.attachShader(program, s);
  }
  g.linkProgram(program);
  const later = g.getExtension("KHR_parallel_shader_compile");
  const wait = () => {
    if (g.isContextLost()) return;
    // asking for the result early would block until the driver is done
    if (later && !g.getProgramParameter(program, later.COMPLETION_STATUS_KHR)) return void setTimeout(wait, 60);
    if (!g.getProgramParameter(program, g.LINK_STATUS)) return console.warn("foil shader unavailable", g.getProgramInfoLog(program));
    g.useProgram(program);
    at = Object.fromEntries(["uSize", "uTilt", "uLamp", "uCat", "uFoil", "uTex", "uSeed"].map(n => [n, g.getUniformLocation(program, n)]));
    swapIn();
  };
  wait();
}

/** Trade the CSS foil for the real one, but not under a card that is moving. */
function swapIn() {
  if (document.querySelector(".flyer, .flood.go")) return void setTimeout(swapIn, 250);
  ready = true;
  for (const a of seen) paint(a);
  onReady?.();
}
let onReady                      = null;

// ── knowing the cards ───────────────────────────────────────────
const watcher = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    const a = arts.get(target               ) ;
    if (isIntersecting) { seen.add(a); a.wide = 0; if (ready) paint(a); }
    else {
      seen.delete(a);
      if (!a.node.isConnected) watcher.unobserve(a.node);
    }
  }
}, { rootMargin: "80px" });
let resizing = 0;
addEventListener("resize", () => {
  if (!resizing) resizing = requestAnimationFrame(() => { resizing = 0; for (const a of seen) { a.wide = 0; if (ready) paint(a); } });
});

/** Everything the shader needs is read off the element, so a cloned card just works. */
function artOf(node             )      {
  const known = arts.get(node);
  if (known) return known;
  const canvas = (node.querySelector(".foil-gl") ?? el("canvas", "foil-gl"))                     ;
  if (!canvas.isConnected || canvas.parentElement !== node) node.prepend(canvas);
  const pen = canvas.getContext("2d", { alpha: false }) ;
  const has = (list          , kind        ) => Math.max(0, list.findIndex(n => node.classList.contains(`${kind}-${n}`)));
  pen.fillStyle = node.style.getPropertyValue("--cat");   // any CSS color comes back as #rrggbb
  const hex = String(pen.fillStyle), part = (i        ) => (parseInt(hex.slice(i, i + 2), 16) || 0) / 255;
  const a      = {
    node, canvas, pen, foil: has(FOILS, "foil"), tex: has(TEXTURES, "tx"), light: REST, wide: 0, high: 0,
    cat: capped(part(1), part(3), part(5)), seed: parseInt(hex.slice(1), 16) % 97,
  };
  arts.set(node, a);
  return a;
}
/** Pull a card's color into the range foil can sit on: never black, never glaring. */
function capped(r        , g        , b        )                           {
  const l = 0.3 * r + 0.59 * g + 0.11 * b, k = l > 0.62 ? 0.62 / l : 1, up = Math.max(0, 0.16 - l);
  return [r * k + up, g * k + up, b * k + up];
}

/** Draw this art whenever it is on screen, now and after it is resized or cloned. */
export function watchFoil(node             ) {
  const a = artOf(node);
  watcher.observe(node);
  // the watcher answers a frame late, so draw as soon as the caller has put it on the page
  queueMicrotask(() => { if (ready && node.isConnected) paint(a); });
}

// ── light ───────────────────────────────────────────────────────
/** Light this card. Falls back to moving the CSS foil. */
export function lightFoil(node             , light       ) {
  if (reducedMotion()) light = REST;
  if (!ready) {
    node.style.setProperty("--gx", (0.42 + light.ty * 1.43 - light.lx * 0.08).toFixed(3));
    node.style.setProperty("--gy", (0.12 + light.tx * 1.43 - light.ly * 0.12).toFixed(3));
    return;
  }
  const a = artOf(node);
  a.light = light;
  paint(a);
}

/** Tell us how long the last frame took while a card is in the air. Returns whether to
 *  light it this frame. */
export function flightFrame(ms        )          {
  if (!ready) return true;
  recent.push(ms);
  if (recent.length > 24) recent.shift();
  const q = nextQuality(quality, recent);
  if (q !== quality) { quality = q; recent = []; }
  skip = quality === SHARP.length - 1 && !skip;
  return !skip;
}

/** The pointer passing over a resting card, or leaving it (null). The light eases there,
 *  then everything stops. */
const drifting = new Map                                                                 ();
let drift = 0;
export function pointAt(node             , gx               , gy = 0.3) {
  if (!ready) {                     // CSS eases by itself
    node.style.setProperty("--gx", (gx ?? 0.35).toFixed(3)); node.style.setProperty("--gy", gy.toFixed(3));
    return;
  }
  const d = drifting.get(node) ?? { x: 0.35, y: 0.3, toX: 0, toY: 0 };
  d.toX = gx ?? 0.35; d.toY = gy;
  drifting.set(node, d);
  if (!drift) drift = requestAnimationFrame(ease);
}
function ease() {
  for (const [node, d] of drifting) {
    d.x += (d.toX - d.x) * 0.16; d.y += (d.toY - d.y) * 0.16;
    if (Math.hypot(d.toX - d.x, d.toY - d.y) < 0.002) {
      d.x = d.toX; d.y = d.toY;
      if (d.x === 0.35 && d.y === 0.3) drifting.delete(node);   // back at rest
    }
    lightFoil(node, pointerLight(d.x, d.y));
  }
  drift = [...drifting.values()].some(d => d.x !== d.toX || d.y !== d.toY) ? requestAnimationFrame(ease) : 0;
}

/** One light for every resting card, from the phone. */
export function lightAll(light       ) {
  if (ready) for (const a of seen) if (!a.node.closest(".flyer")) lightFoil(a.node, light);
}

// ── drawing ─────────────────────────────────────────────────────
function paint(a     ) {
  if (!a.wide) { a.wide = a.node.offsetWidth; a.high = a.node.offsetHeight; }
  const { wide, high } = a;
  if (!wide || !high) return;
  const flying = !!a.node.closest(".flyer");
  // drawn a bit finer than an ordinary screen, because the fan shows every card at an angle
  const k = Math.min(Math.max(devicePixelRatio, 1.5), 2, BIGGEST / Math.max(wide, high)) * (flying ? SHARP[quality] : 1);
  const w = Math.round(wide * k), h = Math.round(high * k), g = gl , glass = g.canvas;
  if (a.canvas.width !== w || a.canvas.height !== h) { a.canvas.width = w; a.canvas.height = h; }
  if (glass.width < w) glass.width = w;             // it only ever grows
  if (glass.height < h) glass.height = h;
  g.viewport(0, 0, w, h);
  g.uniform2f(at.uSize, w, h);
  g.uniform2f(at.uTilt, a.light.tx, a.light.ty);
  g.uniform2f(at.uLamp, a.light.lx, a.light.ly);
  g.uniform3f(at.uCat, ...a.cat);
  g.uniform1i(at.uFoil, a.foil); g.uniform1i(at.uTex, a.tex);
  g.uniform1f(at.uSeed, a.seed);
  g.drawArrays(g.TRIANGLES, 0, 3);
  if (g.isContextLost()) return;                    // the event is on its way; don't copy black
  a.pen.drawImage(glass                     , 0, glass.height - h, w, h, 0, 0, w, h);
  a.node.classList.add("lit");
}
