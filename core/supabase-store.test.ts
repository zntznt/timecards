// Self-check for SupabaseStore: `node core/supabase-store.test.ts`.
// Uses a FAKE supabase client that mimics the v2 { data, error } query-builder API
// over in-memory tables — so we verify the adapter calls the right methods and
// round-trips, without a real Supabase project. Then we run the full Device flow
// through it to prove it satisfies the Storage contract.

import assert from "node:assert/strict";
import type { Card, Timer, Session } from "./types.ts";
import { SupabaseStore } from "./supabase-store.ts";
import { Device } from "./device.ts";

// ── a tiny fake of supabase-js: from(table).select/insert/update/upsert/delete ──
// Supports .eq().order().range().maybeSingle() chaining and returns { data, error, count }.
// Like the real API, a select returns at most `maxRows` rows and says nothing about the rest.
let maxRows = 1000, counts = true;
class FakeTable {
  rows: any[] = [];
  pk: string;
  constructor(pk = "id") { this.pk = pk; }
}
class Query {
  private filters: Array<[string, any]> = [];
  private orderBy: string[] = [];
  private from = 0;
  private to = Infinity;
  private table: FakeTable;
  private op: string;
  private payload: any;
  constructor(table: FakeTable, op: string, payload?: any) { this.table = table; this.op = op; this.payload = payload; }
  eq(col: string, val: any) { this.filters.push([col, val]); return this; }
  order(col: string) { this.orderBy.push(col); return this; }
  range(from: number, to: number) { this.from = from; this.to = to; return this; }
  private match(r: any) { return this.filters.every(([c, v]) => r[c] === v); }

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
    let rows = t.rows.filter(r => this.match(r));
    const by = this.orderBy;
    if (this.from > 0) rows.reverse();                   // rows that tie come back in any order
    rows = [...rows].sort((a, b) => { const k = by.find(c => a[c] !== b[c]); return !k ? 0 : a[k] > b[k] ? 1 : -1; });
    const count = this.payload?.count === "exact" && counts ? rows.length : null;
    // asking past the end is an error once the total is known
    if (count !== null && this.from > 0 && this.from >= count) return { data: null, error: { message: "Requested range not satisfiable", code: "PGRST103" }, count };
    return { data: rows.slice(this.from, Math.min(this.to + 1, this.from + maxRows)).map(r => ({ ...r })), error: null, count };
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
  for (const [cap, sizes] of [[1000, [0, 1, 999, 1000, 1001, 2000, 2501]], [400, [399, 400, 401, 1000, 1001]]] as const) {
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
  assert.equal((await store.listSessions()).length, 2000, "even if the total is missing");
  counts = true;
});

await test("a history that fails to load is an error, not an empty one", async () => {
  const down: any = { select: () => down, order: () => down, range: async () => ({ data: null, error: { message: "down" }, count: null }) };
  await assert.rejects(() => new SupabaseStore({ from: () => down }).listSessions(), /supabase: down/);
});

console.log(`\n${passed} supabase-store checks passed.`);
