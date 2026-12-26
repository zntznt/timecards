// The Setup sheet: Supabase sync, export and import.

import { dev, inTurn, renderAll } from "./state.ts";
import { $, isoDate } from "./ui.ts";
import { readBackup } from "../core/backup.ts";
import { sndClick } from "./sound.ts";
import { canTilt, isTilting, startTilt, stopTilt } from "./tilt.ts";

export function fillSettings() {
  $<HTMLInputElement>("sb-url").value = localStorage.getItem("tc_sb_url") ?? "";
  $<HTMLInputElement>("sb-key").value = localStorage.getItem("tc_sb_key") ?? "";
  const where = localStorage.getItem("tc_sb_url")
    ? "CURRENTLY SYNCING TO SUPABASE."
    : "CURRENTLY LOCAL ONLY (THIS BROWSER).";
  // Say plainly how durable "local" is — "best-effort" storage can be evicted.
  const durable = storagePersisted === null ? "" : storagePersisted
    ? "  ・ STORAGE: PERSISTENT."
    : "  ・ STORAGE: BEST-EFFORT — PRINT A BACKUP.";
  $("sb-status").textContent = where + durable;
  $("tilt-setup").hidden = !canTilt() && !isTilting();
  showTilt();
}

function showTilt(problem?: string | void) {
  $("tilt-key").textContent = isTilting() ? "KEEP THE LIGHT STILL" : "LET THE LIGHT FOLLOW";
  $("tilt-status").textContent = problem || (isTilting()
    ? "THE LIGHT IS FOLLOWING YOUR PHONE. TILT IT."
    : "TILT YOUR PHONE TO MOVE THE LIGHT ACROSS YOUR CARDS.");
}
$("tilt-key").onclick = async () => {
  sndClick();
  const key = $<HTMLButtonElement>("tilt-key");
  if (isTilting()) { stopTilt(); return showTilt(); }
  key.disabled = true;
  const problem = await startTilt();
  key.disabled = false;
  showTilt(problem);
};

// Ask once for durable storage, and remember what the browser said (the sheet is
// only filled when it prints, so this must not wait until then).
let storagePersisted: boolean | null = null;
navigator.storage?.persisted?.().then(async (p) => {
  storagePersisted = p || await (navigator.storage.persist?.() ?? Promise.resolve(false));
}).catch(() => {});

// ── backup: export / import the whole dataset from the settings sheet ──
$("sb-export").onclick = async () => {
  sndClick();
  try {
    const dump = await inTurn(() => dev.exportAll());
    const url = URL.createObjectURL(new Blob([JSON.stringify(dump, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url; a.download = `timecards-${isoDate(Date.now())}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    $("sb-status").textContent = `EXPORTED ${dump.cards.length} CARDS ・ ${dump.sessions.length} SESSIONS.`;
    await renderAll().catch(() => {});   // it may have finished a Save that was cut off
  } catch (e) {
    $("sb-status").textContent = "EXPORT FAILED — " + (e instanceof Error ? e.message : String(e));
  }
};
$("sb-import-key").onclick = () => { sndClick(); $<HTMLInputElement>("sb-import").click(); };
$<HTMLInputElement>("sb-import").onchange = async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  let started = false;
  try {
    const data = readBackup(await file.text());
    started = true;
    const counts = await inTurn(() => dev.restore(data));
    $("sb-status").textContent = (counts.cards + counts.timers + counts.sessions
      ? `IMPORTED ${counts.cards} CARDS ・ ${counts.timers} TIMERS ・ ${counts.sessions} SESSIONS.`
      : "THAT BACKUP IS EMPTY. YOUR CARDS AND HISTORY ARE AS THEY WERE"
        + (counts.running !== "kept" && data.slot && !data.slot.cardId ? ", AND THE MACHINE IS EMPTY, AS IN THE BACKUP." : "."))
      + { kept: " YOUR TIMER KEPT RUNNING, SO ITS CARD STAYED IN.", ended: " THE RUN YOU HAD GOING WAS ALREADY SAVED, SO IT ENDED.", none: "" }[counts.running]
      + (counts.runsLeftOut ? ` UNFINISHED RUNS WITH TIME THAT IS ONLY IN THE FILE: ${counts.runsLeftOut}.` : "");
    await renderAll();
  } catch (err) {
    // never an alert() — the message belongs on the paper the user is reading
    $("sb-status").textContent = "IMPORT FAILED — " + (err instanceof Error ? err.message : String(err))
      + (started ? ". SOME OF IT MAY BE IN. IMPORT IT AGAIN TO FINISH." : ". NOTHING WAS CHANGED.");
    // show what did arrive, with no run counted twice; if storage is gone, there is nothing to add
    if (started) await inTurn(() => dev.settle()).then(renderAll).catch(() => {});
  } finally {
    ($("sb-import") as HTMLInputElement).value = "";   // let the same file be picked again
  }
};
$("sb-clear").onclick = () => {
  localStorage.removeItem("tc_sb_url");
  localStorage.removeItem("tc_sb_key");
  location.reload();   // re-init with IndexedDB
};
$<HTMLFormElement>("settings-form").onsubmit = (e) => {
  e.preventDefault();
  const url = $<HTMLInputElement>("sb-url").value.trim();
  const key = $<HTMLInputElement>("sb-key").value.trim();
  if (url && key) { localStorage.setItem("tc_sb_url", url); localStorage.setItem("tc_sb_key", key); }
  else { localStorage.removeItem("tc_sb_url"); localStorage.removeItem("tc_sb_key"); }
  location.reload();   // re-init with the chosen backend
};
