// The receipt's scissors in desktop browser engines: `node web/tear.browser.mjs chrome`, or
// firefox, or webkit (Safari's engine). CI runs it (.github/workflows/browser.yml); it is not
// part of `npm test`, which needs no install. Every check opens the built app empty, in a new
// profile, and its requests to any other machine are refused. No phone and no screen reader is involved: the finger
// is Chrome's own touch input on a phone-sized page, and the other two engines can only be
// tapped, so there the mouse does the pulling.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname } from "node:path";

const engine = process.argv[2] ?? "chrome", chrome = engine === "chrome";
const playwright = createRequire(`${process.env.PLAYWRIGHT_DIR}/`)("playwright-core");

// under /docs/, as on Pages: the app must also work from a subpath
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };
const root = process.env.APP_ROOT ? new URL(`file://${process.env.APP_ROOT}/`) : new URL("..", import.meta.url);
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://localhost");
  try {
    if (!pathname.startsWith("/docs/")) throw 0;
    const body = await readFile(new URL(`.${pathname}`, root));
    res.writeHead(200, { "content-type": TYPES[extname(pathname)] ?? "application/octet-stream" }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = chrome ? await playwright.chromium.launch({ channel: "chrome" }) : await playwright[engine].launch();
console.log(`${engine} ${browser.version()}`);

const DESK = { viewport: { width: 1280, height: 800 } };
const PHONE = { viewport: { width: 393, height: 659 }, hasTouch: true, ...(engine === "firefox" ? {} : { isMobile: true }) };
let failed = 0;

async function check(name, options, steps) {
  const context = await browser.newContext(options);
  const errors = [];
  try {
    await context.route(url => url.origin !== origin, route => route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(chrome ? 5000 : 10000);
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(`${origin}/docs/index.html`);
    // the printer tells screen readers of every print and every cut: count those
    await page.evaluate(() => {
      window.said = [];
      new MutationObserver(all => all.forEach(m => said.push(m.addedNodes[0]?.textContent.split(".")[0])))
        .observe(document.getElementById("print-say"), { childList: true });
    });
    await steps(tools(page), page, options.hasTouch && hand(page, chrome && await context.newCDPSession(page)));
    assert.deepEqual(errors, [], "no errors in the page");
    console.log(`  ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL  ${name}\n${e.message}\n`);
  } finally { await context.close(); }
}

function tools(page) {
  const quiet = () => page.waitForFunction(() =>
    !document.querySelector("#printer.printing, .pr-stub.feeding, .paper:is(.cut, .torn)")
    && !document.getElementById("paper-report").getAnimations().length);
  const t = {
    scissors: kind => page.locator(`#paper-${kind} .p-end`),
    /** Exactly this was printed or cut since the last look, and nothing more follows. */
    async heard(...want) {
      await page.waitForFunction(n => said.length >= n, want.length).catch(() => {});
      await quiet(); await page.waitForTimeout(300); await quiet();
      assert.deepEqual(await page.evaluate(() => said.splice(0)), want);
    },
    async print(kind, ...want) { await page.locator(`#print-${kind}`).click(); await t.heard(...want); },
    async middle(kind = "report") {
      const b = await t.scissors(kind).boundingBox();
      return [b.x + b.width / 2, b.y + b.height / 2];
    },
    bent: () => page.evaluate(() => document.getElementById("paper-report").style.transform !== ""),
    async mousePull(dy) {
      const [x, y] = await t.middle();
      await page.mouse.move(x, y); await page.mouse.down();
      await page.mouse.move(x, y + dy, { steps: 6 });
    },
  };
  return t;
}
const PRINTED = "Receipt printed", CUT = "Receipt put away";

/** Chrome gets a finger as if from the screen, so Chrome decides what scrolls. Elsewhere: the mouse. */
function hand(page, cdp) {
  const send = (type, ...at) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at });
  if (!cdp) return {
    async down(x, y, dy = 0) { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y + dy, { steps: 6 }); },
    up: () => page.mouse.up(),
    tap: (x, y) => page.touchscreen.tap(x, y),
  };
  return {
    async down(x, y, dy = 0) {
      await send("touchStart", { x, y });
      for (let i = 1; dy && i <= 6; i++) await send("touchMove", { x, y: y + dy * i / 6 });
    },
    up: () => send("touchEnd"),
    interrupt: () => send("touchCancel"),
    async tap(x, y) { await send("touchStart", { x, y }); await send("touchEnd"); },
  };
}

// ── mouse and keyboard ──
await check("a click cuts once", DESK, async (t) => {
  await t.print("report", PRINTED);
  await t.scissors("report").click();
  await t.heard(CUT);
});
await check("a full pull tears once", DESK, async (t, page) => {
  await t.print("report", PRINTED);
  await t.mousePull(130);
  assert.ok(await t.bent(), "it hangs from the hand");
  await page.mouse.up();
  await t.heard(CUT);
});
await check("after a pull let go early, the Setup and Statement scissors answer the first click", DESK, async (t, page) => {
  await t.print("report", PRINTED);
  await t.mousePull(50);
  assert.ok(await t.bent(), "it gives");
  await page.mouse.up();
  await t.heard();
  assert.ok(!await t.bent(), "it springs back");
  await t.print("settings", CUT, "Setup sheet printed");
  await t.scissors("settings").click();
  await t.heard("Setup sheet put away");
  await t.print("detailed", "Statement printed");
  await t.scissors("detailed").click();
  await t.heard("Statement put away");
});
await check("a hold ends when its receipt goes, and the next receipt pulls as usual", DESK, async (t, page) => {
  await t.print("report", PRINTED);
  const [x, y] = await t.middle();
  await t.mousePull(0);
  await page.focus("#print-report");
  await page.keyboard.press("Enter");
  await page.mouse.move(x + 30, y + 30);   // it is falling already
  assert.ok(!await t.bent(), "a falling receipt can't be pulled");
  await t.heard(CUT);
  await page.mouse.up();
  await t.print("report", PRINTED);
  await page.mouse.move(x, y); await page.mouse.move(x + 30, y);   // further than a press may slip
  assert.ok(!await t.bent(), "no button is down, so nothing is pulled");
  await t.mousePull(130);
  await page.mouse.up();
  await t.heard(CUT);
});
await check("Space works the big button after a mouse cut", DESK, async (t, page) => {
  // with no card in, the button is off and hears nothing: count the app's own press of it
  await page.evaluate(() => { window.big = 0; document.getElementById("big-button").click = () => { big++; }; });
  await t.print("report", PRINTED);
  await t.scissors("report").click();
  await t.heard(CUT);
  await page.keyboard.press("Space");
  await t.heard();
  assert.equal(await page.evaluate(() => big), 1);
});
await check("a keyboard cut leaves the focus on the key that prints another", DESK, async (t, page) => {
  await page.focus("#print-report");
  await page.keyboard.press("Enter");
  await t.heard(PRINTED);
  const onScissors = () => t.scissors("report").evaluate(e => e === document.activeElement);
  for (let i = 0; i < 30 && !await onScissors(); i++) await page.keyboard.press("Tab");
  assert.ok(await onScissors(), "Tab reaches the scissors");
  await page.keyboard.press("Enter");
  await t.heard(CUT);
  assert.equal(await page.evaluate(() => document.activeElement.id), "print-report");
});
await check("Enter held down on the scissors cuts once and prints nothing", DESK, async (t, page) => {
  await t.print("report", PRINTED);
  await page.keyboard.press("Tab");   // the keyboard is in use, so the focus is followed
  await t.scissors("report").focus();
  for (let i = 0; i < 4; i++) await page.keyboard.down("Enter");   // from the second on, a repeat
  await page.keyboard.up("Enter");
  await t.heard(CUT);
  assert.equal(await page.evaluate(() => document.activeElement.id), "print-report", "so the repeats reached the print key");
});
await check("after a pull let go early, a click with no pointer before it still cuts", DESK, async (t, page) => {
  await t.print("report", PRINTED);
  await t.mousePull(50);
  await page.mouse.up();
  await t.heard();
  await page.waitForTimeout(400);
  await t.scissors("report").evaluate(e => e.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
  await t.heard(CUT);
});
await check("with reduced motion: an early release keeps it, a click and a full pull cut once", { ...DESK, reducedMotion: "reduce" }, async (t, page) => {
  await t.print("report", PRINTED);
  await t.mousePull(50);
  await page.mouse.up();
  await t.heard();
  await t.scissors("report").click();
  await t.heard(CUT);
  await t.print("report", PRINTED);
  await t.mousePull(130);
  await page.mouse.up();
  await t.heard(CUT);
});

// ── a phone-sized page ──
await check("a tap cuts once", PHONE, async (t, page, f) => {
  await t.print("report", PRINTED);
  await f.tap(...await t.middle());
  await t.heard(CUT);
});
if (chrome) await check("touch input: an interrupted pull springs back and leaves nothing stuck", PHONE, async (t, page, f) => {
  await t.print("report", PRINTED);
  await f.down(...await t.middle(), 50);
  assert.ok(await t.bent(), "it gives");
  await f.interrupt();
  await t.heard();
  assert.ok(!await t.bent(), "it springs back");
  await f.tap(...await t.middle());
  await t.heard(CUT);
});
await check("losing the window mid-pull keeps the receipt", DESK, async (t, page) => {
  await t.print("report", PRINTED);
  await t.mousePull(50);
  assert.ok(await t.bent(), "it gives");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await t.heard();
  assert.ok(!await t.bent(), "it springs back with the button still down");
  await page.mouse.up();
  await t.heard();
  await t.scissors("report").click();
  await t.heard(CUT);
});
/** The receipt's last line at the bottom edge of a short screen. */
async function atTheBottom(t, page) {
  await page.setViewportSize({ width: 393, height: 420 });
  await t.print("report", PRINTED);
  return page.evaluate(() => {
    scrollBy(0, document.getElementById("paper-report").getBoundingClientRect().bottom - innerHeight);
    return { room: innerHeight, scrolled: scrollY };
  });
}
await check(`a receipt that ends at the bottom of the screen tears straight down (${chrome ? "touch input" : "mouse"})`, PHONE, async (t, page, f) => {
  const { room } = await atTheBottom(t, page);
  const [x, y] = await t.middle(), left = room - y;
  assert.ok(left > 21 && left <= 40, `where 40px do not fit: ${left}px left`);
  await f.down(x, y, left - 1);
  assert.ok(await page.evaluate(() => document.getElementById("paper-report").classList.contains("torn")), "torn while still held");
  await f.up();
  await t.heard(CUT);
});
if (chrome) await check("touch input: a swipe up from the scissors scrolls, and a tap still cuts", PHONE, async (t, page, f) => {
  const { scrolled } = await atTheBottom(t, page);
  await f.down(...await t.middle(), -150); await f.up();
  await t.heard();
  const now = await page.evaluate(() => scrollY);
  assert.ok(now > scrolled + 20, `scrolled from ${scrolled} to ${now}`);
  await page.waitForFunction(() => { const was = window.lastY; window.lastY = scrollY; return was === scrollY; }, null, { polling: 200 });   // it glides on
  await t.scissors("report").scrollIntoViewIfNeeded();
  await f.tap(...await t.middle());
  await t.heard(CUT);
});

if (!chrome) {
  const page = await browser.newPage();
  await page.route(url => url.origin !== origin, route => route.abort());
  await page.goto(`${origin}/docs/index.html`, { waitUntil: "domcontentloaded" });
  const rule = await page.locator("#paper-report .p-end").evaluate(e => getComputedStyle(e).touchAction);
  console.log(`  note  touch-action on the scissors is "${rule}" here: ${rule === "none" ? "a swipe that starts on them does not scroll" : "a swipe up can scroll"} (read from the style, not tried with a finger)`);
}
await browser.close();
server.close();
console.log(failed ? `\n${failed} failed.` : "\nall browser checks passed.");
process.exitCode = failed ? 1 : 0;
