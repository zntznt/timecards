// Undo for deletes.

import { dev, renderAll } from "./state.ts";
import { el } from "./ui.ts";
import { sndSheet } from "./sound.ts";
import type { Card, Timer } from "../core/types.ts";

// ── UNDO ────────────────────────────────────────────────────────
// Deleting a card cascades its timers AND its whole history, with no recovery and
// (until the settings sheet's export) no backup. Rather than invent a trash can, we
// snapshot the affected rows FIRST and offer them back for a few seconds:
// Device.importAll upserts by id, so a restore returns byte-identical data.
const UNDO_MS = 10_000;
let undoTimer = 0;
const elUndo = el("div", "undo-strip");
elUndo.id = "undo-strip";
elUndo.hidden = true;
elUndo.setAttribute("role", "status");
document.body.appendChild(elUndo);

function offerUndo(message: string, restore: () => Promise<void>) {
  clearTimeout(undoTimer);
  elUndo.innerHTML = "";
  const btn = el("button", "undo-key", "Undo") as HTMLButtonElement;
  btn.type = "button";
  btn.onclick = async () => {
    clearTimeout(undoTimer);
    elUndo.hidden = true;
    sndSheet(1);
    await restore();
    await renderAll();
  };
  elUndo.append(el("span", "undo-msg", message), btn);
  // a modal dialog makes everything outside it inert, so the slip has to ride inside
  (document.querySelector("dialog[open]") ?? document.body).append(elUndo);
  elUndo.hidden = false;
  undoTimer = window.setTimeout(() => { elUndo.hidden = true; }, UNDO_MS);
}

export async function deleteCardWithUndo(c: Card) {
  // snapshot BEFORE the delete — afterwards the rows are gone
  const timers = await dev.listTimers(c.id);
  const sessions = await dev.listSessions(c.id);
  const wasLoaded = (await dev.view()).card?.id === c.id;
  await dev.deleteCard(c.id);
  await renderAll();
  offerUndo(`Deleted "${c.name}"`, async () => {
    // Put the card back in the machine only if it was there AND nothing has replaced it;
    // otherwise restore the slot as it is now, or undo would throw out a running card.
    const now = await dev.view();
    const reload = wasLoaded && !now.card;
    await dev.importAll({ version: 1, exportedAt: Date.now(), cards: [c], timers, sessions,
                          slot: { cardId: reload ? c.id : now.card?.id ?? null,
                                  activeTimerId: reload ? c.lastTimerId ?? null : now.timer?.id ?? null, locked: now.locked } });
  });
}

export async function deleteTimerWithUndo(t: Timer) {
  const card = await dev.getCard(t.cardId);
  await dev.deleteTimer(t.id);   // banks any in-progress run to history first
  await renderAll();
  offerUndo(`Deleted timer "${t.name}"`, async () => {
    // Restore the CONFIG with no live session: deleteTimer already banked the run to
    // history, so bringing liveSession back would leave the same stretch of time
    // counted twice — once on the timer, once in the ledger.
    const restored: Timer = { ...t, liveSession: null };
    // leave the slot exactly as it is; only the timer row is coming back
    const now = await dev.view();
    await dev.importAll({ version: 1, exportedAt: Date.now(), cards: card ? [card] : [],
                          timers: [restored], sessions: [],
                          slot: { cardId: now.card?.id ?? null, activeTimerId: now.timer?.id ?? null, locked: now.locked } });
  });
}

/** Bring the slip back out of a dialog that is closing, so its Undo stays reachable. */
export const rescueUndo = () => { document.body.append(elUndo); };
