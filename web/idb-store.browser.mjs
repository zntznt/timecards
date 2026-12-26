// The browser's own storage, in real engines: `node web/idb-store.browser.mjs chrome`, or
// firefox, or webkit (Safari's engine). CI runs it (.github/workflows/storage.yml); it is not
// part of `npm test`, which needs no install. Made-up rows in a new profile each time, and
// requests to any other machine are refused. Desktop engines, not a phone, and no sync: the
// Supabase side of replaceRun() is not tried here.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname } from "node:path";

const engine = process.argv[2] ?? "chrome", chrome = engine === "chrome";
const playwright = createRequire(`${process.env.PLAYWRIGHT_DIR}/`)("playwright-core");
const root = process.env.APP_ROOT ? new URL(`file://${process.env.APP_ROOT}/`) : new URL("..", import.meta.url);

// under /docs/, as on Pages; /docs/empty is a page of the same site without the app
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  try {
    if (!pathname.startsWith("/docs/")) throw 0;
    const body = pathname === "/docs/empty" ? "<!doctype html><title>empty</title>" : await readFile(new URL(`.${pathname}`, root));
    res.writeHead(200, { "content-type": TYPES[extname(pathname)] ?? "text/html" }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = chrome ? await playwright.chromium.launch({ channel: "chrome" }) : await playwright[engine].launch();
console.log(`${engine} ${browser.version()}`);

const min = 60_000, start = Date.now() - 6 * min;
const run = { id: "made-up-run", cardId: "writing", timerId: "", mode: "up", targetMs: null, startedAt: start, endedAt: null, pausedMs: 0, pausedAt: null };
let failed = 0;

async function check(name, steps) {
  const context = await browser.newContext(), errors = [];
  try {
    await context.route(url => url.origin !== origin, route => route.abort());
    const open = async (path) => {
      const page = await context.newPage();
      page.setDefaultTimeout(chrome ? 5000 : 10000);
      page.on("pageerror", e => errors.push(e.message));
      await page.goto(`${origin}/docs/${path}`);
      return page;
    };
    const page = await open("empty");
    // one card with one timer, made by the app's own code on the app's own storage
    const timerId = await page.evaluate(async () => {
      const { IdbStore } = await import("./idb-store.js"), { Device } = await import("./core/device.js");
      window.store = new IdbStore();
      window.dev = new Device(store);
      await dev.createCard("Writing");
      return (await dev.listTimers("writing"))[0].id;
    });
    await steps({ page, open, timerId, run: { ...run, timerId } });
    assert.deepEqual(errors, [], "no errors in the page");
    console.log(`  ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL  ${name}\n${e.message}\n`);
  } finally { await context.close(); }
}
/** Put `now` on the timer, ask for `was` to be replaced by `next`, and read back what is there. */
const replace = (page, timerId, now, was, next) => page.evaluate(async ([id, now, was, next]) => {
  await store.putTimer({ ...await store.getTimer(id), name: "Renamed", liveSession: now });
  await store.replaceRun(id, was, next);
  const t = await store.getTimer(id);
  return [t.name, t.liveSession];
}, [timerId, now, was, next]);

await check("a run is only replaced if the whole of it is still on its timer", async ({ page, timerId, run }) => {
  const next = { ...run, id: "next" }, paused = { ...run, pausedAt: start + min }, other = { ...run, id: "other" };
  for (const [now, to, want] of [[run, next, next], [run, null, null], [paused, next, paused], [other, next, other], [null, next, null]])
    assert.deepEqual(await replace(page, timerId, now, run, to), ["Renamed", want]);
});
await check("a deleted timer stays deleted", async ({ page, timerId, run }) => {
  assert.equal(await page.evaluate(async ([id, run]) => {
    await store.deleteTimer(id); await store.replaceRun(id, run, { ...run, id: "next" });
    return store.getTimer(id);
  }, [timerId, run]), null);
});
await check("nothing gets in between looking and writing", async ({ page, timerId, run }) => {
  // asked for right behind it, on the same connection: it must land after the whole of replaceRun()
  const id = await page.evaluate(async ([id, run]) => {
    const timer = await store.getTimer(id);
    await store.putTimer({ ...timer, liveSession: run });
    await Promise.all([store.replaceRun(id, run, { ...run, id: "next" }), store.putTimer({ ...timer, liveSession: { ...run, id: "newest" } })]);
    return (await store.getTimer(id)).liveSession.id;
  }, [timerId, run]);
  assert.equal(id, "newest");
});
/** Open the app itself on what is stored. Its main script is only done loading once it has looked for
 *  a cut-off Save, so wait for that, not for a time. */
async function appOpens(open, page, timerId) {
  const app = await open("index.html");
  await app.evaluate(() => import("./app.js"));
  const found = await page.evaluate(async (id) => {
    const run = (await store.getTimer(id)).liveSession;
    return { saved: (await store.listSessions()).map(s => [s.id, s.endedAt - s.startedAt]), run };
  }, timerId);
  await app.close();
  return found;
}
await check("opening the app puts a cut-off Save right, once", async ({ page, open, timerId, run }) => {
  await page.evaluate(async ([id, run, min]) => {
    await store.putTimer({ ...await store.getTimer(id), liveSession: run });
    await store.putSession({ ...run, endedAt: run.startedAt + 4 * min });
  }, [timerId, run, min]);
  const first = await appOpens(open, page, timerId);
  assert.deepEqual(first.saved, [[run.id, 4 * min]]);
  assert.notEqual(first.run.id, run.id);
  assert.deepEqual({ ...first.run, id: "" }, { ...run, id: "", startedAt: start + 4 * min }, "what ran on is a run of its own");
  assert.deepEqual(await appOpens(open, page, timerId), first, "and the next time there is nothing to do");
});
await check("opening the app leaves a healthy run alone, going or paused", async ({ page, open, timerId, run }) => {
  for (const now of [run, { ...run, pausedAt: start + min }]) {
    await page.evaluate(async ([id, run]) => store.putTimer({ ...await store.getTimer(id), liveSession: run }), [timerId, now]);
    assert.deepEqual(await appOpens(open, page, timerId), { saved: [], run: now });
  }
});

await browser.close();
server.close();
console.log(failed ? `\n${failed} failed.` : "\nall storage checks passed.");
process.exitCode = failed ? 1 : 0;
