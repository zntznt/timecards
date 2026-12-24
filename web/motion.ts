// The card as an object: picked up, thrown around, drawn in by the pad, sprung home.
//
// What moves is a copy in the #air layer. The real card stays in the hand, hidden, so a
// repaint, a delete or a cancelled gesture can never strand it or make two of it.

import { $, el, reducedMotion, replay } from "./ui.ts";
import { sndFlip } from "./sound.ts";
import { slotOf, setAway, isAway, restOf, handScrolls } from "./hand.ts";
import { performTap } from "./tap.ts";
import { flightFrame, lightFoil, pointAt, watchFoil } from "./foil.ts";
import { flightLight } from "./light.ts";
import { springStep, padContact, padReach, drawn, touching } from "./physics.ts";
import type { Spring } from "./physics.ts";
import type { TapSource } from "./tap.ts";

type Air = {
  id: string; node: HTMLElement; body: HTMLElement; art: HTMLElement; shade: HTMLElement; half: { w: number; h: number };
  x: Spring; y: Spring; turn: Spring; size: Spring; tiltX: number; tiltY: number;
  mode: "drag" | "fly" | "home";
  px: number; py: number;            // where the hand is dragging it
  armed: boolean;
  source: TapSource; taps: number;   // taps a flight still owes
  lifting: number;                   // a flight between taps: seconds left hovering
};

const elAir = $("air"), elPad = $("pad"), elList = $("card-list");
const air = new Map<string, Air>();
let raf = 0, last = 0, near = 0;

function padBox() {
  const r = elPad.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width / 2, h: r.height / 2 };
}

function lift(id: string, mode: Air["mode"]): Air | null {
  const flying = air.get(id);
  if (flying) { flying.mode = mode; return flying; }   // caught on its way home
  const slot = slotOf(id), rest = restOf(id);
  if (!slot || !rest || isAway(id)) return null;
  const card = slot.querySelector(".card") as HTMLElement;
  const node = el("div", "flyer"), shade = el("i", "flyer-shade"), body = el("div", "flyer-body");
  body.append(card.firstElementChild!.cloneNode(true), slot.querySelector(".ear")!.cloneNode());
  node.style.width = `${card.offsetWidth}px`; node.style.height = `${card.offsetHeight}px`;
  node.append(shade, body);
  const art = body.querySelector(".art") as HTMLElement;
  elAir.append(node);
  watchFoil(art);
  setAway(id, true);
  const a: Air = {
    id, node, body, art, shade, half: { w: card.offsetWidth / 2, h: card.offsetHeight / 2 },
    x: { x: rest.x, v: 0 }, y: { x: rest.y, v: 0 }, turn: { x: rest.angle, v: 0 }, size: { x: 1, v: 0 },
    tiltX: 0, tiltY: 0, mode, px: rest.x, py: rest.y, armed: true, source: "click", taps: 0, lifting: 0,
  };
  air.set(id, a);
  sndFlip();
  wake();
  return a;
}

function land(a: Air) {
  air.delete(a.id);
  a.node.remove();
  setAway(a.id, false);
}

function wake() {
  if (raf) return;
  last = performance.now();
  raf = requestAnimationFrame(frame);
}

const clamp = (n: number, m: number) => Math.max(-m, Math.min(m, n));

function frame(now: number) {
  const dt = (now - last) / 1000, light = flightFrame(now - last); last = now;
  const pad = padBox(), still = reducedMotion();
  const radius = padReach(pad);
  let closest = 0;

  for (const a of [...air.values()]) {
    let tx = pad.x, ty = pad.y, turn = 0, size = 1.06, k = 420, c = 30;

    if (a.mode === "drag") {
      const hand = { x: a.px, y: a.py };
      ({ x: tx, y: ty } = still || !a.armed ? hand : drawn(hand, pad));
      turn = clamp(a.x.v * 0.014, 16);
      size = 1.1;
    } else if (a.mode === "fly") {
      k = 260; c = 25;
      if (a.lifting > 0) { a.lifting -= dt; ty -= pad.h * 1.3; size = 1.14; if (a.lifting <= 0) a.armed = true; }
      turn = clamp(a.x.v * 0.008, 12);
    } else {
      const rest = restOf(a.id);
      if (!rest) { land(a); continue; }            // deleted while it was out
      tx = rest.x; ty = rest.y; turn = rest.angle; size = 1; k = 230; c = 22;
      const home = Math.hypot(a.x.x - tx, a.y.x - ty) < 1.2 && Math.hypot(a.x.v, a.y.v) < 30;
      if (home || still) { land(a); continue; }
    }

    if (still) { a.x = { x: tx, v: 0 }; a.y = { x: ty, v: 0 }; a.turn = { x: 0, v: 0 }; a.size = { x: 1, v: 0 }; }
    else {
      a.x = springStep(a.x, tx, k, c, dt); a.y = springStep(a.y, ty, k, c, dt);
      a.turn = springStep(a.turn, turn, 190, 13, dt); a.size = springStep(a.size, size, 340, 17, dt);
      const ease = 1 - Math.exp(-dt * 14);
      a.tiltY += (clamp(a.x.v * 0.028, 32) - a.tiltY) * ease;
      a.tiltX += (clamp(-a.y.v * 0.024, 30) - a.tiltX) * ease;
    }

    // contact: the middle of the card is over the pad
    if (a.mode !== "home") {
      const on = touching(a.armed, { x: a.x.x, y: a.y.x }, a.mode === "drag" ? { x: a.px, y: a.py } : null, pad);
      const settled = a.mode === "drag" || Math.abs(a.y.x - pad.y) < pad.h * 0.45;   // a flight lands square
      const hit = padContact(a.armed, on && (settled || !a.armed));
      if (a.mode === "drag") a.armed = hit.armed;
      else if (hit.tap) a.armed = false;
      if (hit.tap) contact(a);
      const reach = Math.hypot(a.x.x - pad.x, a.y.x - pad.y);
      closest = Math.max(closest, 1 - Math.min(1, reach / radius));
    }
    draw(a, light);
  }

  if (Math.abs(closest - near) > 0.004 || (closest === 0 && near !== 0)) {
    near = closest;
    elPad.style.setProperty("--near", near.toFixed(3));
  }
  raf = air.size ? requestAnimationFrame(frame) : 0;
}

function draw(a: Air, light: boolean) {
  const { x, y } = { x: a.x.x - a.half.w, y: a.y.x - a.half.h };
  a.node.style.transform = `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0)`;
  a.body.style.transform = `rotate(${a.turn.x.toFixed(2)}deg) rotateX(${a.tiltX.toFixed(2)}deg) rotateY(${a.tiltY.toFixed(2)}deg) scale(${a.size.x.toFixed(3)})`;
  const h = (a.size.x - 1) * 260;                                   // height above the desk
  a.shade.style.transform = `translate(${(h * 0.3).toFixed(1)}px,${(8 + h).toFixed(1)}px) rotate(${a.turn.x.toFixed(2)}deg) scale(${(0.96 + h * 0.001).toFixed(3)})`;
  // the foil catches the light by tilt, and by where the card is under the lamp
  if (light) lightFoil(a.art, flightLight(a.tiltX, a.tiltY, a.x.x, a.y.x, a.half.w * 2, a.half.h * 2, innerWidth, innerHeight));
}

function contact(a: Air) {
  a.size.v = -5.5;                                                  // pressed onto the glass
  replay(a.body, "glinting");
  performTap(a.id, a.source).then((r) => {
    if (r === "refused") {                                          // bounced off
      a.y.v = 1500; a.x.v += (Math.random() - 0.5) * 900; a.turn.v = 420;
      if (a.mode === "fly") a.mode = "home";
      return;
    }
    if (a.mode !== "fly") return;
    a.taps--;
    setTimeout(() => {
      if (a.mode !== "fly") return;                                 // someone caught it
      if (a.taps > 0) a.lifting = 0.13; else a.mode = "home";
    }, 130);
  });
}

/** Fly a card to the pad, tap it, and bring it back. The quick path and the keyboard path. */
export function flyTap(id: string, source: TapSource) {
  if (reducedMotion()) { performTap(id, source); return; }
  const owing = air.get(id);
  if (owing && owing.mode === "fly") { owing.taps++; return; }      // a second click is a second tap
  const a = lift(id, "fly");
  if (!a) return;
  a.source = source; a.taps = 1; a.armed = true; a.lifting = 0;
}

// ── picking a card up ───────────────────────────────────────────
// Touch: while the hand scrolls, a mostly sideways swipe belongs to it (`touch-action:
// pan-x`), and the browser only says so after a few moves, so don't lift on those. Mouse,
// or a hand that fits: any direction picks the card up.
const THRESH = 6;
let press: { id: string; card: HTMLElement; pointer: number; x: number; y: number; gx: number; gy: number; air: Air | null } | null = null;
let suppressClick = false;

elList.addEventListener("pointerdown", (e) => {
  suppressClick = false;
  if (press || e.button > 0) return;                                // a second finger changes nothing
  const card = (e.target as HTMLElement).closest(".card:not(.blank)") as HTMLElement | null;
  const id = (card?.parentElement as HTMLElement | null)?.dataset.cardId;
  if (!card || !id) return;
  const at = air.get(id)?.x.x !== undefined ? { x: air.get(id)!.x.x, y: air.get(id)!.y.x } : restOf(id);
  if (!at) return;
  press = { id, card, pointer: e.pointerId, x: e.clientX, y: e.clientY,
            gx: (at.x - e.clientX) * 0.55, gy: (at.y - e.clientY) * 0.55, air: null };
});
window.addEventListener("pointermove", (e) => {
  if (!press || e.pointerId !== press.pointer) return;
  if (!press.air) {
    const dx = Math.abs(e.clientX - press.x), dy = Math.abs(e.clientY - press.y);
    if (Math.hypot(dx, dy) < THRESH) return;
    if (e.pointerType === "touch" && dx >= dy && handScrolls()) return;
    press.air = lift(press.id, "drag");
    if (!press.air) { press = null; return; }
    press.air.source = "drag";
    suppressClick = true;
    try { press.card.setPointerCapture(e.pointerId); } catch { /* the pointer already left */ }
    document.body.classList.add("dragging");
  }
  press.air.px = e.clientX + press.gx; press.air.py = e.clientY + press.gy;
});
function release(e: PointerEvent) {
  if (!press || e.pointerId !== press.pointer) return;
  if (press.air) { press.air.mode = "home"; press.air.armed = true; }
  press = null;
  document.body.classList.remove("dragging");
}
window.addEventListener("pointerup", release);
window.addEventListener("pointercancel", release);
// losing the window mid-drag never sends pointerup
window.addEventListener("blur", () => { if (press) release({ pointerId: press.pointer } as PointerEvent); });

elList.addEventListener("click", (e) => {
  const card = (e.target as HTMLElement).closest(".card:not(.blank)") as HTMLElement | null;
  const id = (card?.parentElement as HTMLElement | null)?.dataset.cardId;
  if (!id) return;
  if (suppressClick) { suppressClick = false; return; }             // the end of a drag, not a click
  flyTap(id, e.detail === 0 ? "key" : "click");
});

// A held-down Enter repeats, and a repeat is not another tap.
elList.addEventListener("keydown", (e) => { if (e.repeat && e.key === "Enter") e.preventDefault(); });

// A resting card leans toward the pointer. Mouse only: a finger covers it.
elList.addEventListener("pointermove", (e) => {
  if (e.pointerType !== "mouse" || press?.air || reducedMotion()) return;
  const card = (e.target as HTMLElement).closest(".card:not(.blank)") as HTMLElement | null;
  if (!card) return;
  const r = card.getBoundingClientRect();
  const art = card.querySelector(".art") as HTMLElement;
  if (lit && lit !== art) pointAt(lit, null);
  lit = art;
  pointAt(art, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
});
let lit: HTMLElement | null = null;
elList.addEventListener("pointerleave", () => { if (lit) pointAt(lit, null); lit = null; });
