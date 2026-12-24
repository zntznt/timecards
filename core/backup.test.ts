// Self-check for reading a backup file: `node core/backup.test.ts`.

import assert from "node:assert/strict";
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

await test("a file that isn't a backup is refused", async () => {
  for (const text of ["", "hello", "null", "42", "[]", "[1,2]", "{}", '{"cards":[]}', '{"name":"x","items":[1,2]}', '{"version":1,"cards":{"a":1}}',
    '{"version":1,"cards":[{"suit":"hearts","rank":7}]}', '{"sessions":[{"id":"a","user":"bob"}]}', '{"version":"2.1","cards":[],"timers":[],"sessions":[]}'])
    assert.throws(() => readBackup(text), /isn't a timecards backup/, text);
  const { file } = await used();
  assert.throws(() => readBackup(JSON.stringify(file).slice(0, 400)), /isn't a timecards backup, or it was cut short/);
  assert.throws(() => readBackup(but(file, f => { f.version = 2; })), /newer version/);
});

await test("a backup with one damaged record is refused, and says which", async () => {
  const { file } = await used();
  const run = file.timers.findIndex((t: any) => t.liveSession);
  const bad: Array<[RegExp, (f: any) => void]> = [
    [/card 2 of 2 is damaged \(id\)/, f => { delete f.cards[1].id; }],
    [/card 1 of 2 is damaged \(name\)/, f => { delete f.cards[0].name; }],
    [/card 1 of 2 is damaged/, f => { f.cards[0] = null; }],
    [/timer 1 of 2 is damaged \(cardId\)/, f => { delete f.timers[0].cardId; }],
    [/timer 2 of 2 is damaged \(mode\)/, f => { f.timers[1].mode = "sideways"; }],
    [new RegExp(`timer ${run + 1} of 2 is damaged \\(liveSession\\)`), f => { delete f.timers[run].liveSession.startedAt; }],
    [/session 2 of 2 is damaged \(startedAt\)/, f => { f.sessions.push({ ...f.sessions[0], id: "x", startedAt: null }); }],
    [/session 2 of 2 is damaged \(endedAt\)/, f => { f.sessions.push({ ...f.sessions[0], id: "x", endedAt: "later" }); }],
    [/session 2 of 2 is damaged \(pausedMs\)/, f => { const { pausedMs, ...s } = f.sessions[0]; f.sessions.push({ ...s, id: "x" }); }],
    [/session 1 of 1 is damaged/, f => { f.cards = []; f.timers = []; delete f.sessions[0].startedAt; }],
    [/date/, f => { f.exportedAt = "yesterday"; }],
    [/machine/, f => { f.slot = { cardId: 5 }; }],
  ];
  for (const [says, change] of bad) assert.throws(() => readBackup(but(file, change)), says);
});

console.log(`\n${passed} backup checks passed.`);
