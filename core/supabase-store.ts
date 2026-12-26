// Supabase storage adapter — opt-in cloud sync, shared by CLI/Pi and the web.
// Implements the SAME Storage interface as SqliteStore and IdbStore, so the core,
// timer logic, big button, and every view are identical. Only persistence differs.
//
// The query code below is runtime-agnostic: it takes an already-created supabase
// client. The ONLY thing that differs between Node and the browser is where that
// client's `createClient` is imported from — see makeSupabaseStoreNode (Node) and
// the web settings code (browser, CDN import). Schema: sql/supabase.sql.
//
// Supabase v2 calls never reject — they resolve to { data, error }. We throw on
// `error` so failures surface loudly rather than silently corrupting state.

import type { Storage, Card, Timer, Session, Slot } from "./types.ts";

/** The subset of the supabase-js client we use. Kept minimal so either runtime's
 *  client (Node import or browser CDN import) satisfies it without type wrangling. */
export interface SupabaseClientLike {
  from(table: string): any;
}

const SLOT_ID = 0; // single-row slot table, id always 0

export class SupabaseStore implements Storage {
  private sb: SupabaseClientLike;
  constructor(client: SupabaseClientLike) { this.sb = client; }

  /** Throw on a Supabase error so callers don't proceed on a failed write. */
  private check<T>(res: { data: T; error: any }): T {
    if (res.error) throw new Error(`supabase: ${res.error.message ?? res.error}`);
    return res.data;
  }

  // ── row <-> model mapping (snake_case columns) ────────────────
  private toCard(r: any): Card {
    return { id: r.id, name: r.name, category: r.category, color: r.color, nfcUid: r.nfc_uid,
             emblem: r.emblem ?? null, foil: r.foil ?? null, texture: r.texture ?? null,
             createdAt: r.created_at, lastTimerId: r.last_timer_id ?? null,
             deadline: r.deadline ?? null, deadlineKind: r.deadline_kind ?? "until" };
  }
  private cardRow(c: Card) {
    return { id: c.id, name: c.name, category: c.category, color: c.color, nfc_uid: c.nfcUid,
             emblem: c.emblem ?? null, foil: c.foil ?? null, texture: c.texture ?? null,
             created_at: c.createdAt, last_timer_id: c.lastTimerId ?? null,
             deadline: c.deadline ?? null, deadline_kind: c.deadlineKind ?? "until" };
  }
  private toTimer(r: any): Timer {
    return { id: r.id, cardId: r.card_id, name: r.name, mode: r.mode, targetMs: r.target_ms,
             alarmStyle: r.alarm_style, liveSession: r.live_session ?? null, order: r.ord, createdAt: r.created_at };
  }
  private timerRow(t: Timer) {
    return { id: t.id, card_id: t.cardId, name: t.name, mode: t.mode, target_ms: t.targetMs,
             alarm_style: t.alarmStyle, live_session: t.liveSession, ord: t.order, created_at: t.createdAt };
  }
  private toSession(r: any): Session {
    return { id: r.id, cardId: r.card_id, timerId: r.timer_id, mode: r.mode, targetMs: r.target_ms,
             startedAt: r.started_at, endedAt: r.ended_at, pausedMs: r.paused_ms, pausedAt: r.paused_at };
  }
  private sessionRow(s: Session) {
    return { id: s.id, card_id: s.cardId, timer_id: s.timerId, mode: s.mode, target_ms: s.targetMs,
             started_at: s.startedAt, ended_at: s.endedAt, paused_ms: s.pausedMs, paused_at: s.pausedAt };
  }

  // ── Cards ─────────────────────────────────────────────────────
  async createCard(c: Card) { this.check(await this.sb.from("cards").insert(this.cardRow(c))); }
  async getCard(id: string) {
    const d = this.check(await this.sb.from("cards").select("*").eq("id", id).maybeSingle());
    return d ? this.toCard(d) : null;
  }
  async listCards() {
    const d = this.check(await this.sb.from("cards").select("*").order("created_at")) ?? [];
    return d.map((r: any) => this.toCard(r));
  }
  async updateCard(c: Card) { this.check(await this.sb.from("cards").update(this.cardRow(c)).eq("id", c.id)); }
  async deleteCard(id: string) {
    // The card first: the schema deletes its timers and sessions with it, in one step. The
    // other two only find something in tables made without that.
    this.check(await this.sb.from("cards").delete().eq("id", id));
    this.check(await this.sb.from("sessions").delete().eq("card_id", id));
    this.check(await this.sb.from("timers").delete().eq("card_id", id));
  }
  async getCardByNfc(uid: string) {
    const d = this.check(await this.sb.from("cards").select("*").eq("nfc_uid", uid).maybeSingle());
    return d ? this.toCard(d) : null;
  }

  // ── Timers (upsert: insert-or-replace by id) ──────────────────
  async putTimer(t: Timer) { this.check(await this.sb.from("timers").upsert(this.timerRow(t))); }
  /** One update, so Postgres checks and writes in one step. live_session is jsonb: it is compared
   *  by value. RELEASE GATE: not yet tried on a real project. A filter that
   *  never matched would give no error, and cut-off Saves would no longer be put right. Before a
   *  release, see it match and not match on a throwaway project with made-up rows. */
  async replaceRun(id: string, was: Session, next: Session | null) {
    this.check(await this.sb.from("timers").update({ live_session: next }).eq("id", id).eq("live_session", JSON.stringify(was)));
  }
  async getTimer(id: string) {
    const d = this.check(await this.sb.from("timers").select("*").eq("id", id).maybeSingle());
    return d ? this.toTimer(d) : null;
  }
  async listTimers(cardId: string) {
    const d = this.check(await this.sb.from("timers").select("*").eq("card_id", cardId).order("ord")) ?? [];
    return d.map((r: any) => this.toTimer(r));
  }
  async deleteTimer(id: string) { this.check(await this.sb.from("timers").delete().eq("id", id)); }

  // ── Sessions ──────────────────────────────────────────────────
  async putSession(s: Session) { this.check(await this.sb.from("sessions").upsert(this.sessionRow(s))); }
  /** Supabase answers with 1,000 rows at most (a project can change that) and doesn't say
   *  when it left some out, so keep asking for what comes after the last id. Counting rows
   *  instead would skip or repeat some when another device changes the history meanwhile. */
  async listSessions(cardId?: string) {
    const rows: any[] = [];
    for (let left = 1; left > 0;) {
      let q = this.sb.from("sessions").select("*", { count: "exact" }).order("id").limit(1000);
      if (cardId) q = q.eq("card_id", cardId);
      if (rows.length) q = q.gt("id", rows[rows.length - 1].id);
      const res = await q;
      const page: any[] = this.check(res) ?? [];
      rows.push(...page);
      left = page.length && (res.count ?? Infinity) - page.length;   // no total: go on until a page is empty
    }
    // oldest first; those that started together stay in id order
    return rows.map(r => this.toSession(r)).sort((a, b) => a.startedAt - b.startedAt);
  }

  // ── Slot (single row, id = 0) ─────────────────────────────────
  async getSlot(): Promise<Slot> {
    const r = this.check(await this.sb.from("slot").select("*").eq("id", SLOT_ID).maybeSingle());
    return { cardId: r?.card_id ?? null, activeTimerId: r?.active_timer_id ?? null, locked: !!r?.locked };
  }
  async setSlot(slot: Slot) {
    this.check(await this.sb.from("slot").upsert({
      id: SLOT_ID, card_id: slot.cardId, active_timer_id: slot.activeTimerId, locked: !!slot.locked,
    }));
  }
}

/** Node/CLI factory: dynamically import supabase-js (the npm package) and wrap it.
 *  Browser builds DON'T use this — they import createClient from the esm.sh CDN
 *  and pass the client to `new SupabaseStore(client)` directly. */
export async function makeSupabaseStoreNode(url: string, anonKey: string): Promise<SupabaseStore> {
  let createClient: any;
  try {
    ({ createClient } = await import("@supabase/supabase-js"));
  } catch {
    throw new Error(
      "Supabase sync needs the @supabase/supabase-js package. Install it:\n" +
      "  npm install @supabase/supabase-js\n" +
      "(or unset TIMECARDS_SUPABASE_URL/_KEY to use the local SQLite store)",
    );
  }
  const client = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  return new SupabaseStore(client);
}
