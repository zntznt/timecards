// Runnable self-check for the motion maths: `node web/physics.test.ts`.

import assert from "node:assert/strict";
import { springStep, padContact, pull, drawn, tear, TEAR_AT, tearAt, touching } from "./physics.ts";
import type { Spring } from "./physics.ts";

let passed = 0;
function test(name: string, fn: () => void) { fn(); passed++; console.log(`  ok  ${name}`); }

test("a spring settles on its target", () => {
  let s: Spring = { x: 0, v: 0 };
  for (let i = 0; i < 180; i++) s = springStep(s, 100, 420, 30, 1 / 60);
  assert.ok(Math.abs(s.x - 100) < 0.01 && Math.abs(s.v) < 0.1, JSON.stringify(s));
});

test("a spring survives a huge, zero or negative dt", () => {
  for (const dt of [30, 1e9, 0, -1]) {
    let s: Spring = { x: 0, v: 900 };
    for (let i = 0; i < 50; i++) s = springStep(s, 100, 900, 12, dt);
    assert.ok(Number.isFinite(s.x) && Math.abs(s.x) < 1000, `dt ${dt}: ${JSON.stringify(s)}`);
  }
});

test("a card resting on the pad taps once, and again only after leaving", () => {
  let armed = true, taps = 0;
  for (const touching of [false, true, true, true, false, true, true]) {
    const c = padContact(armed, touching);
    armed = c.armed; if (c.tap) taps++;
  }
  assert.equal(taps, 2);
});

test("the pad pulls only inside its radius, harder toward the middle", () => {
  assert.equal(pull(200, 200, 0.5), 0);
  assert.equal(pull(999, 200, 0.5), 0);
  assert.equal(pull(0, 200, 0.5), 0.5);
  assert.ok(pull(50, 200, 0.5) > pull(150, 200, 0.5));
});

// The same steps motion.ts takes each frame, with the hand arriving in a quarter second.
function hold(pad: { x: number; y: number; w: number; h: number }, path: Array<[number, number, number]>) {
  let x: Spring = { x: 0, v: 0 }, y: Spring = { x: pad.h * 4, v: 0 }, armed = true, taps = 0;
  let from = { x: 0, y: pad.h * 4 };
  for (const [hx, hy, seconds] of path) {
    for (let i = 0; i < seconds * 60; i++) {
      const k = Math.min(1, i / 15), hand = { x: from.x + (hx - from.x) * k, y: from.y + (hy - from.y) * k };
      const to = armed ? drawn(hand, pad) : hand;
      x = springStep(x, to.x, 420, 30, 1 / 60); y = springStep(y, to.y, 420, 30, 1 / 60);
      const c = padContact(armed, touching(armed, { x: x.x, y: y.x }, hand, pad));
      armed = c.armed; if (c.tap) taps++;
    }
    from = { x: hx, y: hy };
  }
  return taps;
}
const PADS = [[173, 103.5], [173, 88.3], [96, 86.5], [74, 70], [107, 95]].map(([w, h]) => ({ x: 0, y: 0, w, h }));

test("a card held still anywhere around the pad never taps twice", () => {
  let tapped = 0;
  for (const pad of PADS) for (let ax = 0; ax <= 2.4; ax += 0.08) for (let ay = 0; ay <= 3; ay += 0.08) {
    const n = hold(pad, [[pad.w * ax, pad.h * ay, 3]]);
    assert.ok(n <= 1, `${n} taps at ${ax.toFixed(2)}, ${ay.toFixed(2)} of ${pad.w}x${pad.h}`);
    tapped += n;
  }
  assert.ok(tapped > 100, "the middle of the grid does tap");
});

test("leaving the pad and coming back taps again", () => {
  for (const pad of PADS) assert.equal(hold(pad, [[0, 0, 0.6], [0, pad.h * 2.6, 0.5], [0, 0, 0.6]]), 2, `${pad.w}x${pad.h}`);
});

test("paper gives a little, then tears; pushing it back up never does", () => {
  const near = tear(0, 20), far = tear(0, TEAR_AT - 1);
  assert.ok(!near.torn && !far.torn && tear(0, TEAR_AT).torn);
  assert.ok(0 < near.stretch && near.stretch < far.stretch && far.stretch < 0.1, "it stretches, but it is paper");
  assert.deepEqual(tear(0, -300), { torn: false, stretch: 0, lean: 0 });
  assert.ok(tear(TEAR_AT, 40).torn && tear(TEAR_AT, 0).torn && tear(-TEAR_AT, -20).torn, "sideways counts");
  assert.ok(!tear(0, 49).torn && tear(0, 50, 50).torn && !tear(0, 40, 50).torn, "sooner where there is less room to pull");
  assert.ok(tear(60, 30).lean < 0 && tear(-60, 30).lean > 0, "the loose end leans to the hand");
  assert.ok(Math.abs(tear(5000, 5000).lean) <= 12);
});

test("a straight pull down can tear a receipt that ends at the bottom of the screen", () => {
  assert.equal(tearAt(600), TEAR_AT);
  for (let room = 21; room <= 600; room++) assert.ok(tear(0, room - 1, tearAt(room)).torn, `${room}px left`);
  assert.ok(!tear(0, 14, tearAt(0)).torn, "a press that slips is not a tear");
});

console.log(`\n${passed} physics checks passed.`);
