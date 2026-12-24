// Runnable self-check for the motion maths: `node web/physics.test.ts`.

import assert from "node:assert/strict";
import { springStep, padContact, pull } from "./physics.ts";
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

console.log(`\n${passed} physics checks passed.`);
