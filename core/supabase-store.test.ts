// Self-check for SupabaseStore: `node core/supabase-store.test.ts`.
// Uses a FAKE supabase client that mimics the v2 { data, error } query-builder API
// over in-memory tables — so we verify the adapter calls the right methods and
// round-trips, without a real Supabase project. Then we run the full Device flow
// through it to prove it satisfies the Storage contract.

import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import type { Card, Timer, Session } from "./types.ts";
import { SupabaseStore } from "./supabase-store.ts";
import { Device } from "./device.ts";

// ── a tiny fake of supabase-js: from(table).select/insert/update/upsert/delete ──
// Supports .eq().gt().order().limit().maybeSingle() chaining and returns { data, error, count }.
// Like the real API, a select returns at most `maxRows` rows and says nothing about the rest.
let maxRows = 1000, counts = true;
let onPage: (page: number) => string | void = () => {};   // just before each page is read; a string is an error
let page = 0;
class FakeTable {
  rows: any[] = [];
  pk: string;
  constructor(pk = "id") { this.pk = pk; }
}
class Query {
  private filters: Array<[string, any]> = [];
  private orderBy: string[] = [];
  private after: Array<[string, any]> = [];
  private most = Infinity;
  private table: FakeTable;
  private op: string;
  private payload: any;
  constructor(table: FakeTable, op: string, payload?: any) { this.table = table; this.op = op; this.payload = payload; }
  eq(col: string, val: any) { this.filters.push([col, val]); return this; }
  order(col: string) { this.orderBy.push(col); return this; }
  gt(col: string, val: any) { this.after.push([col, val]); return this; }
  limit(n: number) { this.most = n; return this; }
  private match(r: any) { return this.filters.every(([c, v]) => (typeof v !== "object" && r[c] === v)
    || (typeof v === "string" && r[c] !== null && typeof r[c] === "object" && isDeepStrictEqual(r[c], JSON.parse(v))))    // a jsonb column, as Postgres should compare it: not tried on a real one
     && this.after.every(([c, v]) => r[c] > v); }

  private run() {
    const t = this.table;
    if (this.op === "insert") {
      const row = this.payload;
      if (t.rows.some(r => r[t.pk] === row[t.pk])) return { data: null, error: { message: "duplicate key", code: "23505" } };
      t.rows.push({ ...row }); return { data: null, error: null };
    }
    if (this.op === "upsert") {
      const row = this.payload;
      const i = t.rows.findIndex(r => r[t.pk] === row[t.pk]);
      if (i >= 0) t.rows[i] = { ...row }; else t.rows.push({ ...row });
      return { data: null, error: null };
    }
    if (this.op === "update") {
      for (const r of t.rows) if (this.match(r)) Object.assign(r, this.payload);
      return { data: null, error: null };
    }
    if (this.op === "delete") {
      t.rows = t.rows.filter(r => !this.match(r));
      return { data: null, error: null };
    }
    // select
    const failed = this.payload?.count && onPage(++page);
    if (failed) return { data: null, error: { message: failed }, count: null };
    let rows = t.rows.filter(r => this.match(r));
    const by = this.orderBy;
    if (page % 2) rows.reverse();                        // rows that tie come back in any order
    rows = [...rows].sort((a, b) => { const k = by.find(c => a[c] !== b[c]); return !k ? 0 : a[k] > b[k] ? 1 : -1; });
    const count = this.payload?.count === "exact" && counts ? rows.length : null;
    return { data: rows.slice(0, Math.min(this.most, maxRows)).map(r => ({ ...r })), error: null, count };
  }
  // thenable so `await query` resolves like supabase-js
  then(resolve: any) { resolve(this.run()); }
  maybeSingle() {
    const { data, error } = this.run() as any;
    return Promise.resolve({ data: error ? null : (data[0] ?? null), error });
  }
}
class FakeClient {
  tables: Record<string, FakeTable> = {
    cards: new FakeTable("id"), timers: new FakeTable("id"),
    sessions: new FakeTable("id"), slot: new FakeTable("id"),
  };
  from(name: string) {
    const t = this.tables[name];
    return {
      select: (_c?: string, opts?: any) => new Query(t, "select", opts),
      insert: (row: any) => new Query(t, "insert", row),
      upsert: (row: any) => new Query(t, "upsert", row),
      update: (row: any) => new Query(t, "update", row),
      delete: () => new Query(t, "delete"),
    };
  }
}

let passed = 0;
async function test(name: string, fn: () => Promise<void>) { await fn(); passed++; console.log(`  ok  ${name}`); }

await test("SupabaseStore round-trips a card via the fake client", async () => {
  const store = new SupabaseStore(new FakeClient());
  const card: Card = { id: "x", name: "X", category: null, color: null, nfcUid: "04:AA",
    createdAt: 1, lastTimerId: null, deadline: null, deadlineKind: "until" };
  await store.createCard(card);
  assert.equal((await store.getCard("x"))?.name, "X");
  assert.equal((await store.getCardByNfc("04:AA"))?.id, "x");
  assert.equal(await store.getCard("nope"), null);          // maybeSingle -> null
  await store.updateCard({ ...card, name: "Renamed" });
  assert.equal((await store.getCard("x"))?.name, "Renamed");
});

await test("createCard surfaces a duplicate-key error (does not swallow)", async () => {
  const store = new SupabaseStore(new FakeClient());
  const card: Card = { id: "x", name: "X", category: null, color: null, nfcUid: null,
    createdAt: 1, lastTimerId: null, deadline: null, deadlineKind: "until" };
  await store.createCard(card);
  await assert.rejects(() => store.createCard(card), /supabase: duplicate key/);
});

await test("full Device flow works through SupabaseStore", async () => {
  const dev = new Device(new SupabaseStore(new FakeClient()),
    (() => { let t = 1000; return () => (t += 1000); })(),
    (() => { let n = 0; return () => `id${n++}`; })());
  const card = await dev.createCard("Hobby");
  const t2 = await dev.addTimer(card.id, { name: "Pomodoro", mode: "down", targetMs: 25 * 60000 });
  await dev.slot(card.id);
  await dev.press();                                  // start seeded stopwatch
  await dev.switchTimer(t2.id);                        // suspend it, activate pomo
  assert.equal((await dev.view()).timer?.name, "Pomodoro");
  await dev.switchTimer((await dev.listTimers(card.id))[0].id);
  assert.equal((await dev.view()).state, "paused");    // stopwatch suspended, not lost
  assert.equal((await dev.listTimers(card.id)).length, 2);
});

await test("a history longer than one response comes back whole", async () => {
  const session = (i: number): Session => ({ id: `s${(i * 4001) % 99_991}`, cardId: i % 2 ? "a" : "b", timerId: "t", mode: "up",
    targetMs: null, startedAt: Math.floor(i / 3), endedAt: Math.floor(i / 3) + 1, pausedMs: 0, pausedAt: null });   // three share each start
  for (const [cap, sizes] of [[1000, [0, 1, 999, 1000, 1001, 2000, 2001, 2501]], [400, [399, 400, 401, 1000, 1001]]] as const) {
    maxRows = cap;                                       // a project can set its own limit
    for (const size of sizes) {
      const client = new FakeClient(), store = new SupabaseStore(client);
      client.tables.sessions.rows = Array.from({ length: size }, (_, i) => (store as any).sessionRow(session((i * 7919) % size)));
      const all = await store.listSessions();
      assert.equal(all.length, size, `${size} saved, limit ${cap}`);
      assert.equal(new Set(all.map(s => s.id)).size, size, "none twice");
      assert.ok(all.every((s, i) => !i || all[i - 1].startedAt <= s.startedAt), "oldest first");
      assert.equal((await store.listSessions("a")).length, Math.floor(size / 2));
    }
  }
  maxRows = 1000;
  const client = new FakeClient(), store = new SupabaseStore(client);
  client.tables.sessions.rows = Array.from({ length: 2000 }, (_, i) => (store as any).sessionRow(session(i)));
  counts = false;
  for (maxRows of [1000, 400]) assert.equal((await store.listSessions()).length, 2000, `even if the total is missing, limit ${maxRows}`);
  maxRows = 1000;
  counts = true;
});

/** A store holding `size` sessions, five to each start time. */
function history(size: number) {
  const client = new FakeClient(), store = new SupabaseStore(client);
  client.tables.sessions.rows = Array.from({ length: size }, (_, i) => (store as any).sessionRow({ id: `s${(i * 4001) % 99_991}`, cardId: "a", timerId: "t",
    mode: "up", targetMs: null, startedAt: Math.floor(i / 5), endedAt: Math.floor(i / 5) + 1, pausedMs: 0, pausedAt: null }));
  page = 0;
  return { client, store, table: client.tables.sessions };
}

await test("a run is only replaced if it is still the one on its timer, and nothing else is written", async () => {
  const run = { id: "r", cardId: "c", timerId: "t", mode: "up" as const, targetMs: null, startedAt: 5, endedAt: null, pausedMs: 0, pausedAt: null };
  const timer = { id: "t", cardId: "c", name: "Stopwatch", mode: "up" as const, targetMs: null, alarmStyle: "chime" as const, liveSession: run, order: 0, createdAt: 1 };
  const next = { ...run, id: "next", startedAt: 9 };
  const client = new FakeClient(), s = new SupabaseStore(client);
  for (const [now, want] of [[run, next], [{ ...run, pausedAt: 7 }, { ...run, pausedAt: 7 }], [{ ...run, id: "new" }, { ...run, id: "new" }], [null, null]] as const) {
    await s.putTimer({ ...timer, name: "Renamed", liveSession: now });
    await s.replaceRun("t", run, next);
    assert.deepEqual(await s.getTimer("t"), { ...timer, name: "Renamed", liveSession: want });
  }
  await s.putTimer(timer); await s.replaceRun("t", run, null);
  assert.equal((await s.getTimer("t"))!.liveSession, null);
  await s.deleteTimer("t"); await s.replaceRun("t", run, next);
  assert.equal(await s.getTimer("t"), null, "a deleted timer stays deleted");
});

await test("sessions that started together keep one order, however they arrive", async () => {
  const { store, table } = history(2500), first = (await store.listSessions()).map(s => s.id);
  table.rows.reverse(); page = 1;
  assert.deepEqual((await store.listSessions()).map(s => s.id), first);
});

await test("a page that fails is an error, and no backup is made from the rest", async () => {
  for (const bad of [1, 2, 3]) {
    const { store } = history(2500);
    onPage = n => n === bad ? "offline" : undefined;
    await assert.rejects(() => store.listSessions(), /supabase: offline/, `page ${bad}`);
    page = 0;
    await assert.rejects(() => new Device(store).exportAll(), /supabase: offline/, `backup, page ${bad}`);
  }
  onPage = () => {};
});

await test("a restore that can't read the whole history changes nothing", async () => {
  for (const bad of [1, 2, 3]) {
    const { client, store } = history(2500), dev = new Device(store);
    const gone = await dev.createCard("Gone");
    await dev.tap(gone.id);
    const backup = JSON.parse(JSON.stringify(await dev.exportAll()));
    await dev.deleteCard(gone.id);
    const all = () => JSON.stringify(Object.values(client.tables).map(t => t.rows)), before = all();
    page = 0; onPage = n => n === bad ? "offline" : undefined;
    await assert.rejects(() => dev.restore(backup), /supabase: offline/, `page ${bad}`);
    assert.equal(all() === before, true, `page ${bad} left something behind`);
    onPage = () => {};
    await dev.restore(backup);
    assert.equal((await dev.view()).state, "paused", "and it works the next time");
  }
});

await test("another device changing the history between pages can't hide or repeat a session", async () => {
  const { store, table } = history(2500), byStart = [...table.rows].sort((a, b) => a.started_at - b.started_at);
  const gone = new Set(byStart.slice(0, 10).map(r => r.id)), late = { ...byStart[0], id: "s00000", started_at: -1 };
  onPage = n => { if (n === 2) table.rows = [...table.rows.filter(r => !gone.has(r.id)), late]; };
  const all = await store.listSessions(), ids = new Set(all.map(s => s.id));
  onPage = () => {};
  assert.equal(ids.size, all.length, "none twice");
  assert.deepEqual(table.rows.filter(r => r !== late && !ids.has(r.id)), [], "none missing");
});

console.log(`\n${passed} supabase-store checks passed.`);
