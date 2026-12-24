// A card held up to read: its record, its timers, and the form that edits them. It works
// on any card, loaded or not, so looking after one never disturbs the one that is running.

import { dev, inTurn, isFrozen, renderAll } from "./state.ts";
import { $, el, button, isoDate, reducedMotion, replay, shortDur } from "./ui.ts";
import { playAlarm, sndClick, sndDenied, sndFlip, sndTick } from "./sound.ts";
import { art, rarityFor, starText, DEFAULT_COLOR } from "./card-face.ts";
import { openCardEditor } from "./card-editor.ts";
import { lightFoil } from "./foil.ts";
import { REST } from "./light.ts";
import { deleteCardWithUndo, deleteTimerWithUndo, rescueUndo } from "./undo.ts";
import { flyTap } from "./motion.ts";
import { scoldLock } from "./machine.ts";
import { slotOf, setAway, isAway } from "./hand.ts";
import { fmtDuration } from "../core/format.ts";
import { elapsed } from "../core/timer.ts";
import { MAX_TIMERS } from "../core/types.ts";
import type { AlarmStyle, Card, Timer, TimerMode } from "../core/types.ts";

const elHeld = $<HTMLDialogElement>("held"), elSheet = $("held-sheet");
const elBack = $("held-back"), elFront = $("held-front"), elForm = $<HTMLFormElement>("timer-form");
let heldId: string | null = null;
let closing = false;

export async function openHeld(cardId: string, opts: { form?: "new" | string; launch?: boolean } = {}) {
  if (elHeld.open || isAway(cardId)) return;
  const card = await dev.getCard(cardId);
  if (!card || elHeld.open) return;
  heldId = cardId;
  opening++;                     // a form still being saved belongs to an earlier look
  elSheet.style.setProperty("--cat", card.color || DEFAULT_COLOR);
  elFront.replaceChildren(art(card));
  await renderBack(card);
  elForm.hidden = true; elBack.hidden = false;
  if (opts.form) {
    const timers = await dev.listTimers(cardId);
    openForm(timers.find(t => t.id === opts.form) ?? null, !!opts.launch);
  }
  elHeld.showModal();
  lightFoil(elFront.firstElementChild as HTMLElement, REST);   // it had no size until now
  sndFlip();
  await turn(true);
}

/** Lift the card out of the hand and turn it over on the way (or the reverse). */
async function turn(up: boolean) {
  const from = heldId && slotOf(heldId)?.getBoundingClientRect();
  if (heldId) setAway(heldId, true);
  if (!from || reducedMotion()) return;
  const to = elSheet.getBoundingClientRect();
  const hand = `translate(${from.left + from.width / 2 - to.left - to.width / 2}px, ${from.top + from.height / 2 - to.top - to.height / 2}px) scale(${from.width / to.width}) rotateY(180deg)`;
  await elSheet.animate([{ transform: hand }, { transform: "none" }],
    { duration: up ? 460 : 280, easing: up ? "cubic-bezier(.2,1.25,.35,1)" : "cubic-bezier(.5,0,.7,.4)", direction: up ? "normal" : "reverse" }).finished;
}

async function closeHeld() {
  if (!elHeld.open || closing) return;
  closing = true;
  const id = heldId!;
  sndFlip();
  try { await turn(false); } finally {
    closing = false;
    rescueUndo();
    elHeld.close();
    setAway(id, false);
    heldId = null;
    (slotOf(id)?.querySelector(".ear") as HTMLElement | null)?.focus({ preventScroll: true });
  }
}
elHeld.addEventListener("cancel", (e) => { e.preventDefault(); closeHeld(); });
elHeld.addEventListener("pointerdown", (e) => { if (e.target === elHeld) closeHeld(); });
$("held-close").onclick = () => closeHeld();

/** The lock freezes the loaded card's timers, wherever you reach them from. */
function frozen(): boolean {
  if (!heldId || !isFrozen(heldId)) return false;
  sndDenied(); scoldLock();
  nag("Unlock the machine to change this card's timers");
  return true;
}
const elNag = $("held-nag");
function nag(msg: string) { elNag.textContent = msg; replay(elNag, "flash"); }

async function renderBack(card: Card) {
  nag("");
  const { sessions, timers: every, now } = await dev.statsData();
  const mine = sessions.filter(s => s.cardId === card.id);
  const timers = every.filter(t => t.cardId === card.id).sort((a, b) => a.order - b.order);
  const total = mine.reduce((n, s) => n + elapsed(s, now), 0);
  const per = new Map<string, number>();
  for (const s of mine) per.set(s.timerId, (per.get(s.timerId) ?? 0) + elapsed(s, now));

  $("held-name").textContent = card.name;
  $("held-cat").textContent = card.category ?? "";
  $("held-stars").textContent = starText(rarityFor(total));
  const row = (label: string, value: string) => {
    const r = el("div", "row"); r.append(el("dt", "", label), el("dd", "", value)); return r;
  };
  $("held-ledger").replaceChildren(
    row("Total", fmtDuration(total)),
    row("Sessions", String(mine.length)),
    row("Longest", fmtDuration(mine.reduce((m, s) => Math.max(m, elapsed(s, now)), 0))),
    row("Since", mine.length ? isoDate(Math.min(...mine.map(s => s.startedAt))) : "no sessions yet"),
  );
  if (card.deadline) $("held-ledger").append(row(card.deadlineKind === "since" ? "Streak from" : "Deadline", isoDate(card.deadline)));

  const next = timers.some(t => t.id === card.lastTimerId) ? card.lastTimerId : timers[0]?.id;
  $("held-timers").replaceChildren(...timers.map(t => timerRow(card, t, t.id === next, per.get(t.id) ?? 0, now)));
  const add = $<HTMLButtonElement>("held-add");
  add.disabled = timers.length >= MAX_TIMERS;
  add.textContent = add.disabled ? `A card holds ${MAX_TIMERS} timers` : "Add timer";
}

function timerRow(card: Card, t: Timer, next: boolean, ms: number, now: number): HTMLElement {
  const li = el("li", "");
  const pick = el("label", "pick");
  const radio = document.createElement("input");
  radio.type = "radio"; radio.name = "next-timer"; radio.checked = next;
  radio.setAttribute("aria-label", `a tap starts ${t.name}`);
  radio.onchange = async () => {
    if (frozen()) return renderBack(card);
    sndTick();
    await inTurn(() => dev.setNextTimer(card.id, t.id));
    await refresh();
  };
  const cfg = t.mode === "down" && t.targetMs ? fmtDuration(t.targetMs) : "stopwatch";
  const run = t.liveSession ? `, ${t.liveSession.pausedAt === null ? "running" : "held at"} ${fmtDuration(elapsed(t.liveSession, now))}` : "";
  const words = el("span", "words");
  words.append(el("b", "", t.name), el("small", "", cfg + run));
  pick.append(radio, words, el("span", "spent", shortDur(ms)));
  li.append(pick,
    button("mini", "✎", `edit timer ${t.name}`, () => { if (!frozen()) { sndClick(); openForm(t, false); } }),
    button("mini", "✕", `delete timer ${t.name}`, async () => {
      if (frozen()) return;
      sndClick();
      await deleteTimerWithUndo(t, refresh);      // its run is banked first, and Undo brings it back
    }));
  return li;
}

/** Repaint the machine and hand, and this card if it is still being held. */
async function refresh() {
  await renderAll();
  const card = heldId && await dev.getCard(heldId);
  if (card && elHeld.open) await renderBack(card);
}

$("held-add").onclick = () => { if (!frozen()) { sndClick(); openForm(null, false); } };
$("held-edit").onclick = async () => {
  const card = heldId && await dev.getCard(heldId);
  await closeHeld();
  if (card) openCardEditor(card);
};
$("held-delete").onclick = async () => {
  const card = heldId && await dev.getCard(heldId);
  if (!card || !confirm(`Delete "${card.name}", its timers, and history?`)) return;
  await closeHeld();
  await deleteCardWithUndo(card);
};

// ── the timer form ──────────────────────────────────────────────
const elName = $<HTMLInputElement>("t-name"), elAlarm = $("t-alarm");
const UNIT = {
  h: { el: $<HTMLInputElement>("t-h"), max: 23 },
  m: { el: $<HTMLInputElement>("t-m"), max: 59 },
  s: { el: $<HTMLInputElement>("t-s"), max: 59 },
} as const;
const ALARMS: Array<[AlarmStyle, string]> = [["chime", "Chime"], ["blip", "Blip"], ["digital", "Digital"], ["bell", "Bell"], ["melody", "Melody"], ["silent", "Silent"]];
// Which opening of the form this is, and which one is being saved, as in card-editor.ts.
let opening = 0, saving = 0;
let editing: Timer | null = null, launch = false, mode: TimerMode = "up", alarm: AlarmStyle = "chime";

function openForm(t: Timer | null, launchOnSave: boolean) {
  editing = t; launch = launchOnSave; opening++;
  $("form-title").textContent = t ? "Edit timer" : launch ? "Quick countdown" : "New timer";
  $("t-save").textContent = launch ? "Start" : "Save timer";
  elName.value = t?.name ?? "";
  const total = Math.floor((t?.targetMs ?? 0) / 1000);
  UNIT.h.el.value = total ? String(Math.floor(total / 3600)) : "";
  UNIT.m.el.value = total ? String(Math.floor((total % 3600) / 60)) : "";
  UNIT.s.el.value = total ? String(total % 60) : "";
  setMode(launch ? "down" : t?.mode ?? "up");
  setAlarm(t?.alarmStyle ?? "chime");
  nag("");
  elBack.hidden = true; elForm.hidden = false;
  // focus the FORM, not the name — focusing a text field pops the soft keyboard on a phone
  if (elHeld.open) elForm.focus();
}
function closeForm() {
  elForm.hidden = true; elBack.hidden = false;
  $("held-add").focus();
}
function setMode(m: TimerMode) {
  mode = m;
  $("mode-up").setAttribute("aria-pressed", String(m === "up"));
  $("mode-down").setAttribute("aria-pressed", String(m === "down"));
  $("length").classList.toggle("off", m === "up");
}
function setAlarm(a: AlarmStyle) {
  alarm = a;
  for (const b of elAlarm.children) b.setAttribute("aria-pressed", String((b as HTMLElement).dataset.alarm === a));
}
for (const [id, name] of ALARMS) {
  const b = button("chip", name, `${name.toLowerCase()} alarm`, () => { setAlarm(id); playAlarm(id); });   // each press previews it
  b.dataset.alarm = id;
  elAlarm.append(b);
}
$("mode-up").onclick = () => { sndTick(); setMode("up"); };
$("mode-down").onclick = () => { sndTick(); setMode("down"); };

/** Read and clamp the length. Empty fields count as 0; a ceiling is enforced visibly. */
function readLength(): number {
  let sec = 0;
  for (const { el: input, max } of [UNIT.h, UNIT.m, UNIT.s]) {
    let n = Math.floor(Number(input.value));
    if (!Number.isFinite(n) || n < 0) n = 0;
    if (n > max) { n = max; input.value = String(max); }
    sec = sec * 60 + n;
  }
  return sec * 1000;
}
for (const { el: input } of Object.values(UNIT)) {
  input.addEventListener("input", () => setMode("down"));   // setting a length means a countdown
  input.addEventListener("blur", () => readLength());
}
// steppers: a press steps once, holding repeats, and the ends wrap
function step(u: keyof typeof UNIT, d: number) {
  const { el: input, max } = UNIT[u];
  let n = Math.floor(Number(input.value));
  if (!Number.isFinite(n) || n < 0) n = 0;
  input.value = String((n + d + max + 1) % (max + 1));
  setMode("down");
  sndTick();
}
for (const b of elForm.querySelectorAll<HTMLButtonElement>(".step")) {
  const u = b.dataset.u as keyof typeof UNIT, d = Number(b.dataset.d);
  b.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    step(u, d);
    let iv = 0;
    const wait = setTimeout(() => { iv = window.setInterval(() => step(u, d), 110); }, 420);
    const stop = () => { clearTimeout(wait); clearInterval(iv); };
    for (const end of ["pointerup", "pointercancel", "pointerleave"]) b.addEventListener(end, stop, { once: true });
  });
  b.addEventListener("click", (e) => { if (e.detail === 0) step(u, d); });   // keyboard
}

$("t-cancel").onclick = () => { sndClick(); if (launch) closeHeld(); else closeForm(); };
elForm.onsubmit = async (e) => {
  e.preventDefault();
  if (!heldId || frozen()) return;
  const id = heldId, name = elName.value.trim(), ms = readLength();
  if (mode === "down" && !ms) return nag("Set a length first");
  if (saving === opening) return;
  const cfg = { mode, targetMs: mode === "down" ? ms : null, alarmStyle: alarm };
  sndClick();
  const old = editing, quick = launch, mine = saving = opening;
  const stillHere = () => mine === opening && heldId === id;
  try {
    await inTurn(async () => {
      if (old) { await dev.configureTimer(old.id, { ...cfg, name: name || undefined }); return; }
      // Quick countdowns of a length used before reuse that timer, so the Quick card
      // doesn't fill up after four.
      const same = quick && (await dev.listTimers(id)).find(t => t.mode === "down" && t.targetMs === ms);
      const t = same || await dev.addTimer(id, { ...cfg, name });
      if (same) await dev.configureTimer(same.id, { alarmStyle: cfg.alarmStyle });
      // a new timer is what the next tap starts, unless that would interrupt a run
      const v = await dev.view();
      if (v.card?.id !== id || v.state !== "running") await dev.setNextTimer(id, t.id);
    });
  } catch (err) {
    if (saving === mine) saving = 0;
    if (stillHere()) nag(err instanceof Error ? err.message : String(err));
    return;
  }
  if (quick) {
    const start = stillHere();   // put down while this waited: it shouldn't take over later
    if (start) await closeHeld();
    await renderAll();
    if (start) flyTap(id, "click");
    return;
  }
  try { await refresh(); }
  finally { if (stillHere()) closeForm(); }   // it is saved, even if repainting failed
};
