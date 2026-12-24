// The fanned hand of cards along the bottom edge.

import { live, allBanked } from "./state.ts";
import { $, el, button, replay, reducedMotion } from "./ui.ts";
import { sndClick, sndFlip } from "./sound.ts";
import { cardFace } from "./card-face.ts";
import { openCardEditor } from "./card-editor.ts";
import { openHeld } from "./held-card.ts";
import type { Card } from "../core/types.ts";

const elHand = $("hand");        // the sideways scroller
const elRow = $("card-list");

// Cards are updated in place, never rebuilt wholesale: every tap repaints the hand, and
// replacing the nodes would drop keyboard focus and strand a card that is in the air.
const slots = new Map<string, { li: HTMLLIElement; sig: string }>();
const away = new Set<string>();   // cards currently in the air or held up

const blank = el("li", "slot slot--new") as HTMLLIElement;
{
  const b = button("card blank", "", "new card", () => { sndClick(); openCardEditor(null); });
  b.append(el("span", "blank-plus", "+"), el("span", "", "New card"));
  blank.append(b);
}
elRow.append(blank);

function makeSlot(c: Card): HTMLLIElement {
  const li = el("li", "slot") as HTMLLIElement;
  li.dataset.cardId = c.id;
  const card = el("button", "card") as HTMLButtonElement;   // motion.ts gives it its tap and drag
  card.type = "button";
  const ear = button("ear", "", "", (e) => { e.stopPropagation(); openHeld(c.id); });
  ear.title = "turn the card over";
  li.append(card, ear);
  return li;
}

/** Forget how the cards were drawn, so the next render redraws every face. */
export const restyle = () => { for (const s of slots.values()) s.sig = ""; };

export function renderHand(cards: Card[]) {
  const ids = new Set(cards.map(c => c.id));
  for (const [id, s] of slots) if (!ids.has(id)) { s.li.remove(); slots.delete(id); away.delete(id); }
  cards.forEach((c, i) => {
    let s = slots.get(c.id);
    if (!s) { s = { li: makeSlot(c), sig: "" }; slots.set(c.id, s); }
    const total = allBanked.get(c.id) ?? 0;
    const sig = JSON.stringify([c.name, c.category, c.color, c.emblem, c.foil, c.texture, Math.floor(total / 60000)]);
    const card = s.li.firstElementChild as HTMLElement;
    if (sig !== s.sig) {
      s.sig = sig;
      card.replaceChildren(cardFace(c, total));
      s.li.lastElementChild!.setAttribute("aria-label", `turn ${c.name} over: record, timers and edit`);
    }
    if (elRow.children[i] !== s.li) elRow.insertBefore(s.li, elRow.children[i] ?? null);
  });
  if (elRow.lastElementChild !== blank) elRow.append(blank);
  markLive();
  layoutHand();
}

/** Show which card is in the machine, and say it to a screen reader. */
export function markLive() {
  const v = live.view;
  for (const [id, { li }] of slots) {
    const loaded = v?.card?.id === id;
    li.classList.toggle("loaded", loaded);
    li.classList.toggle("running", loaded && (v!.state === "running" || v!.state === "finished"));
    const card = li.firstElementChild as HTMLElement;
    const name = card.querySelector(".nm")?.textContent ?? "";
    const does = !loaded ? "tap to start" : v!.state === "running" ? "running, tap to pause"
      : v!.state === "finished" ? "finished, tap to repeat" : "in the machine, tap to start";
    const label = `${name}, ${does}`;
    if (card.getAttribute("aria-label") !== label) card.setAttribute("aria-label", label);
  }
}

// ── the fan ─────────────────────────────────────────────────────
// Spacing tightens as cards are added until it reaches a strip you can still read and
// grab, then the hand scrolls. The arc follows the viewport, so it holds while scrolling.
export function layoutHand() {
  const items = [...elRow.children] as HTMLElement[];
  const w = blank.offsetWidth, view = elHand.clientWidth;
  if (!w || !view) return;
  const min = w * 0.68, max = w * 1.03;
  const step = items.length > 1 ? Math.min(max, Math.max(min, (view - w - 48) / (items.length - 1))) : max;
  elRow.style.setProperty("--step", `${step}px`);
  elHand.classList.toggle("fits", !handScrolls());
  arc();
}
/** Too many cards for the screen, so a sideways swipe scrolls them. */
export const handScrolls = () => elHand.scrollWidth > elHand.clientWidth + 1;
function arc() {
  const view = elHand.clientWidth, mid = elHand.scrollLeft + view / 2, half = Math.max(view, 620) / 2;
  const items = [...elRow.children] as HTMLElement[];
  const at = items.map(li => li.offsetLeft + li.offsetWidth / 2);   // read first, then write
  items.forEach((li, i) => {
    const r = Math.max(-1.4, Math.min(1.4, (at[i] - mid) / half));
    li.style.setProperty("--fan", `${(r * 8).toFixed(2)}deg`);
    li.style.setProperty("--dip", `${(r * r * 30).toFixed(1)}px`);
  });
}
let arcRaf = 0;
const queueArc = (fn: () => void) => { if (!arcRaf) arcRaf = requestAnimationFrame(() => { arcRaf = 0; fn(); }); };
elHand.addEventListener("scroll", () => queueArc(arc), { passive: true });
window.addEventListener("resize", () => queueArc(layoutHand));

// The hand scrolls sideways and hides its scrollbar, so a plain desktop mouse (vertical
// wheel, no shift) could not move it at all. Map the wheel onto it, but only when the
// wheel is genuinely vertical, so trackpad side-swipes still work.
elHand.addEventListener("wheel", (e) => {
  if (e.deltaX !== 0 || Math.abs(e.deltaY) < 2) return;
  if (elHand.scrollWidth <= elHand.clientWidth) return;   // nothing to scroll
  e.preventDefault();
  elHand.scrollLeft += e.deltaY;
}, { passive: false });

// ── for the card in flight ──────────────────────────────────────
export const slotOf = (id: string) => slots.get(id)?.li ?? null;
export const isAway = (id: string) => away.has(id);
export function setAway(id: string, out: boolean) {
  if (out) away.add(id); else away.delete(id);
  slots.get(id)?.li.classList.toggle("away", out);
}

/** Where a card rests in the hand: its centre on screen and its angle in the fan. */
export function restOf(id: string): { x: number; y: number; angle: number } | null {
  const li = slotOf(id);
  if (!li) return null;
  const r = li.getBoundingClientRect();
  const lift = li.classList.contains("loaded") ? 16 : 0;
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 - lift, angle: parseFloat(li.style.getPropertyValue("--fan")) || 0 };
}

/** A new card is dealt into the hand. */
export function dealIn(id: string) {
  const li = slotOf(id);
  if (!li) return;
  li.scrollIntoView({ inline: "center", block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
  sndFlip();
  if (!reducedMotion()) replay(li, "dealt");
}
