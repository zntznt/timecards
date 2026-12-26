// Runnable self-check for the core. No framework: `node core/core.test.ts`.
// Covers the timer math, the big-button state machine, and the Card→Timers model
// with suspend/resume — the parts that silently corrupt data if they break.

import assert from "node:assert/strict";
import type { Storage, Card, Timer, Session, Slot } from "./types.ts";
import { MAX_TIMERS } from "./types.ts";
import { Device } from "./device.ts";
import * as T from "./timer.ts";

// In-memory Storage so the core is testable with zero I/O.
class MemStore implements Storage {
  cards = new Map<string, Card>();
  timers = new Map<string, Timer>();
  sessions: Session[] = [];
  slot: Slot = { cardId: null, activeTimerId: null };
  async createCard(c: Card) { this.cards.set(c.id, c); }
  async getCard(id: string) { return this.cards.get(id) ?? null; }
  async listCards() { return [...this.cards.values()]; }
  async updateCard(c: Card) { this.cards.set(c.id, c); }
  async deleteCard(id: string) {
    this.cards.delete(id); this.sessions = this.sessions.filter(s => s.cardId !== id);
    for (const t of [...this.timers.values()]) if (t.cardId === id) this.timers.delete(t.id);
  }
  async getCardByNfc(uid: string) { return [...this.cards.values()].find(c => c.nfcUid === uid) ?? null; }
  async putTimer(t: Timer) { this.timers.set(t.id, t); }
  async replaceRun(id: string, was: Session, next: Session | null) {
    const t = this.timers.get(id);
    if (t && JSON.stringify(t.liveSession) === JSON.stringify(was)) this.timers.set(id, { ...t, liveSession: next });
  }
  async getTimer(id: string) { return this.timers.get(id) ?? null; }
  async listTimers(cardId: string) { return [...this.timers.values()].filter(t => t.cardId === cardId).sort((a, b) => a.order - b.order); }
  async deleteTimer(id: string) { this.timers.delete(id); }
  async putSession(s: Session) { this.sessions = [...this.sessions.filter(x => x.id !== s.id), s]; }   // by id, like the real ones
  async listSessions(cardId?: string) { return cardId ? this.sessions.filter(s => s.cardId === cardId) : this.sessions; }
  async getSlot() { return this.slot; }
  async setSlot(s: Slot) { this.slot = s; }
}

// A controllable clock + deterministic ids.
function harness() {
  let t = 1_000_000;
  let n = 0;
  const store = new MemStore();
  const dev = new Device(store, () => t, () => `id${n++}`);
  return { store, dev, tick: (ms: number) => { t += ms; }, at: () => t };
}

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

await test("create card seeds a first timer; slug unique", async () => {
  const { dev } = harness();
  const a = await dev.createCard("Crochet Time!");
  assert.equal(a.id, "crochet-time");
  const timers = await dev.listTimers(a.id);
  assert.equal(timers.length, 1);                 // a usable timer exists immediately
  assert.equal(a.lastTimerId, timers[0].id);      // and is the default-loaded one
  const b = await dev.createCard("Crochet Time!");
  assert.equal(b.id, "crochet-time-2");
});

await test("full lifecycle on a timer: start/pause/resume/stop, pause excluded", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Writing");
  await dev.slot(card.id);
  assert.equal((await dev.view()).state, "ready");
  await dev.press();                       // start (the seeded stopwatch)
  tick(10_000);
  assert.equal((await dev.view()).elapsedMs, 10_000);
  await dev.press(); tick(5_000);          // pause 5s — must not count
  assert.equal((await dev.view()).elapsedMs, 10_000);
  await dev.press(); tick(3_000);          // resume
  assert.equal((await dev.view()).elapsedMs, 13_000);
  await dev.finish();                       // bank to history, timer idle
  assert.equal((await dev.view()).state, "ready");
  assert.equal(await dev.totalMs(card.id), 13_000);
});

await test("stop = freeze & keep (no history write); reset = discard", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Writing");
  await dev.slot(card.id);
  await dev.press(); tick(8_000);
  await dev.stop();                          // freeze & keep
  assert.equal((await dev.view()).state, "paused");      // held, not reset
  assert.equal((await dev.view()).elapsedMs, 8_000);     // progress kept
  assert.equal(await dev.totalMs(card.id), 0);           // NOT banked to history
  await dev.press(); tick(2_000);            // resume from where it was
  assert.equal((await dev.view()).elapsedMs, 10_000);
  await dev.reset();                         // discard the run
  assert.equal((await dev.view()).state, "ready");       // back to fresh
  assert.equal((await dev.view()).elapsedMs, 0);
  assert.equal(await dev.totalMs(card.id), 0);           // reset writes no history
});

await test("a card holds multiple timers up to the cap", async () => {
  const { dev } = harness();
  const card = await dev.createCard("Hobby");       // seeds 1
  await dev.addTimer(card.id, { name: "Deep work", mode: "down", targetMs: 50 * 60000 });
  await dev.addTimer(card.id, { name: "Sprint", mode: "down", targetMs: 15 * 60000 });
  assert.equal((await dev.listTimers(card.id)).length, 3);
  // fill to the cap
  while ((await dev.listTimers(card.id)).length < MAX_TIMERS) await dev.addTimer(card.id, {});
  assert.equal((await dev.listTimers(card.id)).length, MAX_TIMERS);
  await assert.rejects(() => dev.addTimer(card.id, {}), /maximum/);  // one past MAX_TIMERS is rejected
});

await test("switching timers SUSPENDS one and RESUMES the other where it left off", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Hobby");
  const reading = (await dev.listTimers(card.id))[0];          // seeded stopwatch
  const pomo = await dev.addTimer(card.id, { name: "Pomodoro", mode: "down", targetMs: 25 * 60000 });
  await dev.slot(card.id);                                     // loads reading (lastTimerId)
  await dev.press(); tick(12_000);                            // reading runs 12s
  assert.equal((await dev.view()).elapsedMs, 12_000);

  await dev.switchTimer(pomo.id);                              // suspend reading, activate pomo
  assert.equal((await dev.view()).timer!.id, pomo.id);
  await dev.press(); tick(60_000);                            // pomo countdown runs 1 min
  assert.equal((await dev.view()).remainingMs, 24 * 60000);

  tick(99_999);                                                // time passes while reading is suspended
  await dev.switchTimer(reading.id);                           // back to reading
  assert.equal((await dev.view()).state, "paused");           // it was suspended (paused), not lost
  assert.equal((await dev.view()).elapsedMs, 12_000);         // exactly where we left it
  await dev.press(); tick(3_000);                            // resume
  assert.equal((await dev.view()).elapsedMs, 15_000);
});

await test("swapping cards suspends the active timer; coming back resumes it", async () => {
  const { dev, tick } = harness();
  const a = await dev.createCard("A");
  const b = await dev.createCard("B");
  await dev.slot(a.id);
  await dev.press(); tick(7_000);                              // A's timer runs 7s
  await dev.slot(b.id);                                        // swap — A suspended
  tick(50_000);
  await dev.slot(a.id);                                        // back to A
  assert.equal((await dev.view()).state, "paused");           // held, not stopped
  assert.equal((await dev.view()).elapsedMs, 7_000);
  assert.equal(await dev.totalMs(a.id), 0);                    // nothing saved to history yet
});

await test("slot loads the card's last-used timer", async () => {
  const { dev } = harness();
  const card = await dev.createCard("Hobby");
  const t2 = await dev.addTimer(card.id, { name: "Second" });
  await dev.slot(card.id);
  await dev.switchTimer(t2.id);                                // now t2 is last-used
  await dev.eject();
  await dev.slot(card.id);                                     // re-slot
  assert.equal((await dev.view()).timer!.id, t2.id);          // remembered
});

await test("delete timers down to zero, then create works", async () => {
  const { dev } = harness();
  const card = await dev.createCard("Hobby");
  const t1 = (await dev.listTimers(card.id))[0];
  const t2 = await dev.addTimer(card.id, {});
  await dev.slot(card.id);
  await dev.deleteTimer(t1.id);
  assert.equal((await dev.listTimers(card.id)).length, 1);
  await dev.deleteTimer(t2.id);
  assert.equal((await dev.listTimers(card.id)).length, 0);    // none remain
  assert.equal((await dev.view()).timer, null);
  const fresh = await dev.addTimer(card.id, { name: "New" }); // create when none
  assert.equal((await dev.listTimers(card.id)).length, 1);
  assert.equal(fresh.name, "New");
});

await test("deleting a running timer saves its time to history", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Hobby");
  const t = (await dev.listTimers(card.id))[0];
  await dev.slot(card.id);
  await dev.press(); tick(8_000);
  await dev.deleteTimer(t.id);
  assert.equal(await dev.totalMs(card.id), 8_000);            // not lost
});

await test("countdown finishes at target and flips the alarm flag", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Focus", { defaultMode: "down", defaultTargetMs: 25_000 });
  await dev.slot(card.id);
  await dev.press();
  tick(24_999); assert.equal((await dev.view()).finished, false);
  tick(1);      assert.equal((await dev.view()).finished, true);
  assert.equal((await dev.view()).state, "finished");
});

await test("repeat: finished countdown re-runs at the same duration, saving the round", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Focus", { defaultMode: "down", defaultTargetMs: 25_000 });
  await dev.slot(card.id);
  await dev.press();                         // start round 1
  tick(25_000);
  assert.equal((await dev.view()).state, "finished");

  await dev.repeat();                         // round 2
  const v = await dev.view();
  assert.equal(v.state, "running");           // fresh session running
  assert.equal(v.remainingMs, 25_000);        // same target
  assert.equal(await dev.totalMs(card.id), 25_000); // round 1 saved to history
  assert.equal((await dev.listSessions(card.id)).length, 1);
});

await test("ringing time doesn't count: late repeat still records the target, not the wall clock", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Focus", { defaultMode: "down", defaultTargetMs: 25_000 });
  await dev.slot(card.id);
  await dev.press();                          // start
  tick(25_000);                               // finishes, alarm rings…
  tick(45_000);                               // …and sits ringing for 45s
  await dev.repeat();
  assert.equal(await dev.totalMs(card.id), 25_000); // the round, not 70s of wall clock
});

await test("reset on a finished countdown banks the round (earned time can't be discarded)", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Focus", { defaultMode: "down", defaultTargetMs: 25_000 });
  await dev.slot(card.id);
  await dev.press();
  tick(25_000);                               // finishes
  await dev.reset();                          // clear the alarm
  assert.equal(await dev.totalMs(card.id), 25_000); // round saved anyway
  assert.equal((await dev.view()).state, "ready");  // timer back to idle

  await dev.press();                          // start a fresh round…
  tick(10_000);
  await dev.reset();                          // …and reset mid-run
  assert.equal(await dev.totalMs(card.id), 25_000); // mid-run reset still discards
});

await test("repeat via the big button when finished", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Focus", { defaultMode: "down", defaultTargetMs: 10_000 });
  await dev.slot(card.id);
  await dev.press();                          // start
  tick(10_000);                               // finishes
  await dev.press();                          // press while finished -> repeat
  assert.equal((await dev.view()).state, "running");
  assert.equal((await dev.view()).remainingMs, 10_000);
  assert.equal(await dev.totalMs(card.id), 10_000);
});

await test("repeat preserves an overridden duration, not the timer default", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Focus", { defaultMode: "down", defaultTargetMs: 25_000 });
  await dev.slot(card.id);
  await dev.press({ mode: "down", targetMs: 5_000 });  // override: 5s round, not the 25s default
  tick(5_000);
  await dev.repeat();
  assert.equal((await dev.view()).remainingMs, 5_000);  // repeats the 5s round, not 25s
});

await test("per-timer alarmStyle resolves into the view", async () => {
  const { dev } = harness();
  const card = await dev.createCard("Hobby");
  const loud = await dev.addTimer(card.id, { name: "Loud", mode: "down", targetMs: 1000, alarmStyle: "blip" });
  await dev.slot(card.id);
  await dev.switchTimer(loud.id);
  assert.equal((await dev.view()).alarmStyle, "blip");
});

await test("lock freezes setup (stop/eject/swap/switch) but the big button stays LIVE", async () => {
  const { dev, tick } = harness();
  const a = await dev.createCard("A");
  const b = await dev.createCard("B");
  await dev.slot(a.id);
  const t2 = await dev.addTimer(a.id, { name: "Second" });
  await dev.press(); tick(5_000);
  await dev.lock(true);
  // the big button IS live while locked: press pauses the running session
  await dev.press();  assert.equal((await dev.view()).state, "paused");    // press works!
  await dev.press();  assert.equal((await dev.view()).state, "running");   // and resumes
  // everything else stays frozen
  await dev.stop();   assert.equal((await dev.view()).state, "running");   // stop ignored
  await dev.eject();  assert.equal((await dev.view()).card?.id, "a");      // still slotted
  await dev.slot(b.id); assert.equal((await dev.view()).card?.id, "a");    // swap blocked
  await dev.switchTimer(t2.id);
  assert.notEqual((await dev.view()).timer?.id, t2.id);                    // switch blocked
  await dev.lock(false);
  await dev.slot(b.id);
  assert.equal((await dev.view()).card?.id, "b");                          // unlock frees it
});

await test("a LOCKED finished countdown can still be repeated by the big button", async () => {
  // The lock freezes stop/reset/finish, so if repeat were frozen too the only way
  // out of a ringing countdown would be the lock latch itself.
  const { dev, tick } = harness();
  const card = await dev.createCard("Focus");
  const t = (await dev.listTimers(card.id))[0];
  await dev.configureTimer(t.id, { mode: "down", targetMs: 10_000 });
  await dev.slot(card.id);
  await dev.press(); tick(10_000);
  assert.equal((await dev.view()).state, "finished");
  await dev.lock(true);
  const v = await dev.press();                               // press on finished = repeat
  assert.equal(v.state, "running", "the repeat started a fresh round");
  assert.equal((await dev.listSessions(card.id)).length, 1, "the finished round was banked");
  assert.equal(v.locked, true, "and the lock is still on");
});

await test("deleting a LOCKED slotted card clears the slot instead of orphaning it", async () => {
  const { dev, store } = harness();
  const card = await dev.createCard("Doomed");
  await dev.slot(card.id);
  await dev.lock(true);
  await dev.deleteCard(card.id);
  assert.equal(store.timers.size, 0, "its timers went with it");
  assert.equal((await dev.view()).card, null, "the slot does not point at a deleted card");
  assert.equal((await dev.view()).state, "empty");
});

await test("NFC slot-by-tag works once registered", async () => {
  const { dev } = harness();
  const card = await dev.createCard("Cooking");
  await dev.registerNfc(card.id, "04:A2:B1:C3");
  assert.equal((await dev.slotByNfc("04:A2:B1:C3")).card?.id, "cooking");
});

// ── tap: the NFC gesture. Load + the big button, in one touch. ──
await test("tap: empty machine loads and runs, then the same card toggles", async () => {
  const { dev, tick } = harness();
  const a = await dev.createCard("Writing");
  assert.equal((await dev.tap(a.id)).state, "running");
  tick(10_000);
  assert.equal((await dev.tap(a.id)).state, "paused");
  tick(5_000);                                              // paused time must not count
  assert.equal((await dev.tap(a.id)).state, "running");
  tick(3_000);
  assert.equal((await dev.view()).elapsedMs, 13_000);
});

await test("tap: a different card holds the first and runs the second; back resumes", async () => {
  const { dev, tick } = harness();
  const a = await dev.createCard("Writing"), b = await dev.createCard("Cooking");
  await dev.tap(a.id); tick(10_000);
  const v = await dev.tap(b.id);
  assert.equal(v.card?.id, b.id);
  assert.equal(v.state, "running");
  assert.notEqual((await dev.listTimers(a.id))[0].liveSession?.pausedAt, null, "A is held, not running");
  tick(4_000);
  const back = await dev.tap(a.id);
  assert.equal(back.state, "running");
  assert.equal(back.elapsedMs, 10_000, "A picks up where it left off");
  assert.equal((await dev.listSessions()).length, 0, "swapping banks nothing");
});

await test("tap: a finished countdown repeats and banks its round once", async () => {
  for (const away of [false, true]) {
    const { dev, tick } = harness();
    const a = await dev.createCard("Tea", { defaultMode: "down", defaultTargetMs: 60_000 });
    const b = await dev.createCard("Other");
    await dev.tap(a.id); tick(70_000);
    assert.equal((await dev.view()).state, "finished");
    if (away) { await dev.tap(b.id); tick(5_000); }
    const v = await dev.tap(a.id);
    assert.equal(v.state, "running");
    assert.equal(v.remainingMs, 60_000);
    const mine = await dev.listSessions(a.id);
    assert.equal(mine.length, 1);
    assert.equal(await dev.totalMs(a.id), 60_000);
  }
});

await test("tap: the lock lets the loaded card toggle and refuses any other", async () => {
  const { dev, tick } = harness();
  const a = await dev.createCard("Writing"), b = await dev.createCard("Cooking");
  await dev.tap(a.id); await dev.lock(true); tick(1_000);
  assert.equal((await dev.tap(a.id)).state, "paused");
  assert.equal((await dev.tap(a.id)).state, "running");
  const v = await dev.tap(b.id);
  assert.equal(v.card?.id, a.id, "the other card is refused");
  assert.equal(v.state, "running", "and the refusal does not press the button");
  const empty = harness();
  const c = await empty.dev.createCard("Solo");
  await empty.dev.lock(true);
  assert.equal((await empty.dev.tap(c.id)).state, "empty");
  assert.equal((await empty.dev.listTimers(c.id))[0].liveSession, null);
});

await test("tap: a card with no timers loads without starting anything", async () => {
  const { dev } = harness();
  const a = await dev.createCard("Bare");
  await dev.deleteTimer((await dev.listTimers(a.id))[0].id);
  const v = await dev.tap(a.id);
  assert.equal(v.card?.id, a.id);
  assert.equal(v.state, "ready");
  assert.equal(v.timer, null);
});

await test("tapByNfc taps a known tag and ignores an unknown one; slot still only loads", async () => {
  const { dev } = harness();
  const a = await dev.createCard("Writing"), b = await dev.createCard("Cooking");
  await dev.registerNfc(a.id, "04:A2:B1:C3");
  assert.equal((await dev.tapByNfc("04:A2:B1:C3")).state, "running");
  const v = await dev.tapByNfc("FF:FF:FF:FF");
  assert.equal(v.card?.id, a.id);
  assert.equal(v.state, "running", "an unknown tag must not press the button");
  assert.equal((await dev.slot(b.id)).state, "ready");
});

await test("setNextTimer chooses what a card's next tap starts, without disturbing the run", async () => {
  const { dev } = harness();
  const a = await dev.createCard("Writing"), b = await dev.createCard("Cooking");
  const egg = await dev.addTimer(b.id, { name: "Egg", mode: "down", targetMs: 60_000 });
  await dev.tap(a.id);
  const v = await dev.setNextTimer(b.id, egg.id);
  assert.equal(v.card?.id, a.id);
  assert.equal(v.state, "running");
  assert.equal((await dev.tap(b.id)).timer?.id, egg.id);
  // on the loaded card it is switchTimer: suspends the current one
  const first = (await dev.listTimers(b.id))[0];
  assert.equal((await dev.setNextTimer(b.id, first.id)).timer?.id, first.id);
  await assert.rejects(dev.setNextTimer(a.id, egg.id), /not on card/);
});

await test("tags: every spelling matches one card, odd and legacy ids survive", async () => {
  const { dev, store } = harness();
  const a = await dev.createCard("Writing"), b = await dev.createCard("Cooking"), c = await dev.createCard("Old");
  assert.equal((await dev.registerNfc(a.id, "04a2b1c3")).nfcUid, "04:A2:B1:C3");
  for (const uid of ["04a2b1c3", "04-a2-b1-c3", "04:A2:B1:C3", " 04 A2 B1 C3 "]) {
    assert.equal((await dev.slotByNfc(uid)).card?.id, a.id, uid);
  }
  assert.equal((await dev.registerNfc(b.id, "my-tag")).nfcUid, "my-tag", "not hex: kept as typed");
  assert.equal((await dev.slotByNfc("my-tag")).card?.id, b.id);
  store.cards.set(c.id, { ...c, nfcUid: "0a0b" });            // stored before normalizing existed
  assert.equal((await dev.slotByNfc("0a0b")).card?.id, c.id);
});

await test("tags: one card per tag; move and unpair are explicit", async () => {
  const { dev } = harness();
  const a = await dev.createCard("Writing"), b = await dev.createCard("Cooking");
  await dev.registerNfc(a.id, "04A2");
  await dev.registerNfc(b.id, "FFFF");
  await assert.rejects(dev.registerNfc(b.id, "04:a2"), /Writing/);
  assert.equal((await dev.getCard(a.id))?.nfcUid, "04:A2");
  assert.equal((await dev.getCard(b.id))?.nfcUid, "FF:FF");
  await dev.registerNfc(a.id, "04:A2");                        // same card again: no conflict
  await dev.registerNfc(b.id, "04A2", { move: true });
  assert.equal((await dev.getCard(a.id))?.nfcUid, null);
  assert.equal((await dev.tapByNfc("04:A2")).card?.id, b.id);
  assert.equal((await dev.registerNfc(b.id, null)).nfcUid, null);
  await assert.rejects(dev.registerNfc(b.id, "  "), /empty/);
});

await test("a loaded card whose only timer was deleted works again once it has one", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Writing");
  await dev.tap(card.id); tick(5_000);
  const only = (await dev.listTimers(card.id))[0];
  const gone = await dev.deleteTimer(only.id);
  assert.equal(gone.timer, null, "nothing left to run");
  assert.equal((await dev.tap(card.id)).state, "ready", "a card with no timers still only loads");
  const added = await dev.addTimer(card.id, { name: "Deep" });
  const v = await dev.tap(card.id);
  assert.equal(v.timer?.id, added.id);
  assert.equal(v.state, "running");
  assert.equal((await dev.exportAll()).slot.activeTimerId, added.id, "a running timer is always the one on record");
});

await test("undoing the delete of a loaded card's only timer brings the tap back too", async () => {
  const { dev } = harness();
  const card = await dev.createCard("Writing");
  await dev.slot(card.id);
  const only = (await dev.listTimers(card.id))[0];
  const now = await dev.deleteTimer(only.id);
  // what the web app's Undo does: import the row, leaving the slot exactly as it is
  await dev.importAll({ version: 1, exportedAt: 0, cards: [card], timers: [only], sessions: [],
                        slot: { cardId: now.card!.id, activeTimerId: null, locked: false } });
  assert.equal((await dev.press()).state, "running", "the button works as well");
});

await test("timerTotalMs splits history by timer", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Hobby");
  const t1 = (await dev.listTimers(card.id))[0];
  const t2 = await dev.addTimer(card.id, { name: "Other" });
  await dev.slot(card.id);
  await dev.press(); tick(4_000); await dev.finish();        // 4s on t1, banked
  await dev.switchTimer(t2.id);
  await dev.press(); tick(9_000); await dev.finish();        // 9s on t2, banked
  assert.equal(await dev.timerTotalMs(t1.id), 4_000);
  assert.equal(await dev.timerTotalMs(t2.id), 9_000);
  assert.equal(await dev.totalMs(card.id), 13_000);
});

await test("pure: bigButtonAction maps states correctly", async () => {
  assert.equal(T.bigButtonAction("ready"), "start");
  assert.equal(T.bigButtonAction("running"), "pause");
  assert.equal(T.bigButtonAction("paused"), "resume");
  assert.equal(T.bigButtonAction("empty"), "noop");
  assert.equal(T.bigButtonAction("finished"), "noop");
});

await test("export → import round-trips the whole dataset into a fresh store", async () => {
  const { dev, store, tick } = harness();
  const card = await dev.createCard("Hobby");
  const t2 = await dev.addTimer(card.id, { name: "Pomodoro", mode: "down", targetMs: 25 * 60000 });
  await dev.slot(card.id);
  await dev.press(); tick(5_000); await dev.finish();    // a history session
  await dev.switchTimer(t2.id); await dev.press();       // a live (suspended-able) session
  const dump = await dev.exportAll();
  assert.equal(dump.cards.length, 1);
  assert.equal(dump.timers.length, 2);
  assert.equal(dump.sessions.length, 1);

  // Import into a brand-new device/store and verify it matches.
  const fresh = new Device(new (store.constructor as any)(), () => 2_000_000, () => "x");
  const counts = await fresh.importAll(dump);
  assert.deepEqual(counts, { cards: 1, timers: 2, sessions: 1 });
  assert.equal((await fresh.listCards()).length, 1);
  assert.equal((await fresh.listTimers(card.id)).length, 2);
  assert.equal(await fresh.totalMs(card.id), 5_000);     // history preserved
  assert.equal((await fresh.view()).card?.id, "hobby");  // slot preserved
});

/** What a backup file holds: a copy, cut off from the store it came from. */
const asFile = <V>(v: V): V => JSON.parse(JSON.stringify(v));

await test("import: a run saved since the backup stays saved, and does not come back live", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Writing");
  await dev.tap(card.id); tick(10_000);
  const backup = asFile(await dev.exportAll());            // made mid-run
  tick(5_000); await dev.finish();
  tick(60_000); await dev.importAll(backup);
  assert.equal((await dev.view()).state, "ready");
  tick(5_000); await dev.finish();
  assert.equal(await dev.totalMs(card.id), 15_000, "saved time is untouched");
  assert.equal((await dev.listSessions()).length, 1);
});

await test("import: a run already saved in the file ends the live copy here", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Writing");
  await dev.tap(card.id); tick(10_000);
  const run = (await dev.view()).timer!.liveSession!;
  const saved = { ...run, endedAt: run.startedAt + 10_000 };
  await dev.importAll({ version: 1, exportedAt: 0, cards: [], timers: [], sessions: [saved], slot: { cardId: card.id, activeTimerId: run.timerId } });
  assert.equal((await dev.view()).state, "ready");
  assert.equal(await dev.totalMs(card.id), 10_000);
});

await test("import: never leaves two timers running; the other one is held, not lost", async () => {
  const { dev, tick } = harness();
  const a = await dev.createCard("A");
  await dev.tap(a.id); tick(10_000);
  const backup = asFile(await dev.exportAll());            // knows nothing of B
  await dev.reset();                                       // so A's run is only in the file
  const b = await dev.createCard("B");
  await dev.tap(b.id); tick(20_000);
  await dev.importAll(backup);
  assert.equal((await dev.view()).card?.id, a.id);
  assert.equal((await dev.view()).state, "running");
  tick(60_000);
  await dev.slot(b.id);
  const v = await dev.view();
  assert.equal(v.state, "paused");
  assert.equal(v.elapsedMs, 20_000, "B kept exactly what it had");
});

await test("import: a run started since the backup is kept, held if another card takes the machine", async () => {
  const { dev, tick } = harness();
  const a = await dev.createCard("A"), b = await dev.createCard("B");
  await dev.slot(a.id);
  const backup = asFile(await dev.exportAll());            // B is idle in the file
  await dev.tap(b.id); tick(30_000);
  await dev.importAll(backup);
  assert.equal((await dev.view()).card?.id, a.id);
  await dev.slot(b.id);
  const v = await dev.view();
  assert.equal(v.state, "paused");
  assert.equal(v.elapsedMs, 30_000);
});

await test("import: a run paused since the backup stays paused where it was", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Writing");
  await dev.tap(card.id); tick(10_000);
  const backup = asFile(await dev.exportAll());
  tick(5_000); await dev.stop();
  tick(120_000); await dev.importAll(backup);
  const v = await dev.view();
  assert.equal(v.state, "paused");
  assert.equal(v.elapsedMs, 15_000);
});

await test("import: a second run on the same timer is kept when the file still has the first", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Writing");
  await dev.tap(card.id); tick(10_000);
  const backup = asFile(await dev.exportAll());
  await dev.finish(); await dev.tap(card.id); tick(30_000);
  await dev.importAll(backup);
  assert.equal((await dev.view()).elapsedMs, 30_000);
  await dev.finish();
  assert.equal(await dev.totalMs(card.id), 40_000, "nothing lost, nothing twice");
});

await test("import: the same run comes back when it went on elsewhere, but never with less time", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Writing");
  await dev.tap(card.id); tick(10_000); await dev.stop();
  const here = asFile(await dev.exportAll());
  tick(5_000); await dev.tap(card.id); tick(20_000); await dev.stop();
  const further = asFile(await dev.exportAll());           // resumed once more: 30 s

  const other = harness();
  other.tick(35_000);
  await other.dev.importAll(here);
  await other.dev.importAll(further);
  assert.equal((await other.dev.view()).elapsedMs, 30_000, "the file's copy went further");
  await other.dev.importAll(here);
  assert.equal((await other.dev.view()).elapsedMs, 30_000, "an older file can't take it back");
});

await test("restore: a run going in the file comes back paused as of the backup", async () => {
  const from = harness(), to = harness();
  const card = await from.dev.createCard("Writing");
  await from.dev.tap(card.id); from.tick(10_000);
  const backup = asFile(await from.dev.exportAll());
  to.tick(21 * 86_400_000);                                // three weeks later, on another device
  await to.dev.restore(backup);
  let v = await to.dev.view();
  assert.equal(v.state, "paused");
  assert.equal(v.elapsedMs, 10_000);
  await to.dev.tap(card.id); to.tick(5_000);               // one tap carries on
  v = await to.dev.view();
  assert.equal(v.state, "running");
  assert.equal(v.elapsedMs, 15_000);
});

await test("restore: a run already paused, or rung out, by the backup is as it was", async () => {
  const from = harness(), to = harness();
  const a = await from.dev.createCard("A"), b = await from.dev.createCard("B", { defaultMode: "down", defaultTargetMs: 8_000 });
  await from.dev.tap(a.id); from.tick(3_000); await from.dev.stop(); from.tick(4_000);
  await from.dev.tap(b.id); from.tick(9_000);
  const backup = asFile(await from.dev.exportAll());
  to.tick(500_000);
  await to.dev.restore(backup);
  assert.equal((await to.dev.view()).state, "finished");
  await to.dev.slot(a.id);
  assert.equal((await to.dev.view()).elapsedMs, 3_000);
});

await test("restore: the run going here keeps going", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Writing");
  await dev.tap(card.id); tick(10_000);
  const backup = asFile(await dev.exportAll());
  tick(5_000); await dev.restore(backup); tick(5_000);
  const v = await dev.view();
  assert.equal(v.state, "running");
  assert.equal(v.elapsedMs, 20_000);
});

await test("restore: a device whose clock is behind still gets the right time", async () => {
  const from = harness(), to = harness();
  from.tick(60_000);
  const card = await from.dev.createCard("Writing");
  await from.dev.tap(card.id); from.tick(10_000);
  await to.dev.restore(asFile(await from.dev.exportAll()));
  assert.equal((await to.dev.view()).elapsedMs, 10_000);
  await to.dev.tap(card.id); to.tick(5_000);
  assert.equal((await to.dev.view()).elapsedMs, 15_000);
});

await test("restore: a countdown four minutes in comes back paused with the rest left, not ringing", async () => {
  const from = harness(), to = harness();
  const card = await from.dev.createCard("Writing", { defaultMode: "down", defaultTargetMs: 25 * 60_000 });
  await from.dev.tap(card.id); from.tick(4 * 60_000);
  to.tick(3 * 3_600_000);                                  // long past when it would have rung
  await to.dev.restore(asFile(await from.dev.exportAll()));
  const v = await to.dev.view();
  assert.equal(v.state, "paused");
  assert.equal(v.finished, false);
  assert.equal(v.remainingMs, 21 * 60_000);
});

await test("restore: an old file leaves a finished run, and its time in history, alone", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Writing", { defaultMode: "down", defaultTargetMs: 25 * 60_000 });
  await dev.tap(card.id); tick(4 * 60_000);
  const backup = asFile(await dev.exportAll());
  tick(60 * 60_000);                                       // rings here, not saved yet
  await dev.restore(backup);
  assert.equal((await dev.view()).state, "finished", "still ringing here");
  await dev.finish();
  const history = asFile(await dev.listSessions());
  await dev.restore(backup); await dev.restore(backup);
  assert.equal((await dev.view()).state, "ready");
  assert.deepEqual(await dev.listSessions(), history);
  assert.equal(await dev.totalMs(card.id), 25 * 60_000);
});

await test("restore: names and settings changed here stay; what was deleted comes back", async () => {
  const { dev, tick } = harness();
  const card = await dev.createCard("Writing"), gone = await dev.createCard("Cooking");
  const [timer] = await dev.listTimers(card.id);
  const extra = await dev.addTimer(card.id, { name: "Extra" });
  await dev.tap(card.id); tick(10_000);
  const backup = asFile(await dev.exportAll());
  await dev.finish();
  await dev.renameCard(card.id, "Novel");
  await dev.configureCard(card.id, { color: "#123456" });
  await dev.configureTimer(timer.id, { name: "Draft", mode: "down", targetMs: 50_000 });
  await dev.deleteTimer(extra.id); await dev.deleteCard(gone.id);
  await dev.restore(backup);
  const now = (await dev.getCard(card.id))!;
  assert.deepEqual([now.name, now.color], ["Novel", "#123456"]);
  assert.deepEqual((await dev.listTimers(card.id)).map(t => [t.name, t.targetMs]), [["Draft", 50_000], ["Extra", null]]);
  assert.equal((await dev.getCard(gone.id))?.name, "Cooking");
});

await test("restore: a tag stays with the card that has it now", async () => {
  const { dev } = harness();
  const a = await dev.createCard("A"), b = await dev.createCard("B");
  await dev.registerNfc(a.id, "04:AA");
  const backup = asFile(await dev.exportAll());
  await dev.registerNfc(b.id, "04:AA", { move: true });
  await dev.restore(backup);
  assert.deepEqual([(await dev.getCard(a.id))?.nfcUid, (await dev.getCard(b.id))?.nfcUid], [null, "04:AA"]);
  await dev.deleteCard(a.id);
  await dev.restore(backup);                               // A comes back, without the tag
  assert.deepEqual([(await dev.getCard(a.id))?.nfcUid, (await dev.getCard(b.id))?.nfcUid], [null, "04:AA"]);
});

await test("restore: another card of the same name here keeps its own settings and gains the rest", async () => {
  const from = harness(), to = harness();
  const old = await from.dev.createCard("Writing", { color: "#111111", foil: "gold" });
  await from.dev.configureCard(old.id, { deadline: 5, deadlineKind: "since" });
  await from.dev.registerNfc(old.id, "04:AA");
  const backup = asFile(await from.dev.exportAll());
  to.tick(1_000);
  const own = await to.dev.createCard("Writing", { color: "#222222" });
  assert.equal(own.id, old.id, "ids come from names");
  await to.dev.renameCard(own.id, "Novel");
  await to.dev.restore(backup); await to.dev.restore(backup);
  const c = (await to.dev.getCard(own.id))!;
  assert.deepEqual([c.name, c.color, c.foil, c.deadline, c.deadlineKind, c.nfcUid], ["Novel", "#222222", "gold", 5, "since", "04:AA"]);
});

await test("restore: a setting cleared here stays cleared; a deleted card brings its tag back", async () => {
  const { dev } = harness();
  const a = await dev.createCard("A", { color: "#111111" }), b = await dev.createCard("B");
  await dev.registerNfc(a.id, "04:AA"); await dev.registerNfc(b.id, "04:BB");
  const backup = asFile(await dev.exportAll());
  await dev.configureCard(a.id, { color: null }); await dev.registerNfc(a.id, null);
  await dev.deleteCard(b.id);
  await dev.restore(backup);
  const c = (await dev.getCard(a.id))!;
  assert.deepEqual([c.color, c.nfcUid], [null, null]);
  assert.equal((await dev.getCard(b.id))?.nfcUid, "04:BB");
  const { createdAt, ...undated } = backup.cards[1];       // a hand-edited file
  await dev.deleteCard(b.id);
  await dev.restore({ ...backup, cards: [undated as Card] });
  assert.equal((await dev.getCard(b.id))?.name, "B");
});

/** Two cards, a minute-long history to restore, and what the machine shows. */
async function twoCards() {
  const h = harness(), { dev } = h;
  const a = await dev.createCard("A"), b = await dev.createCard("B", { defaultMode: "down", defaultTargetMs: 90_000 });
  const machine = async () => { const v = await dev.view(); return [v.card?.name ?? null, v.state, v.elapsedMs, v.locked]; };
  return { ...h, a, b, machine, file: async () => asFile(await dev.exportAll()) };
}

await test("restore: a running timer stays in the machine, and the backup's run waits on its card", async () => {
  const { dev, tick, a, b, machine, file } = await twoCards();
  await dev.tap(a.id); tick(4_000); await dev.lock();
  const backup = await file();                              // A is in, running and locked
  await dev.lock(); await dev.reset(); await dev.tap(b.id); tick(20_000);
  const r = await dev.restore(backup);
  assert.deepEqual(await machine(), ["B", "running", 20_000, false]);
  assert.deepEqual([r.running, r.runsLeftOut], ["kept", 0]);
  tick(5_000);
  assert.deepEqual(await dev.restore(backup), r, "and again");
  assert.deepEqual(await machine(), ["B", "running", 25_000, false]);
  await dev.tap(a.id); tick(1_000);
  assert.deepEqual(await machine(), ["A", "running", 5_000, false], "A carries on from the backup");
});

await test("restore: a running timer keeps its own lock, and an empty backup machine doesn't eject it", async () => {
  const { dev, tick, a, machine, file } = await twoCards();
  const empty = await file();
  await dev.tap(a.id); await dev.lock(); tick(3_000);
  assert.equal((await dev.restore(empty)).running, "kept");
  assert.deepEqual(await machine(), ["A", "running", 3_000, true]);
});

await test("restore: with nothing running, the backup's card and lock go in as before", async () => {
  const states: Array<[string, (t: Awaited<ReturnType<typeof twoCards>>) => Promise<unknown>]> = [
    ["empty", async t => t.dev.eject()],
    ["ready", async t => t.dev.slot(t.b.id)],
    ["paused", async t => { await t.dev.tap(t.b.id); t.tick(9_000); await t.dev.stop(); }],
    ["finished", async t => { await t.dev.tap(t.b.id); t.tick(200_000); }],
  ];
  for (const [state, make] of states) {
    const t = await twoCards();
    await t.dev.slot(t.a.id); await t.dev.lock();
    const backup = await t.file();
    await t.dev.lock(); await make(t);
    assert.equal((await t.dev.view()).state, state);
    const run = async () => { const l = (await t.dev.listTimers(t.b.id))[0].liveSession; return l && [l.id, T.runState(l, t.at()), T.elapsed(l, t.at())]; };
    const held = await run();
    assert.equal((await t.dev.restore(backup)).running, "none", state);
    assert.deepEqual(await t.machine(), ["A", "ready", 0, true], state);
    assert.deepEqual(await run(), held, `${state}: B keeps what it had`);
  }
});

await test("restore: a run the backup says is saved is over, even if it still runs here", async () => {
  const { dev, tick, a, b, machine, file } = await twoCards();
  await dev.tap(b.id); tick(10_000);
  const running = (await dev.view()).timer!.liveSession!;
  await dev.slot(a.id);
  const backup = await file();
  backup.sessions.push({ ...running, endedAt: running.startedAt + 10_000 });
  await dev.tap(b.id);
  assert.equal((await dev.restore(backup)).running, "ended", "and it says so");
  assert.deepEqual(await machine(), ["A", "ready", 0, false]);
  assert.equal(await dev.totalMs(b.id), 10_000);
});

await test("restore: a running timer is left alone even by a copy that went further, on a clock that disagrees", async () => {
  const here = harness(), there = harness();
  const a = await here.dev.createCard("A");
  await here.dev.tap(a.id); here.tick(4_000);
  there.tick(600_000);                                     // ten minutes ahead
  await there.dev.restore(asFile(await here.dev.exportAll()));
  await there.dev.tap(a.id); there.tick(60_000);
  const further = asFile(await there.dev.exportAll());
  here.tick(6_000);
  const r = await here.dev.restore(further);
  assert.deepEqual([r.running, r.runsLeftOut], ["kept", 1]);
  const v = await here.dev.view();
  assert.deepEqual([v.state, v.elapsedMs], ["running", 10_000]);
});

await test("restore: a run paused here takes the copy that went on elsewhere", async () => {
  const here = harness(), there = harness();
  const a = await here.dev.createCard("A");
  await here.dev.tap(a.id); here.tick(4_000); await here.dev.stop();
  await there.dev.restore(asFile(await here.dev.exportAll()));
  there.tick(9_000); await there.dev.tap(a.id); there.tick(6_000);
  here.tick(20_000);
  const r = await here.dev.restore(asFile(await there.dev.exportAll()));
  assert.deepEqual([r.running, r.runsLeftOut, (await here.dev.view()).elapsedMs], ["none", 0, 10_000]);
});

await test("restore: a run half-saved here counts once, and what runs on since stays in the machine", async () => {
  const { dev, store, tick, a, b, machine, file } = await twoCards();
  await dev.slot(a.id);
  const backup = await file();
  await dev.tap(b.id); tick(5_000);
  const run = (await dev.view()).timer!.liveSession!;
  await store.putSession({ ...run, endedAt: run.startedAt + 5_000 });   // a Save cut off half-way
  tick(2_000);
  assert.equal((await dev.restore(backup)).running, "kept");
  assert.deepEqual(await machine(), ["B", "running", 2_000, false]);
  assert.equal(await dev.totalMs(b.id), 5_000);
});

await test("restore: reads all it needs first, so a late failed read can't call a finished restore an error", async () => {
  const { dev, store, tick, a, file } = await twoCards();
  await dev.tap(a.id); tick(4_000);
  const backup = await file();
  const calls: string[] = [];
  for (const k of ["listSessions", "getTimer", "putTimer"] as const) {
    const real = (store as any)[k].bind(store);
    (store as any)[k] = (...x: unknown[]) => { calls.push(k); return real(...x); };
  }
  await dev.restore(backup);
  assert.ok(!calls.slice(calls.lastIndexOf("putTimer") + 1).length, "nothing is read once the last timer is written");
});

await test("restore: says how many unfinished runs stayed in the file", async () => {
  const { dev, tick, a, file } = await twoCards();
  await dev.tap(a.id); tick(4_000);
  const early = await file();
  tick(6_000);
  const later = await file();
  assert.equal((await dev.restore(early)).runsLeftOut, 0, "an older copy of the run here loses nothing");
  await dev.finish();
  assert.equal((await dev.restore(later)).runsLeftOut, 0, "nor does one already saved");
  const saved = harness();
  await saved.dev.restore(early); await saved.dev.finish();
  assert.equal((await saved.dev.restore(later)).runsLeftOut, 1, "unless it was saved with less time");
  const other = harness();
  await other.dev.restore(early);
  assert.equal((await other.dev.restore(later)).runsLeftOut, 1, "six seconds are only in the file");
  later.timers[0].liveSession!.id = "another";
  await dev.tap(a.id);
  assert.equal((await dev.restore(later)).runsLeftOut, 1, "a different run on a timer that has one");
  tick(60_000);
  assert.equal((await dev.restore(later)).runsLeftOut, 1, "however long the one here is");
});

await test("restore: no warning about unfinished time when the time here is longer", async () => {
  for (const [here, left] of [["finish", 0], ["stop", 0], ["reset", 1]] as const) {
    const { dev, tick } = harness(), card = await dev.createCard("Writing");
    await dev.tap(card.id); tick(10_000);
    const file = asFile(await dev.exportAll()), run = file.timers[0].liveSession!;
    file.sessions = [{ ...run, endedAt: run.startedAt + 4_000 }];   // made right after a Save that was cut off
    tick(54_000); await dev[here]();
    const r = await dev.restore(asFile(file));
    assert.equal(r.runsLeftOut, left, here);
    assert.equal(await dev.totalMs(card.id), left ? 4_000 : 64_000, here);
  }
});

await test("import: rows are written as given, which Undo relies on", async () => {
  const { dev } = harness();
  const card = await dev.createCard("Writing");
  const [timer] = await dev.listTimers(card.id);
  await dev.importAll({ version: 1, exportedAt: 0, cards: [{ ...card, lastTimerId: "other" }], timers: [{ ...timer, name: "Back" }], sessions: [], slot: { cardId: null, activeTimerId: null } });
  assert.equal((await dev.getCard(card.id))?.lastTimerId, "other");
  assert.equal((await dev.listTimers(card.id))[0].name, "Back");
});

await test("import merges (upsert) into an existing store without dupes", async () => {
  const { dev } = harness();
  const card = await dev.createCard("A");
  const dump = await dev.exportAll();
  await dev.importAll(dump);                               // re-import same data
  assert.equal((await dev.listCards()).length, 1);         // no duplicate card
});

await test("restore: a run the file saved earlier never shortens the time kept here", async () => {
  // the file: this run, saved after four seconds on another device
  const start = async (opts = {}) => {
    const h = harness();
    const card = await h.dev.createCard("Writing", opts);
    await h.dev.tap(card.id); h.tick(4_000);
    const file = asFile(await h.dev.exportAll()), run = file.timers[0].liveSession!;
    file.timers[0].liveSession = null;
    file.sessions = [{ ...run, endedAt: run.startedAt + 4_000 }];
    return { ...h, card, file };
  };
  const saved = await start();
  saved.tick(60_000); await saved.dev.finish();
  await saved.dev.restore(saved.file); await saved.dev.restore(saved.file);
  assert.equal(await saved.dev.totalMs(saved.card.id), 64_000, "saved here with more");

  const paused = await start();
  paused.tick(60_000); await paused.dev.stop(); paused.tick(500_000);
  await paused.dev.restore(paused.file);
  assert.equal((await paused.dev.view()).state, "ready", "it is over");
  assert.equal(await paused.dev.totalMs(paused.card.id), 64_000, "paused here with more");
  assert.ok((await paused.dev.listSessions())[0].endedAt, "and closed, as history expects");

  const rang = await start({ defaultMode: "down", defaultTargetMs: 25_000 });
  rang.tick(500_000);
  await rang.dev.restore(rang.file);
  assert.equal(await rang.dev.totalMs(rang.card.id), 25_000, "rang here");

  const forgotten = await start();
  forgotten.tick(21 * 86_400_000);
  await forgotten.dev.restore(forgotten.file);
  assert.equal(await forgotten.dev.totalMs(forgotten.card.id), 4_000, "one left running says nothing about when work stopped");

  const longer = await start();
  await longer.dev.finish();
  longer.file.sessions[0].endedAt! += 9_000;
  await longer.dev.restore(longer.file);
  assert.equal(await longer.dev.totalMs(longer.card.id), 13_000, "the file's, when that one is longer");
  assert.equal((await longer.dev.listSessions()).length, 1);
});

/** Stop `act` at each write it makes, in a fresh world every time, and hand over what is left. */
async function cutAtEachWrite(make: () => Promise<ReturnType<typeof harness> & { act: () => Promise<unknown> }>, look: (w: Awaited<ReturnType<typeof make>>, cut: number) => Promise<void>) {
  for (let cut = 1; ; cut++) {
    const w = await make(), store = w.store as any, real: Record<string, any> = {};
    let writes = 0;
    for (const k of ["createCard", "updateCard", "deleteCard", "putTimer", "replaceRun", "deleteTimer", "putSession", "setSlot"]) {
      real[k] = store[k];
      store[k] = async (...a: unknown[]) => { if (++writes === cut) throw new Error("cut off"); return real[k].apply(store, a); };
    }
    const failed = await w.act().then(() => false, e => { assert.match(e.message, /cut off/); return true; });
    Object.assign(store, real);
    if (!failed) return assert.ok(cut > 2, "it really was cut off");
    await look(w, cut);
  }
}
const bothSavedAndLive = async (dev: Device) => {
  const { timers, sessions } = await dev.exportAll();
  return timers.filter(t => sessions.some(s => s.id === t.liveSession?.id)).length;
};

await test("a restore cut off at any write counts nothing twice once settled, and trying again finishes it", async () => {
  // this run was saved after four seconds elsewhere; here it went on, and was then paused, saved or left going
  for (const here of ["stop", "finish", "view"] as const) {
    await cutAtEachWrite(async () => {
      const h = harness(), card = await h.dev.createCard("Writing");
      await h.dev.tap(card.id); h.tick(4_000);
      const file = asFile(await h.dev.exportAll()), run = file.timers[0].liveSession!;
      file.timers[0].liveSession = null;
      file.sessions = [{ ...run, endedAt: run.startedAt + 4_000 }];
      h.tick(60_000); await h.dev[here]();
      return { ...h, card, act: () => h.dev.restore(asFile(file)) };
    }, async ({ dev, card, act }, cut) => {
      await dev.settle();
      assert.equal(await bothSavedAndLive(dev), 0, `${here}, write ${cut}`);
      assert.equal(await dev.settle(), false, "nothing more to do");
      await act();
      assert.equal(await bothSavedAndLive(dev), 0);
      const saved = await dev.totalMs(card.id), live = (await dev.view()).elapsedMs;
      // one left going may be forgotten, so it is never added to history: it ends, or goes on beside it
      if (here === "view") assert.ok(saved === 4_000 && (live === 0 || live === 60_000), `${saved} + ${live}`);
      else assert.deepEqual([saved, live], [64_000, 0], `${here}, write ${cut}, tried again`);
    });
  }
});

await test("a restore never writes a finished run back as live, not even for a moment", async () => {
  await cutAtEachWrite(async () => {
    const h = harness(), card = await h.dev.createCard("Writing");
    await h.dev.tap(card.id); h.tick(4_000);
    const file = asFile(await h.dev.exportAll());
    await h.dev.finish();
    return { ...h, act: () => h.dev.restore(asFile(file)) };
  }, async ({ dev }, cut) => assert.equal(await bothSavedAndLive(dev), 0, `write ${cut}`));
});

await test("settle: a timer delete cut off half-way keeps its time and leaves a card that still works", async () => {
  await cutAtEachWrite(async () => {
    const h = harness(), card = await h.dev.createCard("Writing");
    await h.dev.addTimer(card.id, { name: "Two" });
    await h.dev.tap(card.id); h.tick(4_000);
    const [first] = await h.dev.listTimers(card.id);
    return { ...h, card, act: () => h.dev.deleteTimer(first.id) };
  }, async ({ dev, card }, cut) => {
    assert.equal(await dev.settle(), cut > 1, `write ${cut}`);
    assert.equal(await dev.settle(), false, "nothing more to do");
    const v = await dev.view();
    assert.ok(v.timer, `write ${cut}: a timer is in`);
    assert.equal(await dev.totalMs(card.id) + v.elapsedMs, 4_000, `write ${cut}`);
    assert.equal((await dev.press()).state, cut === 1 ? "paused" : "running", `write ${cut}: and it answers`);
  });
});

await test("settle: after a Save that was cut off, what ran on since is a run of its own: nothing lost, nothing twice", async () => {
  for (const mode of ["up", "down"] as const) for (const after of ["running", "paused", "nothing", "finished"] as const) {
    if (after === "finished" && mode === "up") continue;
    const { dev, store, tick } = harness();
    const card = await dev.createCard("Writing", mode === "down" ? { defaultMode: "down", defaultTargetMs: 100_000 } : {});
    await dev.tap(card.id); tick(3_000); await dev.stop(); tick(7_000); await dev.press(); tick(61_000);
    assert.equal(await dev.settle(), false, "a run in progress is fine as it is");
    const run = (await dev.view()).timer!.liveSession!, before = await dev.view();
    if (after === "nothing") await dev.stop();
    await store.putSession(T.stop((await dev.view()).timer!.liveSession!, run.startedAt + 71_000));   // 64 s saved, the timer never cleared
    if (after === "paused") { tick(20_000); await dev.stop(); tick(9_000); }
    if (after === "running") tick(20_000);
    if (after === "finished") tick(500_000);
    const v = await dev.view(), since = after === "nothing" ? 0 : after === "finished" ? 36_000 : 20_000;
    assert.equal(await dev.settle(), true, after);
    assert.equal(await dev.settle(), false, "nothing more to do");
    const w = await dev.view();
    assert.equal(await dev.totalMs(card.id), 64_000, after);
    assert.deepEqual([w.state, w.elapsedMs, w.remainingMs], after === "nothing" ? ["ready", 0, null] : [v.state, since, v.remainingMs], after);
    if (since) { await dev.finish(); assert.equal(await dev.totalMs(card.id), 64_000 + since); }
    assert.equal(before.timer?.id, w.timer?.id);
  }
});

/** Another device on the same synced storage. Its next write to a timer waits: `half` is when it gets there, `go` lets it. */
function device(h: ReturnType<typeof harness>, ahead = 0) {
  let there = () => {}, go = () => {}, n = 0;
  const half = new Promise<void>(r => { there = r; }), open = new Promise<void>(r => { go = r; });
  const store = new Proxy(h.store, { get: (s: any, k) => typeof s[k] !== "function" ? s[k]
    : k !== "putTimer" && k !== "replaceRun" ? s[k].bind(s) : async (...a: unknown[]) => { there(); await open; return s[k](...a); } });
  return { dev: new Device(store, () => h.at() + ahead, () => `other${ahead}${n++}`), half, go };
}

await test("opening the page while another device saves leaves alone whatever that device did", async () => {
  const min = 60_000;
  for (const [what, act, down, ahead, last, state, live] of [
    ["a Save", "finish", null, 0, "page", "ready", 0],
    ["a Save, by clocks five minutes apart", "finish", null, 5 * min, "page", "ready", 0],
    ["a Save that ends after the page has written", "finish", null, 0, "save", "ready", 0],
    ["the big button's next round", "press", 4 * min, 0, "page", "running", min],
    ["Repeat on a stopwatch", "repeat", null, 0, "page", "running", min],
  ] as const) {
    const h = harness(), card = await h.dev.createCard("Writing", down ? { defaultMode: "down", defaultTargetMs: down } : {});
    await h.dev.tap(card.id); h.tick(4 * min);
    const a = device(h), b = device(h, ahead);
    const save = a.dev[act](); await a.half;               // in the history, and still on its timer
    h.tick(50);
    const page = b.dev.settle(); await Promise.race([b.half, page]);
    for (const [end, x] of last === "page" ? [[save, a], [page, b]] as const : [[page, b], [save, a]] as const) { x.go(); await end; }
    h.tick(min);
    const v = await h.dev.view();
    assert.deepEqual([v.state, Math.round(v.elapsedMs / 1000) * 1000, await h.dev.totalMs(card.id)], [state, live, 4 * min], what);
  }
});

await test("opening the page after a Save that was cut off puts it right, and keeps a pause and a name given meanwhile", async () => {
  const min = 60_000;
  for (const [what, wait, paused] of [["at once", 0, false], ["two minutes later", 2 * min, false], ["paused and renamed as the page opens", 2 * min, true]] as const) {
    const h = harness(), card = await h.dev.createCard("Writing");
    await h.dev.tap(card.id); h.tick(4 * min);
    const run = (await h.dev.view()).timer!.liveSession!;
    await h.store.putSession(T.stop(run, h.at())); h.tick(wait + 50);
    const b = device(h), page = b.dev.settle(); await b.half;
    if (paused) { await h.dev.stop(); await h.dev.configureTimer((await h.dev.view()).timer!.id, { name: "Draft" }); }
    b.go(); await page; h.tick(min);
    await h.dev.settle();                                    // the next page load
    const v = await h.dev.view();
    assert.deepEqual([v.state, v.elapsedMs, await h.dev.totalMs(card.id)], [paused ? "paused" : "running", wait + 50 + (paused ? 0 : min), 4 * min], what);
    if (paused) assert.equal(v.timer!.name, "Draft");
    assert.equal(await h.dev.settle(), false, "nothing more to do");
  }
});

await test("a restore that starts as another device pauses a half-saved run keeps all its time", async () => {
  const h = harness(), card = await h.dev.createCard("Writing"), before = asFile(await h.dev.exportAll());
  await h.dev.tap(card.id); h.tick(240_000);
  await h.store.putSession(T.stop((await h.dev.view()).timer!.liveSession!, h.at())); h.tick(120_000);
  const b = device(h), restore = b.dev.restore(before); await b.half;
  await h.dev.stop(); b.go(); await restore;
  const run = (await h.dev.listTimers(card.id))[0].liveSession;
  assert.deepEqual([await h.dev.totalMs(card.id), run && T.elapsed(run, h.at())], [240_000, 120_000]);
});

await test("settle: Repeat on what is left of a countdown starts the full length again", async () => {
  const { dev, store, tick } = harness();
  const card = await dev.createCard("Writing", { defaultMode: "down", defaultTargetMs: 25_000 });
  await dev.tap(card.id); tick(4_000);
  for (let cut = 0; cut < 2; cut++) {                      // cut off twice in one round
    const run = (await dev.view()).timer!.liveSession!;
    await store.putSession(T.stop(run, run.startedAt + 4_000));
    tick(5_000); await dev.settle();
  }
  assert.equal((await dev.view()).remainingMs, 11_000);
  tick(60_000);
  assert.equal((await dev.view()).state, "finished");
  assert.equal((await dev.repeat()).remainingMs, 25_000);
  assert.equal(await dev.totalMs(card.id), 25_000, "one round, however many pieces");
  tick(60_000);
  assert.equal((await dev.press()).remainingMs, 25_000, "and the round after that");
});

await test("restore: settles first, so a half-saved run loses nothing to an import", async () => {
  const { dev, store, tick } = harness();
  const card = await dev.createCard("Writing"), backup = asFile(await dev.exportAll());
  await dev.tap(card.id); tick(64_000);
  const run = (await dev.view()).timer!.liveSession!;
  await store.putSession({ ...run, endedAt: run.startedAt + 64_000 });
  tick(36_000); await dev.stop();
  await dev.restore(backup);
  assert.equal(await bothSavedAndLive(dev), 0);
  await dev.slot(card.id); await dev.finish();
  assert.equal(await dev.totalMs(card.id), 100_000);
});

await test("a card delete cut off at any write loses nothing, and can be tried again", async () => {
  await cutAtEachWrite(async () => {
    const h = harness(), card = await h.dev.createCard("Writing");
    await h.dev.addTimer(card.id, { name: "Two" });
    await h.dev.tap(card.id); h.tick(5_000); await h.dev.finish();
    await h.dev.tap(card.id); h.tick(64_000); await h.dev.lock();
    return { ...h, card, act: () => h.dev.deleteCard(card.id) };
  }, async ({ dev, card, tick }, cut) => {
    const all = async () => { const x = await dev.exportAll(); return [x.cards.length, x.timers.length, x.sessions.length]; };
    assert.deepEqual(await all(), [1, 2, 1], `write ${cut}: all there`);
    const run = (await dev.listTimers(card.id))[0].liveSession!;
    assert.equal(T.elapsed(run, run.pausedAt ?? run.startedAt + 64_000), 64_000, `write ${cut}: with its unsaved run`);
    if (cut > 1) { tick(9_000); assert.equal((await dev.exportAll()).timers.filter(t => T.runState(t.liveSession, run.startedAt + 90_000) === "running").length, 0, "held, not running out of sight"); }
    await dev.deleteCard(card.id);
    assert.deepEqual(await all(), [0, 0, 0], "and gone the second time");
    assert.deepEqual([(await dev.view()).state, (await dev.view()).locked], ["empty", false]);
  });
});

await test("undo: a run a file saved meanwhile comes back with the time it had, closed and once", async () => {
  for (const [state, ms] of [["paused", 64_000], ["running", 64_000], ["finished", 30_000]] as const) {
    const { dev, tick, at } = harness();
    const card = await dev.createCard("Writing", state === "finished" ? { defaultMode: "down", defaultTargetMs: 30_000 } : {});
    await dev.tap(card.id); tick(4_000);
    const file = asFile(await dev.exportAll()), run = file.timers[0].liveSession!;
    file.timers[0].liveSession = null;
    file.sessions = [{ ...run, endedAt: run.startedAt + 4_000 }];
    tick(60_000);
    if (state === "paused") await dev.stop();
    // what Undo keeps when the card is deleted, and hands back later: the run as it stood, held
    const timers = asFile(await dev.listTimers(card.id)).map(t => ({ ...t, liveSession: T.pause(t.liveSession!, at()) }));
    const undo = async () => dev.importAll({ version: 1, exportedAt: at(), cards: [card], timers,
      sessions: T.closedSince(timers, await dev.listSessions(), at()), slot: { cardId: null, activeTimerId: null } });
    await dev.deleteCard(card.id);
    tick(3_000); await dev.restore(asFile(file)); tick(5_000);
    await undo(); await undo();
    assert.equal(await dev.totalMs(card.id), ms, state);
    const all = await dev.listSessions();
    assert.equal(all.length, 1);
    assert.ok(all[0].endedAt);
    assert.equal((await dev.listTimers(card.id))[0].liveSession, null, "and not live as well");

    await dev.deleteCard(card.id); await undo();           // with no file in between, exactly what was there
    assert.deepEqual(await dev.listTimers(card.id), timers);
    assert.equal((await dev.listSessions()).length, 0);
  }
});

await test("pure: dayCountOf counts whole calendar days, both directions", async () => {
  const card = (deadline: number, kind: "until" | "since") =>
    ({ id: "c", name: "C", category: null, color: null, nfcUid: null, createdAt: 0, deadline, deadlineKind: kind }) as Card;
  const day = (y: number, m: number, d: number, h = 0) => new Date(y, m - 1, d, h).getTime();
  const now = day(2026, 3, 5, 14);                     // an afternoon, mid-day
  assert.deepEqual(T.dayCountOf(card(day(2026, 3, 5), "until"), now), { days: 0, kind: "until", passed: true });
  assert.deepEqual(T.dayCountOf(card(day(2026, 3, 6), "until"), now), { days: 1, kind: "until", passed: false });
  assert.deepEqual(T.dayCountOf(card(day(2026, 4, 16), "until"), now), { days: 42, kind: "until", passed: false });
  assert.deepEqual(T.dayCountOf(card(day(2026, 3, 1), "until"), now), { days: 0, kind: "until", passed: true });
  assert.deepEqual(T.dayCountOf(card(day(2026, 3, 5), "since"), now), { days: 0, kind: "since", passed: false });
  assert.deepEqual(T.dayCountOf(card(day(2026, 2, 17), "since"), now), { days: 16, kind: "since", passed: false });
  assert.equal(T.dayCountOf(null, now), null);
  // The count must not flip partway through the day, and must not lose a day to a
  // DST change inside the span. (TZ=America/New_York exercises 2026-03-08.)
  for (const hour of [0, 1, 2, 3, 12, 23]) {
    const at = day(2026, 3, 9, hour);
    assert.equal(T.dayCountOf(card(day(2026, 3, 5), "since"), at)!.days, 4, `since drifted at ${hour}:00`);
    assert.equal(T.dayCountOf(card(day(2026, 3, 13), "until"), at)!.days, 4, `until drifted at ${hour}:00`);
  }
});

console.log(`\n${passed} core checks passed.`);
