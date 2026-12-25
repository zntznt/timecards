// The machine: screen, reader pad, big button, timer keys, lock, clear, and the tick.
// It renders whatever SlotView the core returns; it never decides anything about time.

import { dev, inTurn, isLocked, isNewDay, live, onScreen, renderAll, todayBanked } from "./state.ts";
import { $, el, button, replay } from "./ui.ts";
import { playAlarm, resumeAudio, sndBank, sndClick, sndDenied, sndDome, sndEject, sndLatch, sndTick } from "./sound.ts";
import { art, emblemOf, DEFAULT_COLOR } from "./card-face.ts";
import { markLive } from "./hand.ts";
import { openHeld } from "./held-card.ts";
import { flyTap } from "./motion.ts";
import { onLate } from "./turn.ts";
import { isPaperOut } from "./paper.ts";
import { discardWithUndo, withdrawStale } from "./undo.ts";
import { fmtDuration } from "../core/format.ts";
import { countsToday } from "../core/stats.ts";
import { bigButtonAction, elapsed } from "../core/timer.ts";
import { MAX_TIMERS } from "../core/types.ts";
import type { SlotView, Session, Timer, TimerMode } from "../core/types.ts";

const elDevice = $("device"), elPad = $("pad"), elPadArt = $("pad-art");
const elCardName = $("card-name"), elTimerName = $("timer-name"), elDayCount = $("daycount");
const elReadout = $("readout"), elGhost = $("readout-ghost"), elReadBox = $("readout-box");
const elSub = $("sub"), elToday = $("lcd-today");
const elBig = $<HTMLButtonElement>("big-button"), elBigLabel = $("big-label"), elBigWord = $("big-word");
const elFinish = $<HTMLButtonElement>("finish");   // Save: banks the run to history
const elReset = $<HTMLButtonElement>("reset");     // Discard: throws the run away
const elClear = $<HTMLButtonElement>("clear");
const elLock = $<HTMLButtonElement>("lock-toggle");
const elTimerList = $("timer-list");

const GLYPH: Record<string, string> = { start: "▶", pause: "❚❚", resume: "▶", noop: "" };
const WORD: Record<string, string> = { start: "Start", pause: "Pause", resume: "Resume", noop: "" };

/** Drive the digits and the all-segments-on ghost behind them. The digit count sizes the
 *  type, so the time fills the screen whether it reads 24:56 or 01:24:56.78. */
function setReadout(txt: string) {
  elReadout.textContent = txt;
  elGhost.textContent = txt.replace(/[0-9-]/g, "8");
  elReadBox.style.setProperty("--n", String(txt.length));
}

/** A countdown that ends while the tab is in the background is otherwise silent AND
 *  invisible — hidden tabs may have their audio suspended and their timers clamped.
 *  Guarded hard: `Notification` is absent in some contexts (a bare reference throws),
 *  and Android Chrome throws on the constructor because it demands a service worker.
 *  Permission is only ever asked for from a real press, never at load. */
function notifyFinished(v: SlotView) {
  if (!document.hidden) return;
  try {
    if (window.Notification?.permission !== "granted") return;
    new Notification(`${v.card!.name} ・ time's up`, {
      body: `${v.timer!.name} finished`,
      tag: v.timer!.id,     // the 5s re-begs coalesce into one banner, not a stack
    });
  } catch { /* unsupported here — the chime and the tab title still carry it */ }
}

/** The line under the digits. While a change waits its turn it says that instead: a press that
 *  seems to do nothing gets pressed again. */
let waiting = false;
const showSub = (what: string) => { elSub.textContent = waiting ? "Waiting its turn" : what; };
onLate(w => { waiting = w; renderDevice().catch(e => console.error("repaint failed", e)); });

/** Speak a state change once. Deliberately carries NO digits: the tick calls
 *  renderDevice ten times a second, and a live region containing the readout would
 *  interrupt the user ten times a second. Card, timer and the sub-line are enough. */
let saidLast = "";
let saved = { timer: "", say: "" };   // what Save just did: the screen looks the same after Discard
function announce(s: string) {
  if (s === saidLast) return;
  saidLast = s;
  $("lcd-say").textContent = s;
}

/** The tab is the second readout: a backgrounded timer is invisible otherwise.
 *  Only assigned on change so the 10 Hz tick doesn't churn the title. */
function setTabTitle(v: SlotView) {
  let t = "timecards";
  if (v.card && v.timer) {
    // digits only while there's an actual run — a `ready` timer reading "▴ 00:00"
    // in the tab looks like a stopwatch counting when nothing has started
    const run = v.state === "running" || v.state === "paused" || v.state === "finished";
    const digits = !run ? null
                 : v.mode === "down" && v.remainingMs !== null ? fmtDuration(v.remainingMs)
                 : v.mode === "up" ? fmtDuration(v.elapsedMs)
                 : null;
    const mark = v.state === "finished" ? "⏰" : v.state === "paused" ? "❚❚" : v.mode === "down" ? "▾" : "▴";
    t = digits ? `${mark} ${digits} · ${v.card.name}` : `${v.card.name} · timecards`;
  }
  if (document.title !== t) document.title = t;
}

let alarmedFor: string | null = null; // timerId:sessionId we've already alarmed
let lastChimeAt = 0;                  // last time the ringing chime re-played
const CHIME_EVERY_MS = 5_000;         // chime begs until acknowledged; blip stays a one-shot nudge
let liveUpSession: Session | null = null;  // the running count-up session, for the rAF hundredths
let rafId = 0;                        // the hundredths loop, only alive while one runs
let padSig = "";                      // whose art is under the pad's glass

// ── render ──────────────────────────────────────────────────────
export async function renderDevice(pre?: SlotView): Promise<SlotView> {
  // `pre` lets a caller that just performed an action hand us the view it already
  // has, instead of a second round-trip to storage for the same answer.
  const taps = live.taps;
  const v: SlotView = pre ?? await dev.view();
  // A tap is two writes (load, then press). A tick that read storage around one would
  // paint the half-way state, or a stale one, for a frame. The tap paints its own result.
  if (!pre && taps !== live.taps && live.view) return live.view;
  if (pre) waiting = false; // what a press has just done is shown at once, and stays
  live.view = v;            // set HERE, not at the end — there are early returns below
  withdrawStale(v);
  liveUpSession = null;     // disarm the hundredths loop; the running branch re-arms it.
                            // Without this, clearing mid-stopwatch left the digits
                            // counting up forever on an empty machine.
  elDevice.dataset.state = v.state;
  elDevice.classList.toggle("is-locked", v.locked);
  elLock.setAttribute("aria-pressed", String(v.locked));
  elLock.title = v.locked ? "unlock the controls" : "lock the controls";
  elClear.disabled = !v.card || v.locked;

  const d = v.dayCount;
  elDayCount.className = "daycount" + (d?.passed ? " passed" : "");
  elDayCount.textContent = !d ? "" : d.kind === "since" ? `Day ${d.days}`
    : d.passed ? "Deadline passed" : `${d.days} day${d.days === 1 ? "" : "s"} left`;

  setTabTitle(v);
  renderPad(v);
  const hasRun = v.state === "running" || v.state === "paused" || v.state === "finished";
  if (v.card) {
    elDevice.style.setProperty("--card-accent", v.card.color || DEFAULT_COLOR);
    const run = hasRun && countsToday(v.timer!.liveSession!, Date.now()) ? v.elapsedMs : 0;
    elToday.textContent = `Today ${fmtDuration((todayBanked.get(v.card.id) ?? 0) + run)}`;
  } else {
    elDevice.style.removeProperty("--card-accent");
    elToday.textContent = "";
  }

  if (v.state === "empty") {
    elCardName.textContent = "No card";
    elTimerName.textContent = "";
    setReadout("--:--");
    // a first-time visitor has no cards and no idea where to begin
    idle(live.deckIsEmpty ? "Make a card below, or start a quick timer" : "Tap a card on the pad", "no card in the machine");
    renderLauncher();
    announce(elSub.textContent ?? "");
    return v;
  }
  elCardName.textContent = v.card!.name;
  renderTimerKeys(v);

  if (!v.timer) {   // the card's timers were all deleted: prompt for one
    elTimerName.textContent = "";
    setReadout("--:--");
    idle("Add a timer to begin", "this card has no timers yet");
    announce(`${v.card!.name}. ${elSub.textContent}`);
    return v;
  }
  elTimerName.textContent = v.timer.name;
  // The big button stays LIVE while locked — the lock freezes the setup, not the run.
  elBig.disabled = false;

  if (v.mode === "down" && v.remainingMs !== null) setReadout(fmtDuration(v.remainingMs));
  else if (v.mode === "up") setReadout(fmtDuration(v.elapsedMs, true));
  else setReadout(v.timer.mode === "down" && v.timer.targetMs ? fmtDuration(v.timer.targetMs) : "00:00.00");

  // a RUNNING count-up shows hundredths — drive those from rAF (the 10x/sec device
  // tick is too coarse: it made the centiseconds jump in steps of ~10). Cache the
  // live session so the frame loop can recompute elapsed with the engine's formula,
  // and start the loop only when there is something to animate.
  liveUpSession = (v.state === "running" && v.mode === "up") ? (v.timer.liveSession ?? null) : null;
  if (liveUpSession && !rafId) rafId = requestAnimationFrame(readoutFrame);

  const act = bigButtonAction(v.state);
  elBigLabel.textContent = v.state === "finished" ? "↻" : GLYPH[act];
  // The label tells the truth about THIS press: no static start/stop lie.
  elBigWord.textContent = v.state === "finished" ? "Repeat" : WORD[act];
  elBig.setAttribute("aria-label", `${elBigWord.textContent.toLowerCase()} ${v.timer.name}`);

  // Save banks the run to history and Discard throws it away. Both need a run to act on, and
  // a finished round can't be thrown away: reset() saves it, which is not what Discard says.
  elFinish.disabled = v.locked || !hasRun;
  elReset.disabled = elFinish.disabled || v.state === "finished";

  if (v.state === "ready") showSub("Tap the card to start");
  else if (v.state === "running") showSub(v.mode === "down" ? "Counting down" : "Counting up");
  else if (v.state === "paused") showSub("Paused");
  else if (v.state === "finished") {
    // NOT "saved": a finished round is still only timer.liveSession and is absent from
    // the card's total until an exit path banks it (repeat or Save).
    showSub("Time's up. Tap to repeat, or save it");
    const key = v.timer.id + ":" + (v.timer.liveSession?.id ?? "");
    if (alarmedFor !== key) {
      alarmedFor = key; lastChimeAt = Date.now(); playAlarm(v.alarmStyle);
      notifyFinished(v);
      markLive();
    } else if (v.alarmStyle !== "blip" && v.alarmStyle !== "silent" && Date.now() - lastChimeAt >= CHIME_EVERY_MS) {
      lastChimeAt = Date.now(); playAlarm(v.alarmStyle); // the tick re-renders while finished, so this re-begs
    }
  }
  if (v.state !== "ready" || saved.timer !== v.timer.id) saved = { timer: "", say: "" };
  announce(`${saved.say}${v.card!.name}. ${v.timer.name}. ${elSub.textContent}`);
  return v;
}

/** Nothing to run: every control that needs a timer goes quiet. */
function idle(sub: string, why: string) {
  showSub(sub);
  elBigLabel.textContent = ""; elBigWord.textContent = "";
  elBig.setAttribute("aria-label", why);
  elBig.disabled = elFinish.disabled = elReset.disabled = true;
}

/** The pad shows the loaded card's art under its glass, and the run in its ring: a
 *  countdown drains it, a stopwatch fills it once a minute. */
function renderPad(v: SlotView) {
  const sig = v.card ? JSON.stringify([v.card.id, v.card.color, v.card.foil, v.card.texture, v.card.emblem, v.card.name[0]]) : "";
  if (sig !== padSig) {
    padSig = sig;
    elPadArt.replaceChildren(...(v.card ? [art(v.card)] : []));
  }
  const target = v.timer?.liveSession?.targetMs ?? 0;
  const p = v.state === "finished" || v.state === "ready" ? 1
    : v.mode === "down" && target ? (v.remainingMs ?? 0) / target
    : v.mode === "up" ? (v.elapsedMs % 60000) / 60000 : 0;
  elPad.style.setProperty("--p", p.toFixed(4));
}

// ── the timer keys ──────────────────────────────────────────────
// The keys change on user action, not on the clock — but renderDevice runs 10×/sec while
// a timer runs. Rebuilding then is not just wasted DOM: it swaps out a key BETWEEN a
// pointerdown and its pointerup, so the click never lands. Rebuild only on real change.
let rackSig = "";
function renderTimerKeys(v: SlotView) {
  const sig = v.card!.id + "#" + (v.timer?.id ?? "") + "#" + v.timers.map(t =>
    [t.id, t.name, t.mode, t.targetMs, t.liveSession?.id ?? "", t.liveSession?.pausedAt ?? ""].join("~")).join("|");
  if (sig === rackSig) return;
  rackSig = sig;
  const cardId = v.card!.id;
  const keys = v.timers.map(t => timerKey(t, v.timer?.id === t.id));
  if (v.timers.length < MAX_TIMERS) {
    const li = el("li", "tkey add");
    li.append(button("t-main", "+ Add timer", "add a timer to this card", () => { sndClick(); openHeld(cardId, { form: "new" }); }));
    keys.push(li);
  }
  elTimerList.replaceChildren(...keys);
}

function timerKey(t: Timer, active: boolean): HTMLElement {
  const li = el("li", "tkey" + (active ? " active" : ""));
  const main = button("t-main", "", `switch to ${t.name}`, async () => {
    sndTick();
    const v = await renderDevice(await inTurn(() => dev.switchTimer(t.id)));
    if (v) markLive();
  });
  if (active) main.setAttribute("aria-current", "true");
  const held = t.liveSession?.pausedAt != null;
  main.append(el("i", "led"), el("span", "t-nm", t.name),
    el("span", "t-cfg", held ? `held ${fmtDuration(elapsed(t.liveSession!, Date.now()))}`
                             : t.mode === "down" && t.targetMs ? fmtDuration(t.targetMs) : "stopwatch"));
  li.append(main, button("t-edit", "✎", `edit timer ${t.name}`, () => { sndClick(); openHeld(t.cardId, { form: t.id }); }));
  return li;
}

// With no card in, the keys start a quick timer on the automatic "Quick" card.
const QUICK_ID = "quick";
function renderLauncher() {
  if (rackSig === "launcher") return;
  rackSig = "launcher";
  const key = (glyph: string, label: string, mode: TimerMode) => {
    const li = el("li", "tkey quick");
    const b = button("t-main", "", `start a quick ${label.toLowerCase()}`, () => { sndTick(); quickStart(mode); });
    b.append(el("i", "t-glyph", glyph), el("span", "t-nm", label), el("span", "t-cfg", "quick"));
    li.append(b);
    return li;
  };
  elTimerList.replaceChildren(key("▲", "Stopwatch", "up"), key("▼", "Countdown", "down"));
}
async function quickStart(mode: TimerMode) {
  const isNew = await inTurn(async () => !await dev.getCard(QUICK_ID)
    && dev.createCard("Quick", { id: QUICK_ID, emblem: "⚡", color: "#8a8577", category: "quick" }));
  if (isNew) await renderAll();
  if (mode === "down") return openHeld(QUICK_ID, { form: "new", launch: true });   // it needs a length first
  await inTurn(async () => {
    const sw = (await dev.listTimers(QUICK_ID)).find(t => t.mode === "up")
      ?? await dev.addTimer(QUICK_ID, { name: "Stopwatch", mode: "up" });
    await dev.setNextTimer(QUICK_ID, sw.id);
  });
  flyTap(QUICK_ID, "click");
}

// ── controls ────────────────────────────────────────────────────
elBig.onclick = async () => {
  sndDome();
  // ask for notification permission from a real press — never at load, and only once
  if (window.Notification?.permission === "default") Notification.requestPermission().catch(() => {});
  const wasFinished = live.view?.state === "finished";
  await renderDevice(await onScreen(() => dev.press()));
  // a press only moves the screen, except that leaving `finished` banks the round,
  // which DOES change the card's total
  if (wasFinished) await renderAll(); else markLive();
};
elFinish.onclick = async () => {
  sndBank();
  const run = live.view, now = await onScreen(() => dev.finish());
  alarmedFor = null;
  if (run?.timer && now.timer?.id === run.timer.id) saved = { timer: run.timer.id, say: `Saved ${fmtDuration(run.elapsedMs)}. ` };
  await renderAll();
};
elReset.onclick = async () => { sndClick(); await discardWithUndo(); alarmedFor = null; };
elClear.onclick = async () => { sndEject(); await onScreen(() => dev.eject()); await renderAll(); };
elLock.onclick = async () => { sndLatch(); await onScreen(() => dev.lock()); await renderDevice(); };

// ── the lock demands attention: poking a frozen control jolts the latch, flashes the
// pad's bar and buzzes "no". Disabled controls don't fire clicks, so catch the attempt
// at the capture phase and answer it physically.
let lockScoldAt = 0;
export function scoldLock() {
  const now = Date.now();
  if (now - lockScoldAt < 260) return;   // one jolt per poke, don't stack
  lockScoldAt = now;
  replay(elLock, "scold"); replay(elPad, "denied");
  setTimeout(() => { elLock.classList.remove("scold"); elPad.classList.remove("denied"); }, 500);
  sndDenied();
  // its own live region: the tick rewrites #lcd-say ten times a second. Emptied first, or
  // a second refusal would be the same text and go unsaid.
  const say = $("lock-say");
  say.textContent = "";
  setTimeout(() => { say.textContent = "Locked. Unlock the machine first"; }, 60);
}
elDevice.addEventListener("click", (e) => {
  if (!isLocked() || !(e.target as HTMLElement).closest(".tkey")) return;
  e.stopPropagation(); e.preventDefault();       // keyboard presses land here too
  scoldLock();
}, true);
elDevice.addEventListener("pointerdown", (e) => {
  if (isLocked() && (e.target as HTMLElement).closest(".skey")) scoldLock();
}, true);

document.addEventListener("keydown", (e) => {
  const t = e.target as HTMLElement | null;
  if (e.repeat && t === elBig && (e.key === "Enter" || e.code === "Space")) { e.preventDefault(); return; }   // held down is one press
  if (e.code !== "Space" || document.querySelector("dialog[open]")) return;
  // Space IS the big button — live even while locked. But it must not steal the key from
  // a focused control (Space is how you activate a button), and while a paper is out
  // Space belongs to the paper: scrolling it, or pressing its printed keys.
  if (t && t !== elBig && t.closest("button, input, select, textarea, [contenteditable]")) return;
  if (isPaperOut()) return;
  e.preventDefault();
  if (!e.repeat) elBig.click();
});

// ── the tick: re-render 10×/sec so a running or finished readout advances ──
// It reads the CACHED state rather than querying storage: asking "is anything running?"
// cost three IndexedDB transactions, and renderDevice then asked the same question again
// — 60 transactions/second while running, and 30/second forever on an idle page left
// open all day. Every action ends in renderDevice/renderAll, so the cache can only be
// stale in one direction: running → finished, which is polled.
setInterval(() => {
  if (isNewDay(Date.now())) renderAll().catch(e => console.error("repaint at midnight failed", e));   // left open overnight
  const s = live.view?.state;
  if (s === "running" || s === "finished") renderDevice();
}, 100);

// Coming back to the tab: hidden tabs clamp setInterval to ~1/sec, so a countdown that
// ended while away should be shown — and rung — the instant we're looked at again.
document.addEventListener("visibilitychange", () => { if (!document.hidden) { resumeAudio(); renderDevice(); } });

// The stopwatch's hundredths, at display refresh rate, recomputed with the engine's exact
// formula. The loop parks itself when no stopwatch is running; renderDevice restarts it.
function readoutFrame() {
  if (!liveUpSession) { rafId = 0; return; }
  setReadout(fmtDuration(elapsed(liveUpSession, Date.now()), true));
  rafId = requestAnimationFrame(readoutFrame);
}

/** Storage itself is unavailable (private browsing, a blocked IndexedDB, an evicted
 *  origin): say so on the screen, where the user is already looking, instead of sitting
 *  there as a half-built machine. */
export function showStorageFailure() {
  elDevice.dataset.state = "empty";
  elCardName.textContent = "No card";
  setReadout("--:--");
  idle("Storage is unavailable. Is this a private window?", "storage unavailable");
  elClear.disabled = true;
}
