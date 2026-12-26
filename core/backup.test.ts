// Self-check for reading a backup file: `node core/backup.test.ts`.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBackup } from "./backup.ts";
import { Device } from "./device.ts";
import { SqliteStore } from "./sqlite-store.ts";

let passed = 0;
async function test(name: string, fn: () => unknown) { await fn(); passed++; console.log(`  ok  ${name}`); }

/** A device that has been used a little, and the file it exports. */
async function used() {
  let t = 1_000_000, n = 0;
  const store = new SqliteStore(":memory:"), dev = new Device(store, () => t, () => `id${n++}`);
  await dev.createCard("Writing");
  await dev.createCard("Tea", { defaultMode: "down", defaultTargetMs: 300_000 });
  await dev.tap("writing"); t += 60_000; await dev.finish();
  await dev.tap("writing"); t += 5_000;
  return { dev, file: JSON.parse(JSON.stringify(await dev.exportAll())) };
}
/** The file with something done to it, as text. */
const but = (file: any, change: (f: any) => void) => { const f = structuredClone(file); change(f); return JSON.stringify(f); };

await test("a real export is read back exactly, and so is an empty one", async () => {
  const { file } = await used();
  assert.deepEqual(readBackup(JSON.stringify(file)), file);
  const empty = await new Device(new SqliteStore(":memory:")).exportAll();
  assert.deepEqual(readBackup(JSON.stringify(empty)), empty);
});

await test("a backup made after a Save was cut off half-way brings back every minute, once", async () => {
  const min = 60_000;
  let t = 1_000_000, n = 0, broken = true;
  const app = () => { const store = new SqliteStore(":memory:"); return { store, dev: new Device(store, () => t, () => `id${n++}`) }; };
  const { store, dev } = app(), putTimer = store.putTimer.bind(store);
  const card = await dev.createCard("Writing");
  await dev.tap(card.id); t += 4 * min;
  store.putTimer = async (timer) => { if (broken) throw new Error("cut off"); return putTimer(timer); };
  await assert.rejects(dev.finish(), /cut off/);      // it is in the history, and still on its timer
  t += 2 * min;
  const has = async (d: Device) => [await d.totalMs(card.id) / min, (await d.view()).elapsedMs / min];

  const file = readBackup(JSON.stringify(await dev.exportAll())), other = app().dev;   // storage still broken
  broken = false;
  assert.equal((await other.restore(file)).runsLeftOut, 0, "nothing is only in the file");
  assert.deepEqual(await has(other), [4, 2], "in an empty app");
  assert.equal((await dev.restore(file)).runsLeftOut, 0);
  assert.deepEqual(await has(dev), [4, 2], "in the app it came from");
  await dev.finish(); await dev.restore(file);
  assert.deepEqual(await has(dev), [6, 0], "and once the rest is saved too, it isn't counted again");
});

await test("a backup writes nothing, so it can't disturb a Save going on in another device", async () => {
  let t = 1_000_000, n = 0, half = () => {}, go = () => {};
  const store = new SqliteStore(":memory:"), device = (over: object) => new Device(new Proxy(store, { get: (s: any, k) =>
    (over as any)[k] ?? (typeof s[k] === "function" ? s[k].bind(s) : s[k]) }), () => t, () => `id${n++}`);
  const card = await device({}).createCard("Writing");
  await device({}).tap(card.id); t += 60_000;
  const saved = new Promise<void>(r => { half = r; }), rest = new Promise<void>(r => { go = r; });
  const save = device({ putTimer: async (timer: any) => { half(); await rest; return store.putTimer(timer); } }).finish();
  await saved; t += 80;                               // in the history, and not yet off its timer
  const wrote: string[] = [], writes = ["createCard", "updateCard", "deleteCard", "putTimer", "deleteTimer", "putSession", "setSlot"];
  await device(Object.fromEntries(writes.map(k => [k, async (...a: unknown[]) => {
    wrote.push(k); go(); await save;                  // the worst moment: the Save ends just before this write
    return (store as any)[k](...a);
  }]))).exportAll();
  go(); await save; t += 60_000;
  assert.deepEqual(wrote, []);
  const v = await device({}).view();
  assert.deepEqual([v.state, v.elapsedMs, await device({}).totalMs(card.id)], ["ready", 0, 60_000]);
});

await test("what older versions wrote, and what a hand has trimmed, still reads", async () => {
  const { file } = await used();
  const fine: Array<[string, (f: any) => void]> = [
    ["history from before timers", f => { f.sessions[0].timerId = null; }],
    ["cards from before emblems", f => { for (const c of f.cards) for (const k of ["emblem", "foil", "texture"]) delete c[k]; }],
    ["history whose card is gone", f => { f.cards = []; f.timers = []; }],
    ["only history", f => { for (const k of ["cards", "timers", "slot"]) delete f[k]; }],
    ["no version, date or slot", f => { for (const k of ["version", "exportedAt", "slot"]) delete f[k]; }],
    ["saved again by an editor", () => {}],
    ["something extra", f => { f.note = "mine"; f.cards[0].stars = 3; }],
  ];
  for (const [what, change] of fine) assert.doesNotThrow(() => readBackup((what.includes("editor") ? "\uFEFF" : "") + but(file, change)), what);
});

await test("fields a file leaves out are filled in, so no total can become NaN", async () => {
  const { file } = await used();
  const text = but(file, f => {
    for (const s of [...f.sessions, ...f.timers.map((t: any) => t.liveSession).filter(Boolean)]) for (const k of ["pausedAt", "targetMs", "timerId", "mode"]) delete s[k];
    for (const c of f.cards) for (const k of ["category", "color", "nfcUid"]) delete c[k];
    f.version = null;
    delete f.slot.activeTimerId;                           // the first browser version had none
  });
  const dev = new Device(new SqliteStore(":memory:"), () => 5_000_000);
  await dev.restore(readBackup(text));
  assert.equal(await dev.totalMs("writing"), 60_000);
  await dev.slot("tea"); await dev.slot("writing");
  assert.equal((await dev.view()).elapsedMs, 5_000);
});

await test("the command line checks the file too, and leaves everything as it was", async () => {
  const home = mkdtempSync(join(tmpdir(), "timecards-backup-")), cli = new URL("../cli/timecards.ts", import.meta.url).pathname;
  // only a throwaway HOME: with someone's sync settings passed on, this would write to their project
  const env = { PATH: process.env.PATH, HOME: home, NODE_OPTIONS: process.env.NODE_OPTIONS };
  const run = (...args: string[]) => spawnSync(process.execPath, [...process.execArgv, cli, ...args], { env, encoding: "utf8" });
  try {
    run("new", "Mine");
    const before = run("cards", "--json").stdout, { file } = await used(), path = join(home, "f.json");
    for (const text of ['{"sessions":[{"id":"a","user":"bob"}]}', but(file, f => { delete f.sessions[0].startedAt; })]) {
      writeFileSync(path, text);
      const r = run("import", path, "--json");
      assert.equal(r.status, 1);
      assert.match(JSON.parse(r.stdout).error, /isn't a timecards backup|damaged/);
      assert.equal(run("cards", "--json").stdout, before);
    }
    writeFileSync(path, JSON.stringify(file));
    assert.deepEqual(JSON.parse(run("import", path, "--json").stdout), { cards: 2, timers: 2, sessions: 1, running: "none", runsLeftOut: 0 });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

await test("a file that isn't a backup is refused", async () => {
  for (const text of ["", "hello", "null", "42", "[]", "[1,2]", "{}", '{"cards":[]}', '{"name":"x","items":[1,2]}', '{"version":1,"cards":{"a":1}}',
    '{"version":1,"cards":[{"suit":"hearts","rank":7}]}', '{"sessions":[{"id":"a","user":"bob"}]}', '{"version":"2.1","cards":[],"timers":[],"sessions":[]}'])
    assert.throws(() => readBackup(text), /isn't a timecards backup/, text);
  const { file } = await used();
  assert.throws(() => readBackup(JSON.stringify(file).slice(0, 400)), /isn't a timecards backup, or it was cut short/);
  assert.throws(() => readBackup(but(file, f => { f.version = 2; })), /newer version/);
  assert.throws(() => readBackup(JSON.stringify(file).replace(/"startedAt":\d+/, '"startedAt":1e999')), /damaged/, "too big to be a number");
});

await test("a backup with one damaged record is refused, and says which", async () => {
  const { file } = await used();
  const run = file.timers.findIndex((t: any) => t.liveSession);
  const bad: Array<[RegExp, (f: any) => void]> = [
    [/card 2 of 2 is damaged \(id\)/, f => { delete f.cards[1].id; }],
    [/card 1 of 2 is damaged \(name\)/, f => { delete f.cards[0].name; }],
    [/card 1 of 2 is damaged/, f => { f.cards[0] = null; }],
    [/card 1 of 2 is damaged \(emblem\)/, f => { f.cards[0].emblem = 5; }],
    [/card 1 of 2 is damaged \(id\)/, f => { f.cards[0].id = ""; }],
    [/timer 1 of 2 is damaged \(targetMs\)/, f => { f.timers[0].targetMs = "5"; }],
    [/2 of 5 records are damaged; the first is card 2 of 2 \(name\)/, f => { f.cards[1].name = 7; f.sessions[0].startedAt = null; }],
    [/timer 1 of 2 is damaged \(cardId\)/, f => { delete f.timers[0].cardId; }],
    [/timer 2 of 2 is damaged \(mode\)/, f => { f.timers[1].mode = "sideways"; }],
    [new RegExp(`timer ${run + 1} of 2 is damaged \\(liveSession\\)`), f => { delete f.timers[run].liveSession.startedAt; }],
    [/session 2 of 2 is damaged \(startedAt\)/, f => { f.sessions.push({ ...f.sessions[0], id: "x", startedAt: null }); }],
    [/session 2 of 2 is damaged \(endedAt\)/, f => { f.sessions.push({ ...f.sessions[0], id: "x", endedAt: "later" }); }],
    [/session 1 of 1 is damaged \(endedAt\)/, f => { delete f.sessions[0].endedAt; }],
    [/session 1 of 1 is damaged \(endedAt\)/, f => { f.sessions[0].endedAt = null; }],
    [/session 2 of 2 is damaged \(pausedMs\)/, f => { const { pausedMs, ...s } = f.sessions[0]; f.sessions.push({ ...s, id: "x" }); }],
    [/session 1 of 1 is damaged/, f => { f.cards = []; f.timers = []; delete f.sessions[0].startedAt; }],
    [/date/, f => { f.exportedAt = "yesterday"; }],
    [/machine/, f => { f.slot = { cardId: 5 }; }],
  ];
  for (const [says, change] of bad) assert.throws(() => readBackup(but(file, change)), says);
});

await test("a number storage couldn't read back is refused; the biggest it can read is not", async () => {
  const { file } = await used(), big = Number.MAX_SAFE_INTEGER, nanoseconds = 1782291900000 * 1e6;
  const put: Array<[string, (f: any, n: number) => void]> = [["startedAt", (f, n) => { f.sessions[0].startedAt = n; }], ["endedAt", (f, n) => { f.sessions[0].endedAt = n; }],
    ["pausedMs", (f, n) => { f.sessions[0].pausedMs = n; }], ["createdAt", (f, n) => { f.cards[0].createdAt = n; }], ["deadline", (f, n) => { f.cards[0].deadline = n; }],
    ["targetMs", (f, n) => { f.timers[0].targetMs = n; }], ["order", (f, n) => { f.timers[0].order = n; }]];
  for (const [field, set] of put) {
    for (const n of [big + 1, -big - 1, nanoseconds]) assert.throws(() => readBackup(but(file, f => set(f, n))), new RegExp(`damaged \\(${field}\\)`));
    const dev = new Device(new SqliteStore(":memory:"));
    await dev.restore(readBackup(but(file, f => set(f, big))));
    await dev.exportAll();                                  // throws if anything stored can't be read
  }
});

console.log(`\n${passed} backup checks passed.`);
