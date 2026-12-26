// The printer: today's receipt, the detailed statement and the Setup sheet, all
// feeding from the one mouth along the machine's top edge.

import { dev } from "./state.ts";
import { $, el, isoDate, reducedMotion, shortDur } from "./ui.ts";
import { sndClick, sndCut, sndPrint, sndTick } from "./sound.ts";
import { fillSettings } from "./settings.ts";
import { tear, tearAt } from "./physics.ts";
import { fmtDuration } from "../core/format.ts";
import { elapsed } from "../core/timer.ts";
import * as Stats from "../core/stats.ts";

// ── THE PRINTER (from the mock, faithfully) ─────────────────────
// One mouth, one paper out at a time: a paper that is out is always cut first.
// A print freezes the app's data onto the paper at THAT moment; the at-rest stub
// hides while a paper is out (it has BECOME the paper) and feeds back after a cut.
const elPrinter = $("printer");
const elPaperReport = $("paper-report");
const elPaperSettings = $("paper-settings");
const elPaperDetailed = $("paper-detailed");
const elStub = elPrinter.querySelector(".pr-stub") as HTMLElement;
type PaperKind = "report" | "settings" | "detailed";
let paperOut: PaperKind | null = null;
export const isPaperOut = () => paperOut !== null;
let printBusy = false;
const paperEl = (k: PaperKind) =>
  k === "report" ? elPaperReport : k === "settings" ? elPaperSettings : elPaperDetailed;

// Seeing paper arrive says enough; a screen reader is told what came out, or that it went.
const NAMES: Record<PaperKind, string> = { report: "Receipt", detailed: "Statement", settings: "Setup sheet" };
const say = (what: string) => { $("print-say").textContent = what; };
const page = () => `Page ${pdPage} of ${pdPageEls.length}: ${pdPageEls[pdPage - 1]?.querySelector(".p-lbl")?.textContent}`;
function sayPrinted(kind: PaperKind) {
  const n = $("s-count").textContent;
  say(`${NAMES[kind]} printed` + (kind === "detailed" ? `. ${page()}`
    : kind === "report" ? `. ${n} ${n === "1" ? "item" : "items"}, total today ${$("s-total").textContent}` : ""));
}

function randTilt(): string { // a cut sheet drifts with a small random tilt — light paper
  const deg = 2 + Math.random() * 4;
  return (Math.random() < 0.5 ? -deg : deg).toFixed(2) + "deg";
}
function feedStubBack(done: () => void) {
  elPrinter.classList.remove("paper-is-out");
  if (reducedMotion()) { done(); return; }
  elStub.classList.remove("feeding"); void elStub.offsetWidth; elStub.classList.add("feeding");
  sndPrint();
  elStub.addEventListener("animationend", () => { elStub.classList.remove("feeding"); done(); }, { once: true });
}
async function printPaper(kind: PaperKind) {
  printBusy = true;
  try {
    if (kind === "report") await renderStats();     // freeze the data onto the paper NOW
    else if (kind === "detailed") await renderDetailed();
    else fillSettings();
  } catch (e) {
    // A storage failure while composing the paper must not leave the printer jammed:
    // printBusy stuck true blocks every print key — including SETUP, the only way
    // back to the sync settings that may have caused it.
    console.error("print failed", e);
    say(`${NAMES[kind]} couldn't be printed`);
    printBusy = false;
    elPrinter.classList.remove("printing", "paper-is-out");
    return;
  }
  elPrinter.classList.add("printing", "paper-is-out");
  window.scrollTo({ top: 0 });   // the mouth is at the top; show the paper leaving it
  const el = paperEl(kind);
  el.hidden = false;
  el.classList.remove("cut");
  el.classList.remove("spooling"); void el.offsetWidth; el.classList.add("spooling");
  sndPrint();
  setTimeout(() => { elPrinter.classList.remove("printing"); paperOut = kind; sayPrinted(kind); ready(); }, 750);
}
/** Off the machine: ready for the next print, with nothing left of a pull. */
function putAway(el: HTMLElement) {
  el.hidden = true;
  el.classList.remove("cut", "spooling", "torn");
  el.style.transform = "";
  for (const v of ["--pull-x", "--pull-y", "--lean"]) el.style.removeProperty(v);
  paperOut = null;
}
function cutPaper() {
  if (!paperOut) return;
  printBusy = true;
  say(`${NAMES[paperOut]} put away`);
  const el = paperEl(paperOut);
  // the scissors go with the paper: leave the keyboard on the key that prints another
  if (el.querySelector(":focus-visible")) $(`print-${paperOut}`).focus({ preventScroll: true });
  if (!el.classList.contains("torn")) sndCut();   // torn by hand: heard already
  if (reducedMotion()) {
    putAway(el); feedStubBack(ready);
    return;
  }
  el.style.setProperty("--fall-tilt", randTilt());
  el.classList.remove("spooling");
  el.classList.add("cut");
  el.addEventListener("animationend", () => {
    putAway(el);
    feedStubBack(ready);
  }, { once: true });
}
// The click that ends a pull is not a press. It comes at once or, from a finger, not at all, so
// stop looking out for it: a screen reader's press may be a click with no pointerdown before it.
let ignoreUntil = 0;
// A key pressed while paper is still moving is remembered, not swallowed.
let next: PaperKind | null = null;
function ready() {
  printBusy = false;
  const kind = next; next = null;
  if (kind) act(kind);
}
/** The same key again cuts the paper; another key cuts it and prints its own. */
function act(kind: PaperKind) {
  if (printBusy) { next = kind; return; }
  if (!paperOut) { printPaper(kind); return; }
  if (paperOut !== kind) next = kind;
  cutPaper();
}
function pressPrintKey(kind: PaperKind) { sndClick(); act(kind); }
$("print-report").onclick = () => pressPrintKey("report");
$("print-detailed").onclick = () => pressPrintKey("detailed");
$("print-settings").onclick = () => pressPrintKey("settings");
// Enter held on the scissors goes on to the print key, which has the focus next: one press, one cut
document.querySelector<HTMLElement>(".print-keys")!.addEventListener("keydown", (e) => { if (e.repeat && e.key === "Enter") e.preventDefault(); });
// the printed ✂ CUT buttons on the papers themselves
document.querySelectorAll<HTMLButtonElement>("[data-cut]").forEach(b => {
  b.onclick = (e) => {
    if (printBusy || !paperOut || !paperEl(paperOut).contains(b)) return;   // each cuts its own sheet
    if (!(b === elPull && performance.now() < ignoreUntil && e.detail)) cutPaper();   // detail 0: the keyboard
  };
});

// ── pulling the receipt off by its scissors line ────────────────
// It stretches and leans to the hand, tears at the mouth past TEAR_AT, then hangs from the
// hand until it is let go. Let go sooner and it springs back. A plain press still cuts it.
const elPull = elPaperReport.querySelector(".p-end") as HTMLButtonElement;
const SHAKY = 14;     // less than this is still a press, by a finger or an unsteady hand
let grab: { id: number; x: number; y: number; at: number; moved: boolean; torn: boolean } | null = null;
elPull.addEventListener("pointerdown", (e) => {
  if (!grab) ignoreUntil = 0;
  if (grab || printBusy || paperOut !== "report" || e.button) return;
  grab = { id: e.pointerId, x: e.clientX, y: e.clientY, at: tearAt(innerHeight - e.clientY), moved: false, torn: false };
  elPull.setPointerCapture(e.pointerId);
});
elPull.addEventListener("pointermove", (e) => {
  if (grab?.id !== e.pointerId) return;
  const dx = e.clientX - grab.x, dy = e.clientY - grab.y, sheet = elPaperReport;
  if (!grab.moved) {
    if (Math.hypot(dx, dy) < SHAKY) return;
    if (printBusy || paperOut !== "report") { grab = null; return; }   // it went while the hand rested on it
    grab.moved = printBusy = true;   // a key pressed meanwhile waits, as when printing
    ignoreUntil = Infinity;
    sheet.classList.remove("spooling");
  }
  const { torn, stretch, lean } = tear(dx, dy, grab.at);
  if (torn && !grab.torn) {
    grab.torn = true;
    if (reducedMotion()) return letGo();
    sndCut();
    sheet.classList.add("torn");
  }
  if (reducedMotion()) return;
  if (!grab.torn) { sheet.style.transform = `rotate(${lean / 2}deg) scaleY(${1 + stretch})`; return; }
  sheet.style.setProperty("--pull-x", `${dx}px`); sheet.style.setProperty("--pull-y", `${dy}px`); sheet.style.setProperty("--lean", `${lean}deg`);
  sheet.style.transform = "translate(var(--pull-x), var(--pull-y)) rotate(var(--lean))";
});
function letGo() {
  const g = grab; grab = null;
  if (!g?.moved) return;
  if (g.torn) return cutPaper();
  const sheet = elPaperReport, from = sheet.style.transform;
  sheet.style.transform = "";
  if (reducedMotion()) return ready();
  sheet.animate([{ transform: from || "none" }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(.3,1.7,.5,1)" }).finished.finally(ready);
}
for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) elPull.addEventListener(type, (e) => {
  if (ignoreUntil) ignoreUntil = performance.now() + 400;
  if (grab?.id === e.pointerId) letGo();
});
window.addEventListener("blur", letGo);

// ── the DETAILED report: overview / one page per card / session log ──
let pdPage = 1;
let pdPageEls: HTMLElement[] = [];
const LOG_ROWS = 12, FEW_PAGES = 5;            // up to this many, Next is quick enough
const pdMonths = new Map<string, number>();    // each month in the log, and the page it begins on
const elJump = $<HTMLSelectElement>("pd-jump");
elJump.onchange = () => { sndTick(); showPdPage(pdMonths.get(elJump.value) ?? 1); say(page()); };
const inDays = (n: number) => `${n} DAY${n === 1 ? "" : "S"}`;
function pdRow(label: string, value: string): HTMLElement {
  const r = el("div", "p-row");
  r.append(el("span", "", label), el("b", "", value));
  return r;
}
function showPdPage(n: number) {
  pdPage = Math.max(1, Math.min(pdPageEls.length, n));
  // the month at the top of the page, unless the one just picked begins further down it
  if (pdMonths.get(elJump.value) !== pdPage) elJump.value = pdPageEls[pdPage - 1]?.querySelector(".pd-day")?.textContent?.slice(0, 7) ?? "";
  const host = $("pd-pages"); host.innerHTML = "";
  if (pdPageEls[pdPage - 1]) host.appendChild(pdPageEls[pdPage - 1]);
  $("pd-pgno").textContent = String(pdPage);
  $("pd-pgtotal").textContent = String(pdPageEls.length);
  // aria-disabled, not disabled: switching off the button in use leaves the keyboard nowhere
  $("pd-prev").setAttribute("aria-disabled", String(pdPage === 1));
  $("pd-next").setAttribute("aria-disabled", String(pdPage === pdPageEls.length));
}
function turnPage(by: 1 | -1) {
  if (!pdPageEls[pdPage - 1 + by]) return;
  sndTick();
  showPdPage(pdPage + by);
  say(page());
}
$("pd-prev").onclick = () => turnPage(-1);
$("pd-next").onclick = () => turnPage(1);

async function renderDetailed() {
  const { sessions, cards, timers, now } = await dev.statsData();
  const d = new Date(now);
  $("pd-stamp").textContent = `${isoDate(now)}  ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const pages: HTMLElement[] = [];
  const st = Stats.streaks(sessions, now);
  const total = Stats.totalMs(sessions, now);
  const sparse = sessions.length < 10 || st.activeDays < 7;   // young accounts get honesty, not noise

  const cols = (data: Array<{ label: string; ms: number; hot?: boolean }>) => {
    const host = el("div", "pd-cols");
    const max = Math.max(1, ...data.map(x => x.ms));
    for (const x of data) {
      const col = el("div", "pd-col" + (x.hot ? " hot" : ""));
      const bar = document.createElement("i");
      bar.style.height = `${Math.round((x.ms / max) * 100)}%`;
      col.append(bar, el("b", "", x.label));
      host.appendChild(col);
    }
    return host;
  };

  // ── page 1: SUMMARY — the account header ──
  const p1 = el("div", "");
  p1.appendChild(el("h3", "p-lbl", "SUMMARY"));
  const since = sessions.length ? isoDate(Math.min(...sessions.map(x => x.startedAt))) : "—";
  let longestMs = 0, longestAt = 0;
  for (const sn of sessions) { const ms = elapsed(sn, now); if (ms > longestMs) { longestMs = ms; longestAt = sn.startedAt; } }
  p1.append(
    pdRow("SINCE", since),
    pdRow("TOTAL TRACKED", shortDur(total)),
    pdRow("SESSIONS", String(sessions.length)),
    pdRow("ACTIVE DAYS", String(st.activeDays)),
    pdRow("AVG / ACTIVE DAY", shortDur(total / Math.max(1, st.activeDays))),
    pdRow("AVG SESSION", shortDur(total / Math.max(1, sessions.length))),
    pdRow("LONGEST SESSION", longestMs ? `${fmtDuration(longestMs)} (${isoDate(longestAt)})` : "—"),
    pdRow("STREAK", inDays(st.current)),
    pdRow("BEST STREAK", inDays(st.longest)),
  );
  pages.push(p1);

  // ── page 2: RHYTHM — when the practice happens ──
  const p2 = el("div", "");
  p2.appendChild(el("h3", "p-lbl", "RHYTHM"));
  if (sparse) {
    p2.appendChild(el("div", "pd-note", "not enough data yet ・ keep tracking"));
  } else {
    const WD = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
    const wd = new Array(7).fill(0);
    const HB = ["0-4", "4-8", "8-12", "12-16", "16-20", "20-24"];
    const hb = new Array(6).fill(0);
    for (const sn of sessions) {
      const t = new Date(sn.startedAt); const ms = elapsed(sn, now);
      wd[(t.getDay() + 6) % 7] += ms;
      hb[Math.min(5, Math.floor(t.getHours() / 4))] += ms;
    }
    const topWd = wd.indexOf(Math.max(...wd)), topHb = hb.indexOf(Math.max(...hb));
    p2.appendChild(cols(WD.map((label, i) => ({ label, ms: wd[i], hot: i === topWd }))));
    p2.appendChild(el("h3", "p-lbl", "TIME OF DAY"));
    p2.appendChild(cols(HB.map((label, i) => ({ label, ms: hb[i], hot: i === topHb }))));
    const HBN = ["NIGHT", "DAWN", "MORNING", "AFTERNOON", "EVENING", "LATE"];
    p2.appendChild(el("div", "pd-note", `MOST ACTIVE: ${WD[topWd]} ・ ${HBN[topHb]}`));
  }
  pages.push(p2);

  // ── page 3: TREND — is it growing? ──
  const p3 = el("div", "");
  p3.appendChild(el("h3", "p-lbl", "TREND ・ 8 WEEKS"));
  if (sparse) {
    p3.appendChild(el("div", "pd-note", "not enough data yet ・ keep tracking"));
  } else {
    const weekStart = (ms: number) => {
      const w = new Date(ms); w.setHours(0, 0, 0, 0);
      w.setDate(w.getDate() - ((w.getDay() + 6) % 7));
      return w.getTime();
    };
    const thisWk = weekStart(now);
    const WEEK = 7 * 24 * 3600 * 1000;
    const weeks = new Array(8).fill(0);
    for (const sn of sessions) {
      const idx = Math.round((thisWk - weekStart(sn.startedAt)) / WEEK);
      if (idx >= 0 && idx < 8) weeks[7 - idx] += elapsed(sn, now);
    }
    p3.appendChild(cols(weeks.map((ms, i) => ({ label: i === 7 ? "NOW" : `-${7 - i}W`, ms, hot: i === 7 }))));
    const delta = weeks[6] > 0 ? Math.round(((weeks[7] - weeks[6]) / weeks[6]) * 100) : null;
    p3.appendChild(el("div", "pd-note",
      delta === null ? "THIS WEEK (in progress)" : `THIS WEEK vs LAST: ${delta >= 0 ? "+" : ""}${delta}% (in progress)`));
  }
  pages.push(p3);

  // ── page 4: ALLOCATION — where the time goes, and where it's drifting ──
  const p4 = el("div", "");
  p4.appendChild(el("h3", "p-lbl", "ALLOCATION"));
  const wkStartMs = (() => { const w = new Date(now); w.setHours(0,0,0,0); w.setDate(w.getDate() - ((w.getDay() + 6) % 7)); return w.getTime(); })();
  const byCard = Stats.totalsByCard(sessions, cards, timers, now);
  const wkByCard = new Map<string, number>();
  for (const sn of sessions) if (sn.startedAt >= wkStartMs)
    wkByCard.set(sn.cardId, (wkByCard.get(sn.cardId) ?? 0) + elapsed(sn, now));
  if (!byCard.length) p4.appendChild(el("div", "pd-note", "no tracked time yet"));
  for (const c of byCard) {
    const pct = total ? Math.round((c.ms / total) * 100) : 0;
    const head = el("div", "bd-card-head");
    const bar = document.createElement("u"); const fill = document.createElement("i");
    fill.style.width = `${pct}%`; bar.appendChild(fill);
    head.append(el("span", "", c.name), bar, el("b", "", `${pct}% ・ wk ${shortDur(wkByCard.get(c.cardId) ?? 0)}`));
    p4.appendChild(head);
  }
  pages.push(p4);

  // ── pages 5+: the LOG, grouped by day, chunked ──
  const recents = Stats.recent(sessions, cards, timers, now, sessions.length);
  const chunks: Array<typeof recents> = [];
  for (let i = 0; i < recents.length; i += LOG_ROWS) chunks.push(recents.slice(i, i + LOG_ROWS));
  pdMonths.clear();
  if (!chunks.length) {
    const pl = el("div", "");
    pl.append(el("h3", "p-lbl", "SESSION LOG"), el("div", "pd-note", "no sessions yet"));
    pages.push(pl);
  }
  chunks.forEach((chunk, ci) => {
    const pl = el("div", "");
    pl.appendChild(el("h3", "p-lbl", `SESSION LOG (${ci + 1}/${chunks.length})`));
    const from = ci * LOG_ROWS + 1, to = from + chunk.length - 1;
    pl.appendChild(el("div", "pd-note", `${from === to ? `SESSION ${from}` : `SESSIONS ${from}-${to}`} OF ${recents.length}`));
    let lastDay = "";
    for (const r of chunk) {
      const day = isoDate(r.session.startedAt), month = day.slice(0, 7);
      if (!pdMonths.has(month)) pdMonths.set(month, pages.length + 1);
      if (day !== lastDay) { lastDay = day; pl.appendChild(el("div", "pd-day", day)); }
      const when = new Date(r.session.startedAt);
      const sub = el("div", "pd-sub");
      sub.append(
        el("span", "", `${String(when.getHours()).padStart(2, "0")}:${String(when.getMinutes()).padStart(2, "0")}  ${r.cardName}/${r.timerName}`),
        el("span", "", fmtDuration(r.ms)),
      );
      pl.appendChild(sub);
    }
    pages.push(pl);
  });

  elJump.hidden = chunks.length <= FEW_PAGES;
  elJump.replaceChildren(new Option("MONTH", ""), ...[...pdMonths.keys()].map(m => new Option(m, m)));
  pdPageEls = pages;
  showPdPage(1);
}

// ── stats rendering ─────────────────────────────────────────────
async function renderStats() {
  const { sessions, cards, timers, now } = await dev.statsData();
  const d = new Date(now);
  $("s-stamp").textContent = `${isoDate(now)}  ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

  const today = sessions.filter(sn => Stats.countsToday(sn, now))
    .sort((a, b) => a.startedAt - b.startedAt);
  const cardName = new Map(cards.map(c => [c.id, c.name]));
  const timerName = new Map(timers.map(t => [t.id, t.name]));

  // today's sessions are the receipt's LINE ITEMS
  const items = $("s-items"); items.innerHTML = "";
  for (const sn of today) {
    const li = el("li", "recent-item");
    li.append(el("span", "", `${cardName.get(sn.cardId) ?? sn.cardId} / ${timerName.get(sn.timerId) ?? "(deleted)"}`),
              el("span", "r-ms", fmtDuration(elapsed(sn, now))));
    items.appendChild(li);
  }
  // a live run is on the tape too, marked — the receipt must agree with the LCD
  const v = await dev.view();
  const run = v.timer?.liveSession;
  // one that started before midnight will be saved under that day, so it isn't in today's total
  const live = run && Stats.countsToday(run, now) ? v.elapsedMs : 0;
  if (run && v.elapsedMs) {
    const state = v.state === "finished" ? "time's up" : v.state;
    const li = el("li", "recent-item r-live");
    li.append(el("span", "", `▸ ${v.card!.name} / ${v.timer!.name} (${state}${live ? "" : `, counts for ${isoDate(run.startedAt)}`})`),
              el("span", "r-ms", fmtDuration(v.elapsedMs)));
    items.appendChild(li);
  }
  if (!today.length && !live) items.appendChild(el("li", "stats-empty", "no sessions yet today"));

  $("s-count").textContent = String(today.length + (live ? 1 : 0));
  const totalToday = today.reduce((a, sn) => a + elapsed(sn, now), 0) + live;
  $("s-total").textContent = fmtDuration(totalToday);

  // BY CARD — today only
  const bd = $("s-breakdown"); bd.innerHTML = "";
  const perCard = new Map<string, number>();
  for (const sn of today) perCard.set(sn.cardId, (perCard.get(sn.cardId) ?? 0) + elapsed(sn, now));
  if (live && v.card) perCard.set(v.card.id, (perCard.get(v.card.id) ?? 0) + live);
  const rows = [...perCard.entries()].sort((a, b) => b[1] - a[1]);
  if (!rows.length) bd.appendChild(el("div", "stats-empty", "—"));
  const maxCard = rows[0]?.[1] || 1;
  for (const [cid, ms] of rows) {
    const head = el("div", "bd-card-head");
    const bar = document.createElement("u"); const fill = document.createElement("i");
    fill.style.width = `${Math.round((ms / maxCard) * 100)}%`; bar.appendChild(fill);
    head.append(el("span", "", cardName.get(cid) ?? cid), bar, el("b", "", shortDur(ms)));
    bd.appendChild(head);
  }

  // context strip: the 14-day bars
  const chart = $("s-chart"); chart.innerHTML = "";
  const days = Stats.byDay(sessions, now, 14);
  const maxDay = Math.max(1, ...days.map(x => x.ms));
  const todayKey = days[days.length - 1].day;
  for (const x of days) {
    const bar = document.createElement("i");
    bar.style.height = `${Math.round((x.ms / maxDay) * 100)}%`;
    if (x.day === todayKey) bar.className = "hot";
    chart.appendChild(bar);
  }

  // the loyalty line
  const st = Stats.streaks(sessions, now);
  $("s-loyalty").textContent = `STREAK ${inDays(st.current)} 🔥 ・ BEST ${st.longest}`;
}
