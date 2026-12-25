// Self-check for the write queue: `node web/turn.test.ts`.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { Device } from "../core/device.ts";
import { SqliteStore } from "../core/sqlite-store.ts";
import { inTurn, onLate, pressInTurn } from "./turn.ts";

let passed = 0;
async function test(name: string, fn: () => Promise<void>) { await fn(); passed++; console.log(`  ok  ${name}`); }

/** A device mid-run with a backup made four minutes in, whose storage can be held at one call. */
async function running() {
  let t = 1_000_000, n = 0, calls = 0, holdAt = 0, release = () => {}, reached = () => {};
  const store = new SqliteStore(":memory:");
  const held = new Proxy(store, { get: (s: any, k) => typeof s[k] !== "function" ? s[k] : async (...a: unknown[]) => {
    if (++calls === holdAt) { reached(); await new Promise<void>(r => { release = r; }); }
    return s[k](...a);
  } });
  const dev = new Device(held, () => t, () => `id${n++}`);
  const card = await dev.createCard("Writing");
  await dev.tap(card.id); t += 4 * 60_000;
  const backup = JSON.parse(JSON.stringify(await dev.exportAll()));
  t += 2 * 60_000;
  return {
    dev, card, backup, close: () => store.close(),
    /** Run `first`, held at its storage call number k, with `second` asked for meanwhile. */
    async during(k: number, first: () => Promise<unknown>, second: () => Promise<unknown>) {
      calls = 0; holdAt = k;
      const at = new Promise<boolean>(r => { reached = () => r(true); });
      const a = first();
      const hit = await Promise.race([at, a.then(() => false)]);
      const b = second();
      await new Promise(r => setTimeout(r, 1));            // unqueued, it would get in here
      holdAt = 0; release();
      await Promise.all([a, b]);
      return hit;
    },
  };
}

await test("an edit or a Save asked for at any moment of a restore is neither lost nor doubled", async () => {
  let steps = 0;
  for (let k = 1; ; k++, steps++) {
    const a = await running();
    const hit = await a.during(k, () => inTurn(() => a.dev.restore(a.backup)), () => inTurn(() => a.dev.renameCard(a.card.id, "Novel")));
    assert.equal((await a.dev.getCard(a.card.id))?.name, "Novel", `rename lost at step ${k}`);
    a.close();
    const b = await running();
    await b.during(k, () => inTurn(() => b.dev.restore(b.backup)), () => inTurn(() => b.dev.finish()));
    assert.equal((await b.dev.view()).state, "ready", `still live at step ${k}`);
    assert.equal(await b.dev.totalMs(b.card.id), 6 * 60_000);
    b.close();
    if (!hit) break;
  }
  assert.ok(steps > 10, `the restore really was held, ${steps} times`);
});

await test("a change that fails doesn't stop the ones behind it", async () => {
  const bad = inTurn(async () => { throw new Error("no"); });
  const next = inTurn(async () => "ran");
  await assert.rejects(bad, /no/);
  assert.equal(await next, "ran");
});

await test("a press is for the timer it was pressed on, or for nothing", async () => {
  for (const act of ["finish", "press", "eject", "lock"] as const) {
    const { dev, card, close } = await running();
    const other = await dev.createCard("Other");
    const before = await dev.view(), press = () => pressInTurn(before.timer!.id, () => dev.view(), () => dev[act]());
    const tap = inTurn(() => dev.tap(other.id)), pressed = press();
    await tap;
    assert.equal((await pressed).card?.id, other.id, "it answers with what is in now");
    const v = await dev.view();
    assert.deepEqual([v.card?.id, v.state, v.locked], [other.id, "running", false], `${act} left the new one alone`);
    assert.equal((await dev.listSessions()).length, 0);
    await dev.slot(card.id);
    const same = inTurn(() => dev.renameCard(card.id, "Novel")), again = press();
    await same;
    await again;
    const now = await dev.view();
    assert.ok(act === "finish" ? now.state === "ready" : act === "press" ? now.state === "running" : act === "eject" ? !now.card : now.locked, `${act} works after a wait that changed nothing in the machine`);
    close();
  }
});

await test("every write in the web app waits its turn", async () => {
  const reads = new Set(["listCards", "getCard", "listTimers", "listSessions", "view", "statsData", "totalMs", "timerTotalMs"]);
  const dir = new URL(".", import.meta.url), loose: string[] = [];
  for (const f of readdirSync(dir).filter(f => f.endsWith(".ts") && !f.endsWith(".test.ts"))) {
    const src = readFileSync(new URL(f, dir), "utf8").replace(/^\s*(\/\/|\/?\*).*$/gm, "");
    const turns = [...src.matchAll(/\b(?:inTurn|onScreen)\(/g)].map(m => {
      let end = m.index! + m[0].length;
      for (let depth = 1; depth && end < src.length; end++) depth += src[end] === "(" ? 1 : src[end] === ")" ? -1 : 0;
      return [m.index!, end];
    });
    for (const [a, b] of turns) if (turns.some(([c, d]) => a < c && c < b)) loose.push(`${f}: a turn inside a turn never ends`);
    for (const m of src.matchAll(/\bdev\.(\w+)\(/g))
      if (!reads.has(m[1]) && !turns.some(([a, b]) => a < m.index! && m.index! < b)) loose.push(`${f}: ${m[1]}`);
  }
  assert.deepEqual(loose, ["undo.ts: importAll"], "putBack() only runs inside offerUndo's turn");
  assert.match(readFileSync(new URL("undo.ts", dir), "utf8"), /await inTurn\(restore\)/, "and that is a turn");
});

await test("two tabs take turns too: a Save in one never lands inside a restore in the other", async () => {
  const other: typeof import("./turn.ts") = await import(`./turn.ts${"?tab=2"}`);      // a module of its own, as another tab has
  let last: Promise<unknown> = Promise.resolve();
  const was = Object.getOwnPropertyDescriptor(navigator, "locks");
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    request: (name: string, fn: () => Promise<unknown>) => { assert.equal(name, "timecards"); const r = last.then(fn); last = r.catch(() => {}); return r; } } });
  try {
    for (let k = 1; ; k++) {
      const { dev, card, backup, close, during } = await running();
      const hit = await during(k, () => inTurn(() => dev.restore(backup)), () => other.inTurn(() => dev.finish()));
      const history = await dev.listSessions(card.id), timer = (await dev.listTimers(card.id))[0];
      close();
      if (!hit) { assert.ok(k > 10); break; }
      assert.equal(history.length, 1);
      assert.equal(history[0].endedAt! - history[0].startedAt - history[0].pausedMs, 6 * 60_000, `held at call ${k}`);
      assert.equal(timer.liveSession, null, `held at call ${k}: saved, so not on its timer as well`);
    }
    await assert.rejects(inTurn(async () => { throw new Error("no"); }), /no/);
    assert.equal(await other.inTurn(async () => 7), 7, "a change that fails doesn't keep the others out");
  } finally { if (was) Object.defineProperty(navigator, "locks", was); else delete (navigator as any).locks; }
});

await test("while it waits for another tab it asks again and gives up, and stops once it has its turn", async () => {
  const was = Object.getOwnPropertyDescriptor(navigator, "locks"), tick = globalThis.setInterval, untick = globalThis.clearInterval;
  let again = () => {}, stopped = 0, grant = () => {};
  const asked: Array<AbortSignal | undefined> = [];
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request: (_: string, a: any, b?: any) => {
    if (!b) return new Promise((yes, no) => { grant = () => { a().then(yes, no); }; });        // the change itself
    asked.push(a.signal);
    return new Promise((_yes, no) => a.signal?.addEventListener("abort", () => no(a.signal.reason)));
  } } });
  globalThis.setInterval = ((fn: () => void) => { again = fn; return 7; }) as any;
  globalThis.clearInterval = ((id: unknown) => { if (id === 7) stopped++; }) as any;
  try {
    const done = inTurn(async () => { assert.equal(stopped, 1, "no more asking once it is our turn"); return "done"; });
    await Promise.resolve(); await Promise.resolve();
    again(); again();
    assert.equal(asked.length, 2);
    for (let i = 0; i < 100 && !asked.every(s => s?.aborted); i++) await new Promise(r => setTimeout(r, 20));
    assert.ok(asked.every(s => s?.aborted), "given up by itself");
    grant();
    assert.equal(await done, "done");
  } finally {
    globalThis.setInterval = tick; globalThis.clearInterval = untick;
    if (was) Object.defineProperty(navigator, "locks", was); else delete (navigator as any).locks;
  }
});

await test("a change that waits longer than a second is said to be waiting, once, and still happens", async () => {
  const said: boolean[] = [], order: string[] = [];
  onLate(w => { said.push(w); });
  let open = () => {};
  const long = inTurn(() => new Promise<void>(r => { open = r; })), a = inTurn(async () => { order.push("a"); }), b = inTurn(async () => { order.push("b"); });
  const until = async (n: number) => { for (let i = 0; i < 250 && said.length < n; i++) await new Promise(r => setTimeout(r, 20)); };
  await until(1);
  assert.deepEqual([said, order], [[true], []]);
  open();
  await Promise.all([long, a, b]);
  assert.deepEqual([said, order], [[true, false], ["a", "b"]]);
  await inTurn(async () => {});
  assert.equal(said.length, 2, "a quick one says nothing");
  // long, but not waiting; and waiting, but nobody asked for it
  const slow = inTurn(() => new Promise<void>(r => setTimeout(r, 1200))), quiet = inTurn(async () => {}, true);
  await Promise.all([slow, quiet]);
  assert.equal(said.length, 2);
  // one that waited and then fails takes its word back too
  const hold = inTurn(() => new Promise<void>(r => { open = r; })), fails = inTurn(async () => { throw new Error("no"); });
  await until(3);
  open();
  await hold; await assert.rejects(fails, /no/);
  assert.deepEqual(said.slice(2), [true, false]);
  // and one that never gets to start, as the browser refuses it the lock
  const was = Object.getOwnPropertyDescriptor(navigator, "locks");
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request: async (_: string, a: unknown, b?: unknown) => { if (b) return; await until(5); throw new Error("no lock"); } } });
  try { await assert.rejects(inTurn(async () => {}), /no lock/); }
  finally { if (was) Object.defineProperty(navigator, "locks", was); else delete (navigator as any).locks; }
  assert.deepEqual(said.slice(4), [true, false]);
  onLate(() => {});
});

console.log(`\n${passed} turn checks passed.`);
