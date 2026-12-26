// The Device: the high-level API every interface drives. Wraps a Storage adapter
// and the pure timer logic into the actions a user actually takes.
//
// Model: a Card owns up to MAX_TIMERS Timers. The slot holds one card + one active
// timer. Each timer carries its OWN in-progress session (timer.liveSession), so
// switching timers SUSPENDS the current one and RESUMES the target — nothing is
// lost. Finishing (or a natural countdown end / repeat / timer delete) banks the
// active session into history; stop = freeze & keep, reset = discard.

                                                                                                                                      
import { MAX_TIMERS } from "./types.js";
import * as T from "./timer.js";

/** Drop keys whose value is undefined so a partial config only changes what's set. */
function stripUndefined                  (o   )             {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))              ;
}

/** Make a CLI/URL-safe id from a name: "Crochet Time!" -> "crochet-time". */
export function slugify(name        )         {
  const base = name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return base || "card";
}

/** One spelling per tag: "04a2b1c3" / "04-a2-b1-c3" -> "04:A2:B1:C3". Anything that
 *  isn't a hex UID is kept as typed. */
export function normalizeNfcUid(uid        )         {
  const hex = uid.replace(/[\s:-]/g, "");
  return /^([0-9a-f]{2})+$/i.test(hex) ? hex.toUpperCase().match(/../g) .join(":") : uid.trim();
}

/** A sensible auto-name for a new timer from its config. */
export function defaultTimerName(mode           , targetMs               )         {
  if (mode === "up") return "Stopwatch";
  const min = targetMs ? Math.round(targetMs / 60000) : 0;
  return min ? `${min} min` : "Countdown";
}

export class Device {
          store         ;
          now              ;
          newId              ;

  constructor(
    store         ,
    now               = () => Date.now(),
    newId               = () => Math.random().toString(36).slice(2, 10),
  ) {
    this.store = store;
    this.now = now;
    this.newId = newId;
  }

  // ── Cards ──────────────────────────────────────────────────────
  async createCard(name        , opts   
                                                                                                     
                                                                                  
                                                                                      
    = {})                {
    let id = opts.id ?? slugify(name);
    if (await this.store.getCard(id)) {
      let n = 2;
      while (await this.store.getCard(`${id}-${n}`)) n++;
      id = `${id}-${n}`;
    }
    const card       = {
      id,
      name: name.trim() || id,
      category: opts.category ?? null,
      color: opts.color ?? null,
      emblem: opts.emblem ?? null,
      foil: opts.foil ?? null,
      texture: opts.texture ?? null,
      nfcUid: null,
      createdAt: this.now(),
      lastTimerId: null,
      deadline: null,
      deadlineKind: "until",
    };
    await this.store.createCard(card);
    // Seed a first timer so a fresh card is immediately usable.
    const mode = opts.defaultMode ?? "up";
    const targetMs = mode === "down" ? opts.defaultTargetMs ?? null : null;
    await this.addTimer(id, { mode, targetMs, alarmStyle: opts.alarmStyle ?? "chime" });
    return (await this.store.getCard(id)) ;
  }

  /** Set card-level config (deadline / category / color). Only provided keys change. */
  async configureCard(id        , cfg   
                                                          
                                                    
                                                                          
   )                {
    const card = await this.requireCard(id);
    const updated       = { ...card, ...stripUndefined(cfg) };
    await this.store.updateCard(updated);
    return updated;
  }

  listCards()                  { return this.store.listCards(); }
  getCard(id        )                       { return this.store.getCard(id); }

  async renameCard(id        , name        )                {
    const card = await this.requireCard(id);
    const updated = { ...card, name: name.trim() || card.name };
    await this.store.updateCard(updated);
    return updated;
  }

  /** Pair a tag with a card, or unpair with null. A tag drives exactly one card, so
   *  one already paired elsewhere throws unless `move` says to take it from that card. */
  async registerNfc(id        , uid               , opts                     = {})                {
    const card = await this.requireCard(id);
    const nfcUid = uid === null ? null : normalizeNfcUid(uid);
    if (nfcUid === "") throw new Error("The tag id is empty");
    const holder = uid === null ? null : await this.cardByNfc(uid);
    if (holder && holder.id !== id) {
      if (!opts.move) throw new Error(`Tag ${nfcUid} is already paired with "${holder.name}"`);
      await this.store.updateCard({ ...holder, nfcUid: null });
    }
    const updated = { ...card, nfcUid };
    await this.store.updateCard(updated);
    return updated;
  }

  /** Normalized spelling first, then as given: tags stored before normalizing existed
   *  keep matching. */
          async cardByNfc(uid        )                       {
    return await this.store.getCardByNfc(normalizeNfcUid(uid)) ?? await this.store.getCardByNfc(uid);
  }

  /** Delete a card, its timers, and its history. A loaded card is held and taken out first,
   *  even while locked, so wherever this is cut off the card is either all there or gone. */
  async deleteCard(id        )                {
    const slot = await this.getSlot();
    if (slot.cardId === id) {
      await this.suspendActive(slot);
      await this.store.setSlot({ cardId: null, activeTimerId: null, locked: false });
    }
    await this.store.deleteCard(id);
  }

  // ── Timers (within a card) ─────────────────────────────────────

  listTimers(cardId        )                   { return this.store.listTimers(cardId); }

  /** Add a timer to a card. Throws if the card already has MAX_TIMERS.
   *  Returns the created timer. The card's lastTimerId points at it if it was the first. */
  async addTimer(cardId        , cfg   
                                                                                       
    = {})                 {
    const card = await this.requireCard(cardId);
    const existing = await this.store.listTimers(cardId);
    if (existing.length >= MAX_TIMERS) {
      throw new Error(`Card "${cardId}" already has the maximum of ${MAX_TIMERS} timers`);
    }
    const mode = cfg.mode ?? "up";
    const targetMs = mode === "down" ? cfg.targetMs ?? null : null;
    const timer        = {
      id: this.newId(),
      cardId,
      name: (cfg.name ?? "").trim() || defaultTimerName(mode, targetMs),
      mode,
      targetMs,
      alarmStyle: cfg.alarmStyle ?? "chime",
      liveSession: null,
      order: existing.length,
      createdAt: this.now(),
    };
    await this.store.putTimer(timer);
    // First timer on the card becomes its default-loaded one.
    if (!card.lastTimerId) await this.store.updateCard({ ...card, lastTimerId: timer.id });
    return timer;
  }

  /** Edit a timer's config. Changing mode/target only affects future sessions;
   *  a running session is left alone (stop it first to apply a new countdown). */
  async configureTimer(timerId        , cfg   
                                                                                       
   )                 {
    const timer = await this.requireTimer(timerId);
    const next        = { ...timer, ...stripUndefined(cfg) };
    if (next.mode === "up") next.targetMs = null;
    await this.store.putTimer(next);
    return next;
  }

  /** Delete a timer. Its in-progress session (if any) is saved to history first.
   *  If it was the active/last timer, the card falls back to another (or none). */
  async deleteTimer(timerId        )                    {
    const timer = await this.requireTimer(timerId);
    if (timer.liveSession) await this.finalize(timer.liveSession);
    await this.store.deleteTimer(timerId);

    const card = await this.store.getCard(timer.cardId);
    if (card) {
      const remaining = await this.store.listTimers(timer.cardId);
      if (card.lastTimerId === timerId) {
        await this.store.updateCard({ ...card, lastTimerId: remaining[0]?.id ?? null });
      }
      // If the deleted timer was active in the slot, repoint the slot.
      const slot = await this.getSlot();
      if (slot.cardId === card.id && slot.activeTimerId === timerId) {
        await this.store.setSlot({ ...slot, activeTimerId: remaining[0]?.id ?? null });
      }
    }
    return this.view();
  }

  /** Switch the active timer on the slotted card. SUSPENDS the current timer
   *  (pauses its session, kept on the timer) and activates the target (its held
   *  session resumes when pressed; a paused held session stays paused until press). */
  async switchTimer(timerId        )                    {
    const slot = await this.getSlot();
    if (!slot.cardId || slot.locked) return this.view();
    const target = await this.store.getTimer(timerId);
    if (!target || target.cardId !== slot.cardId) return this.view(); // not this card's timer
    if (slot.activeTimerId === timerId) return this.view();           // already active

    // Suspend the outgoing timer: if it's running, pause it (held on the timer).
    if (slot.activeTimerId) {
      const current = await this.store.getTimer(slot.activeTimerId);
      if (current?.liveSession && current.liveSession.pausedAt === null && current.liveSession.endedAt === null) {
        await this.store.putTimer({ ...current, liveSession: T.pause(current.liveSession, this.now()) });
      }
    }
    await this.store.setSlot({ ...slot, activeTimerId: timerId });
    // Remember this as the card's last-used timer.
    const card = await this.store.getCard(slot.cardId);
    if (card) await this.store.updateCard({ ...card, lastTimerId: timerId });
    return this.view();
  }

  /** Choose which timer a card's next tap starts. On the loaded card that is
   *  switchTimer(); on any other card it leaves the running timer alone. */
  async setNextTimer(cardId        , timerId        )                    {
    const card = await this.requireCard(cardId);
    const timer = await this.requireTimer(timerId);
    if (timer.cardId !== cardId) throw new Error(`Timer "${timer.name}" is not on card "${cardId}"`);
    if ((await this.getSlot()).cardId === cardId) return this.switchTimer(timerId);
    await this.store.updateCard({ ...card, lastTimerId: timerId });
    return this.view();
  }

  // ── The slot ───────────────────────────────────────────────────

  /** Tap a card on the reader: load it if it isn't loaded, then press the big button.
   *  So a new card starts (holding the previous one), and the loaded card toggles.
   *  While locked, another card is refused but the loaded one stays live, like press(). */
  async tap(cardId        )                    {
    const v = await this.slot(cardId);
    return v.card?.id === cardId ? this.press() : v;
  }

  /** Tap by tag. An unknown tag changes nothing. */
  async tapByNfc(uid        )                    {
    const card = await this.cardByNfc(uid);
    return card ? this.tap(card.id) : this.view();
  }

  /** Put a card into the device. Suspends the previous card's active timer (held),
   *  loads this card's last-used timer. Ignored while locked: the lock holds the
   *  card in the slot — unlock first. */
  async slot(cardId        )                    {
    await this.requireCard(cardId);
    const current = await this.getSlot();
    if (current.locked) return this.view();
    if (current.cardId === cardId) return this.view();
    // Suspend the outgoing card's active timer (pause if running — kept on timer).
    await this.suspendActive(current);
    const card = await this.store.getCard(cardId);
    const timers = await this.store.listTimers(cardId);
    const activeTimerId = card?.lastTimerId && timers.some(t => t.id === card.lastTimerId)
      ? card.lastTimerId
      : timers[0]?.id ?? null;
    await this.store.setSlot({ cardId, activeTimerId, locked: false });
    return this.view();
  }

  async slotByNfc(nfcUid        )                    {
    const card = await this.cardByNfc(nfcUid);
    if (!card) return this.view();
    return this.slot(card.id);
  }

  /** Remove the card from the device. Its active timer is suspended (held, not lost).
   *  Ignored while locked. */
  async eject()                    {
    const slot = await this.getSlot();
    if (slot.locked) return this.view();
    await this.suspendActive(slot);
    await this.store.setSlot({ cardId: null, activeTimerId: null, locked: false });
    return this.view();
  }

  // ── The big button ─────────────────────────────────────────────

  /** One press, on the ACTIVE timer:
   *  ready -> start (using the timer's mode/target), running -> pause, paused -> resume,
   *  finished -> repeat (save the round, restart it at the same duration).
   *  No-op only when there's no active timer.
   *  The big button stays LIVE while locked: the lock freezes the card and its
   *  configuration (eject/slot/switch/stop/reset/finish), but you can still
   *  start/pause/resume/repeat the running session. `press` alone ignores the lock. */
  async press(opts                                          = {})                    {
    const slot = await this.getSlot();
    if (!slot.cardId || !slot.activeTimerId) return this.view();
    const timer = await this.store.getTimer(slot.activeTimerId);
    if (!timer) return this.view();
    // on record before it runs: a stand-in could change under a running timer
    if (!(await this.store.getSlot()).activeTimerId) await this.store.setSlot(slot);
    const now = this.now();
    const action = T.bigButtonAction(T.runState(timer.liveSession, now));
    switch (action) {
      case "start": {
        const mode = opts.mode ?? timer.mode;
        const targetMs = opts.targetMs ?? (mode === "down" ? timer.targetMs : null);
        const s = T.startSession(this.newId(), timer.cardId, timer.id, now, mode, targetMs);
        await this.store.putTimer({ ...timer, liveSession: s });
        break;
      }
      case "pause":
        await this.store.putTimer({ ...timer, liveSession: T.pause(timer.liveSession , now) });
        break;
      case "resume":
        await this.store.putTimer({ ...timer, liveSession: T.resume(timer.liveSession , now) });
        break;
      case "noop":
        // finished — pressing again repeats the round (device's repeat function).
        if (timer.liveSession && T.runState(timer.liveSession, now) === "finished") return this.repeat();
        break;
    }
    return this.view();
  }

  /** Repeat: save the active timer's finished (or in-progress) session to history,
   *  then start a fresh session at the SAME mode/duration as the one that just ran.
   *  This is the device's "repeat" — one action begins the next identical round.
   *  Like press(), repeat() IGNORES the lock: it is what the big button does in the
   *  finished state, and the lock protects the surroundings, not the run. Blocking it
   *  trapped a locked, ringing countdown — stop/reset/finish are all frozen, so the
   *  only way out was the lock latch itself. */
  async repeat()                    {
    const slot = await this.getSlot();
    if (!slot.activeTimerId) return this.view();
    const timer = await this.store.getTimer(slot.activeTimerId);
    if (!timer || !timer.liveSession) return this.view(); // nothing to repeat
    const prev = timer.liveSession;
    await this.finalize(prev);                              // save the round
    const now = this.now();
    const next = T.startSession(this.newId(), timer.cardId, timer.id, now, prev.mode, prev.fullMs ?? prev.targetMs);
    await this.store.putTimer({ ...timer, liveSession: next });
    return this.view();
  }

  /** Stop = freeze & keep. Pauses the active timer's run and HOLDS it (no history
   *  write, readout stays where it is). Resume with the big button later. The run is
   *  only banked to history when it finishes naturally, is repeated, the timer is
   *  deleted, or you call finish(). Ignored while locked. */
  async stop()                    {
    const slot = await this.getSlot();
    if (slot.locked || !slot.activeTimerId) return this.view();
    const timer = await this.store.getTimer(slot.activeTimerId);
    if (timer?.liveSession && timer.liveSession.pausedAt === null && timer.liveSession.endedAt === null) {
      await this.store.putTimer({ ...timer, liveSession: T.pause(timer.liveSession, this.now()) });
    }
    return this.view();
  }

  /** Reset = discard the current run. Clears the active timer's session WITHOUT
   *  writing it to history, so a countdown returns to its full duration / a
   *  stopwatch to zero. Exception: a FINISHED countdown banks its round first —
   *  that time fully elapsed, and earned time can't be discarded. Ignored while
   *  locked. */
  async reset()                    {
    const slot = await this.getSlot();
    if (slot.locked || !slot.activeTimerId) return this.view();
    const timer = await this.store.getTimer(slot.activeTimerId);
    if (timer?.liveSession) {
      if (T.runState(timer.liveSession, this.now()) === "finished") await this.finalize(timer.liveSession);
      await this.store.putTimer({ ...timer, liveSession: null });
    }
    return this.view();
  }

  /** Finish = bank the current run to history and clear it (the timer goes idle,
   *  ready for a fresh start). The explicit "this run is done, save it" action. */
  async finish()                    {
    const slot = await this.getSlot();
    if (slot.locked || !slot.activeTimerId) return this.view();
    const timer = await this.store.getTimer(slot.activeTimerId);
    if (timer?.liveSession) {
      await this.finalize(timer.liveSession);
      await this.store.putTimer({ ...timer, liveSession: null });
    }
    return this.view();
  }

  async lock(on          )                    {
    const slot = await this.getSlot();
    await this.store.setSlot({ ...slot, locked: on ?? !slot.locked });
    return this.view();
  }

  // ── Reading ────────────────────────────────────────────────────

  async view()                    {
    const slot = await this.getSlot();
    const card = slot.cardId ? await this.store.getCard(slot.cardId) : null;
    const timers = card ? await this.store.listTimers(card.id) : [];
    const timer = slot.activeTimerId ? timers.find(t => t.id === slot.activeTimerId) ?? null : null;
    return T.viewOf(card, timer, timers, this.now(), slot.locked ?? false);
  }

  listSessions(cardId         )                     { return this.store.listSessions(cardId); }

  /** Total tracked ms for a card across all completed sessions (all its timers). */
  async totalMs(cardId        )                  {
    const sessions = await this.store.listSessions(cardId);
    return sessions.reduce((sum, s) => sum + T.elapsed(s, this.now()), 0);
  }

  /** Total tracked ms for a single timer across its completed sessions. */
  async timerTotalMs(timerId        )                  {
    const timer = await this.store.getTimer(timerId);
    if (!timer) return 0;
    const sessions = await this.store.listSessions(timer.cardId);
    return sessions.filter(s => s.timerId === timerId).reduce((sum, s) => sum + T.elapsed(s, this.now()), 0);
  }

  /** Gather everything the stats functions need: all sessions + all cards + all
   *  timers. The caller runs core/stats.ts functions over the result. */
  async statsData()                                                                                {
    const cards = await this.store.listCards();
    const sessions = await this.store.listSessions();
    const timers = (await Promise.all(cards.map(c => this.store.listTimers(c.id)))).flat();
    return { sessions, cards, timers, now: this.now() };
  }

  // ── Portability: export / import the whole dataset ──────────────
  // Used for backups and for moving between storage backends (local ↔ Supabase).

  /** Snapshot the entire dataset as a plain JSON-able object. */
  async exportAll()                           {
    const cards = await this.store.listCards();
    const timers = (await Promise.all(cards.map(c => this.store.listTimers(c.id)))).flat();
    const sessions = await this.store.listSessions();
    const slot = await this.store.getSlot();
    return { version: 1, exportedAt: this.now(), cards, timers, sessions, slot };
  }

  /** Bring back a backup file. A run that was going when it was made returns paused at that
   *  moment: nobody can say what happened since, and saved time can't be corrected.
   *  Cards and timers already here keep their name and settings, as nothing records which
   *  side changed last.
   *
   *  A timer running here is left alone, with its card and lock in the machine ("kept"),
   *  unless history says that run is over ("ended"). Otherwise the backup's card goes in.
   *  `runsLeftOut` counts unfinished runs with time that stays only in the file. */
  async restore(backup                 )                                                                                                                        {
    await this.settle();
    const now = this.now(), at = backup.exportedAt ?? now;
    const saved = await this.historyWith(backup.sessions ?? []), filed = new Set((backup.sessions ?? []).map(s => s.id));
    const { state, timer: mine } = await this.view();
    const running = state !== "running" ? "none" : saved.has(mine .liveSession .id) ? "ended" : "kept";
    const slot = running === "kept" ? await this.getSlot() : backup.slot;

    let runsLeftOut = 0;
    const timers = await Promise.all((backup.timers ?? []).map(async t => {
      const here = await this.store.getTimer(t.id), held = t.liveSession && T.pause(t.liveSession, at);
      // both saved and live in the file: its Save was cut off, and only what ran on is unfinished
      const done = held && filed.has(held.id) && saved.get(held.id), run = done ? this.ranOn(held, done, now) : held;
      // that may be here already, put right by settle(): then it is known by when it started
      const same = done && run && [...saved.values(), here?.liveSession].find(s => s?.timerId === t.id && s.startedAt === run.startedAt && s.id !== held.id);
      if (same) run.id = same.id;
      const own = here?.liveSession && !saved.has(here.liveSession.id) ? here.liveSession : null;
      const leaveAlone = own && ((running === "kept" && t.id === mine .id) || !T.wentFurther(run, own, now));
      const stays = run && (saved.get(run.id) ?? (leaveAlone ? own : run));
      if (run && (stays .id !== run.id || T.elapsed(stays , now) < T.elapsed(run, now))) runsLeftOut++;
      return { ...(here ?? t), liveSession: leaveAlone ? own : run };
    }));
    const cards = await Promise.all((backup.cards ?? []).map(c => this.besideOurs(c)));
    return { ...await this.importAll({ ...backup, cards, timers, slot }), running, runsLeftOut };
  }

  /** Write an exported dataset into the current store. Merge (upsert) by id so it's
   *  safe to import into an existing store; existing rows with the same id are
   *  overwritten, except that a run in progress here is kept: the file still has its
   *  own copy, this one exists nowhere else. Returns counts of what was written. */
  async importAll(data                 )                                                               {
    // the longest read, so the likeliest to fail: do it before anything is written
    const history = await this.historyWith(data.sessions ?? []), ended = new Set(history.keys());
    for (const c of data.cards ?? []) {
      // upsert: create if absent, else update.
      if (await this.store.getCard(c.id)) await this.store.updateCard(c);
      else await this.store.createCard(c);
    }
    for (const s of data.sessions ?? []) await this.store.putSession(history.get(s.id) );
    for (const t of data.timers ?? []) {
      const own = (await this.store.getTimer(t.id))?.liveSession;
      const keep = own && !ended.has(own.id) && !T.wentFurther(t.liveSession, own, this.now());
      const liveSession = keep ? own : t.liveSession && ended.has(t.liveSession.id) ? null : t.liveSession;
      await this.store.putTimer({ ...t, liveSession });
    }
    if (data.slot) await this.store.setSlot(data.slot);
    await this.settleRuns(ended);
    return { cards: data.cards?.length ?? 0, timers: data.timers?.length ?? 0, sessions: data.sessions?.length ?? 0 };
  }

  /** Put right what a change cut off half-way can leave: a run both in history and still on
   *  its timer, which would count twice, or a machine still set to a deleted timer. What ran
   *  on after it was saved becomes a run of its own, so nothing is lost. True if there was
   *  anything to do. Safe to repeat. */
  async settle()                   {
    const now = this.now(), saved = new Map((await this.store.listSessions()).map(s => [s.id, s]));
    let changed = false;
    for (const card of await this.store.listCards()) for (const timer of await this.store.listTimers(card.id)) {
      const run = timer.liveSession, done = run && saved.get(run.id);
      if (!run || !done) continue;
      await this.store.putTimer({ ...timer, liveSession: this.ranOn(run, done, now) });
      changed = true;
    }
    const slot = await this.store.getSlot();
    if (slot.activeTimerId && !await this.store.getTimer(slot.activeTimerId)) {
      await this.store.setSlot({ ...slot, activeTimerId: null });   // getSlot() finds the card's next one
      changed = true;
    }
    return changed;
  }

  // ── internals ──────────────────────────────────────────────────

  /** The slot, never stuck without a timer. Deleting a loaded card's only timer leaves
   *  the slot with none, and one added or restored later must work at the next tap. */
          async getSlot()                {
    const slot = await this.store.getSlot();
    if (!slot.cardId || slot.activeTimerId) return slot;
    const timers = await this.store.listTimers(slot.cardId);
    const last = (await this.store.getCard(slot.cardId))?.lastTimerId;
    return { ...slot, activeTimerId: (timers.find(t => t.id === last) ?? timers[0])?.id ?? null };
  }

  /** Pause (suspend) the slot's active timer if it's running — keeps it on the timer. */
          async suspendActive(slot                                                         )                {
    if (!slot.activeTimerId) return;
    const timer = await this.store.getTimer(slot.activeTimerId);
    if (timer?.liveSession && timer.liveSession.pausedAt === null && timer.liveSession.endedAt === null) {
      await this.store.putTimer({ ...timer, liveSession: T.pause(timer.liveSession, this.now()) });
    }
  }

  /** What ran on after `done` was saved from `run`, as a run of its own, or null. */
          ranOn(run         , done         , now        )                 {
    const ms = T.elapsed(done, now);
    return T.elapsed(run, now) > ms ? { ...run, id: this.newId(), startedAt: run.startedAt + ms,
      ...(run.targetMs && { targetMs: run.targetMs - ms, fullMs: run.fullMs ?? run.targetMs }) } : null;
  }

  /** History as it will be with `sessions` added. The file may have saved a run earlier than it
   *  was saved, paused or rang here: the longer time is kept. Not for one still running, which
   *  may just have been forgotten. */
          async historyWith(sessions           )                                {
    const now = this.now(), history = new Map((await this.store.listSessions()).map(s => [s.id, s])), here = new Map(history);
    for (const run of await this.liveRuns())
      if (!here.has(run.id) && T.runState(run, now) !== "running") here.set(run.id, T.stop(run, now));
    for (const s of sessions) {
      const own = here.get(s.id);
      history.set(s.id, own && T.elapsed(own, now) > T.elapsed(s, now) ? own : s);
    }
    return history;
  }

          async liveRuns()                     {
    const timers = await Promise.all((await this.store.listCards()).map(c => this.store.listTimers(c.id)));
    return timers.flat().flatMap(t => t.liveSession ?? []);
  }

          async finalize(session         )                {
    const stopped = T.stop(session, this.now());
    await this.store.putSession(stopped);
  }

  /** A backup's card as it should be stored here. The same card stays as it is. Ids come from
   *  names, so a different card can have this id: it keeps what it has and gains the rest.
   *  A tag that another card holds by now stays there. */
          async besideOurs(c      )                {
    const here = await this.store.getCard(c.id);
    if (here && here.createdAt === c.createdAt) return here;
    const nfcUid = c.nfcUid && await this.cardByNfc(c.nfcUid) ? null : c.nfcUid;
    const ours = Object.entries(here ?? {}).filter(([k, v]) => v != null && (k !== "deadlineKind" || here?.deadline != null));
    return { ...c, nfcUid, ...Object.fromEntries(ours) };
  }

  /** After an import, hold the rules a file made earlier or elsewhere can't know about.
   *  A run that reached history is over: brought back live, its time would count twice.
   *  And only the active timer runs: any other is suspended, as a card swap would. */
          async settleRuns(ended             )                {
    const { activeTimerId } = await this.store.getSlot();
    for (const card of await this.store.listCards()) {
      for (const timer of await this.store.listTimers(card.id)) {
        const run = timer.liveSession;
        if (!run) continue;
        const liveSession = ended.has(run.id) ? null : timer.id === activeTimerId ? run : T.pause(run, this.now());
        if (liveSession !== run) await this.store.putTimer({ ...timer, liveSession });
      }
    }
  }

          async requireCard(id        )                {
    const card = await this.store.getCard(id);
    if (!card) throw new Error(`No card with id "${id}"`);
    return card;
  }

          async requireTimer(id        )                 {
    const timer = await this.store.getTimer(id);
    if (!timer) throw new Error(`No timer with id "${id}"`);
    return timer;
  }
}
