// Undo, for deletes and for Discard.
//
// Deleting a card cascades its timers AND its whole history, and Discard throws a run
// away, neither with any other way back. Rather than invent a trash can, we snapshot the
// affected rows FIRST and offer them back for a few seconds: Device.importAll upserts by id.
//
// Two rules hold for every restore. It never leaves a second timer running, and it never
// invents time: whatever passed between the delete and the Undo does not count.

import { dev, inTurn, live, renderAll } from "./state.ts";
import { el } from "./ui.ts";
import { sndSheet } from "./sound.ts";
import { fmtDuration } from "../core/format.ts";
import { closedSince, pause, resume } from "../core/timer.ts";
import { MAX_TIMERS } from "../core/types.ts";
import type { Card, Session, SlotView, Timer, TimecardsExport } from "../core/types.ts";

const UNDO_MS = 10_000;
let undoTimer = 0;
let offered: Timer | null = null;      // the discarded run's timer, while its offer stands
const elUndo = el("div", "undo-strip");
elUndo.id = "undo-strip";
elUndo.hidden = true;
elUndo.setAttribute("role", "status");
document.body.appendChild(elUndo);

function withdraw() { clearTimeout(undoTimer); elUndo.hidden = true; offered = null; }

/** Nobody loses an offer they are reaching for. */
function expire() {
  if (elUndo.matches(":hover") || elUndo.contains(document.activeElement)) undoTimer = window.setTimeout(expire, 3000);
  else withdraw();
}
// moving on counts as letting go, even where a tap elsewhere doesn't take the focus away
document.addEventListener("pointerdown", (e) => {
  if (!elUndo.contains(e.target as Node) && elUndo.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
}, { capture: true });

/** The change is made either way: a repaint that fails must not take the offer with it. */
const repaint = (paint: () => Promise<unknown>) => paint().catch(e => console.error("repaint failed", e));

/** Offer it back. `restore` answers with a sentence if it turns out it can't. */
function offerUndo(message: string, restore: () => Promise<string | void>, after = renderAll) {
  withdraw();
  const say = el("span", "undo-msg", message);
  const btn = el("button", "undo-key", "Undo") as HTMLButtonElement;
  btn.type = "button";
  btn.onclick = async () => {
    btn.disabled = true;                // a second press would restore over whatever came next
    clearTimeout(undoTimer);
    sndSheet(1);
    let problem;
    try { problem = await inTurn(restore); }
    catch (e) {                         // the rows are only here now: keep the offer, it is safe to repeat
      console.error("undo failed", e);
      say.textContent = "That didn't work. Try again";
      btn.disabled = false;
      return;
    }
    await repaint(after);
    if (!problem) return withdraw();
    say.textContent = problem;
    btn.remove();
    undoTimer = window.setTimeout(withdraw, 4000);
  };
  elUndo.replaceChildren(say, btn);
  // a modal dialog makes everything outside it inert, so the slip has to ride inside
  (document.querySelector("dialog[open]") ?? document.body).append(elUndo);
  elUndo.hidden = false;
  undoTimer = window.setTimeout(expire, UNDO_MS);
  return btn;
}

/** Put rows back, leaving the machine as it is now unless told otherwise. */
async function putBack(rows: Partial<Pick<TimecardsExport, "cards" | "timers" | "sessions" | "slot">>, now: SlotView) {
  // a file imported meanwhile may have saved one of these runs, with less time than it had here
  const closed = closedSince(rows.timers ?? [], [...rows.sessions ?? [], ...await dev.listSessions()], Date.now());
  await dev.importAll({ version: 1, exportedAt: Date.now(), cards: [], timers: [],
    slot: { cardId: now.card?.id ?? null, activeTimerId: now.timer?.id ?? null, locked: now.locked }, ...rows, sessions: [...rows.sessions ?? [], ...closed] });
}

/** A run as it stood at `at`, running on from now only if it may. */
function thaw(run: Session, at: number, mayRun: boolean): Session {
  if (run.pausedAt !== null) return run;
  const held = pause(run, at);
  return mayRun ? resume(held, Date.now()) : held;
}

export async function deleteCardWithUndo(c: Card) {
  // snapshot BEFORE the delete — afterwards the rows are gone. Read the card again too: while
  // this waited it may have changed, or gone, and an empty Undo would replace the good one.
  const rows = await inTurn(async () => {
    const card = await dev.getCard(c.id);
    if (!card) return null;
    const kept = { card, timers: await dev.listTimers(c.id), sessions: await dev.listSessions(c.id), before: await dev.view(), at: Date.now() };
    const failed = await dev.deleteCard(c.id).then(() => false, e => { console.error("delete failed", e); return true; });
    return { ...kept, failed };
  });
  if (!rows) return;
  const { card, timers, sessions, before, at, failed } = rows;
  const wasActive = before.card?.id === c.id ? before.timer?.id ?? null : null, wasLoaded = before.card?.id === c.id;
  await repaint(renderAll);
  // even a delete that failed can be undone: these rows may be the only whole copy
  offerUndo(failed ? `Couldn't finish deleting "${card.name}"` : `Deleted "${card.name}"`, async () => {
    // Put the card back in the machine only if it was there AND nothing has replaced it,
    // or undo would throw out a running card.
    const now = await dev.view();
    const reload = wasLoaded && !now.card;
    await putBack({
      cards: [card], sessions,
      timers: timers.map(t => t.liveSession ? { ...t, liveSession: thaw(t.liveSession, at, reload && t.id === wasActive) } : t),
      ...(reload && { slot: { cardId: c.id, activeTimerId: wasActive, locked: now.locked } }),
    }, now);
  }).focus({ preventScroll: true });
}

/** `after` repaints whatever showed the timer, after the delete and again after an undo. */
export async function deleteTimerWithUndo(old: Timer, after: () => Promise<void>) {
  const rows = await inTurn(async () => {
    const t = (await dev.listTimers(old.cardId)).find(x => x.id === old.id);
    if (!t) return null;           // deleted while this waited
    const wasNext = (await dev.getCard(t.cardId))?.lastTimerId === t.id;
    await dev.deleteTimer(t.id);   // banks any in-progress run to history first
    return { t, wasNext };
  });
  if (!rows) return;
  const { t, wasNext } = rows;
  await repaint(after);
  offerUndo(`Deleted timer "${t.name}"`, async () => {
    const card = await dev.getCard(t.cardId);
    if (!card) return "Its card is gone";
    if ((await dev.listTimers(t.cardId)).filter(x => x.id !== t.id).length >= MAX_TIMERS) return `A card holds ${MAX_TIMERS} timers`;
    // Restore the CONFIG with no live session: deleteTimer already banked the run to
    // history, so bringing liveSession back would leave the same stretch of time
    // counted twice — once on the timer, once in the ledger.
    await putBack({ cards: wasNext ? [{ ...card, lastTimerId: t.id }] : [], timers: [{ ...t, liveSession: null }] }, await dev.view());
  }, after).focus({ preventScroll: true });
}

/** Throw the run away, and offer it back. A finished round is banked by reset() instead of
 *  thrown away, so there is nothing to undo. */
export async function discardWithUndo() {
  const seen = live.view?.timer?.id;
  const { v, at } = await inTurn(async () => {
    const now = { v: await dev.view(), at: Date.now() };
    if (now.v.timer?.id === seen) await dev.reset();
    return now;
  });
  await repaint(renderAll);
  if (v.timer?.id !== seen) return;     // another timer came in while this waited
  const run = v.timer?.liveSession;
  if (!run || v.locked || v.state === "finished") return;
  offerUndo(`Discarded ${fmtDuration(v.elapsedMs)}`, async () => {
    const now = await dev.view();
    const t = (await dev.listTimers(run.cardId)).find(x => x.id === run.timerId);
    if (!t) return "Its timer is gone";
    if (t.liveSession) return "It is already running again";
    await putBack({ timers: [{ ...t, liveSession: thaw(run, at, now.timer?.id === t.id) }] }, now);
  });
  offered = v.timer;
}

/** A discarded run can't come back once its timer has started a new one. */
export function withdrawStale(v: SlotView) {
  if (offered && v.timer?.id === offered.id && v.timer.liveSession) withdraw();
}

/** Bring the slip back out of a dialog that is closing, so its Undo stays reachable. */
export const rescueUndo = () => { document.body.append(elUndo); };
