// Runnable self-check for the foil's light: `node web/light.test.ts`.

import assert from "node:assert/strict";
import { REST, flightLight, pointerLight, phoneLight, leash, nextQuality } from "./light.ts";
import type { Light } from "./light.ts";

let passed = 0;
function test(name: string, fn: () => void) { fn(); passed++; console.log(`  ok  ${name}`); }
const sane = (l: Light) => assert.ok(Object.values(l).every(v => Number.isFinite(v) && Math.abs(v) <= 8), JSON.stringify(l));

test("opposite tilts give opposite light", () => {
  const a = flightLight(12, -20, 500, 400, 170, 230, 1440, 900), b = flightLight(-12, 20, 500, 400, 170, 230, 1440, 900);
  assert.equal(a.tx, -b.tx); assert.equal(a.ty, -b.ty);
  assert.deepEqual([a.lx, a.ly], [b.lx, b.ly]);
});

test("the lamp stays put: a card left of it is lit from its right, and the other way round", () => {
  assert.ok(flightLight(0, 0, 10, 700, 170, 230, 1440, 900).lx > 0);
  assert.ok(flightLight(0, 0, 1400, 700, 170, 230, 1440, 900).lx < 0);
  assert.ok(flightLight(0, 0, 700, 700, 170, 230, 1440, 900).ly < 0, "and always from above");
});

test("light is finite and bounded, whatever comes in", () => {
  sane(REST);
  sane(flightLight(999, -999, 1e6, -1e6, 1, 1, 320, 640));
  sane(flightLight(0, 0, 0, 0, 0, 0, 0, 0));
  sane(pointerLight(-50, 50));
  const zero = { beta: 40, gamma: 0 };
  for (const v of [null, undefined, NaN, 1e9]) sane(phoneLight(v as number, v as number, zero, 0));
  assert.deepEqual(phoneLight(null, null, zero, 0), REST, "a phone with no sensor leaves the light at rest");
});

test("the angle you hold the phone at is neutral, and rotating the screen keeps the axes", () => {
  const zero = { beta: 40, gamma: 5 }, from = (l: Light) => [l.tx - REST.tx, l.ty - REST.ty];
  assert.deepEqual(from(phoneLight(40, 5, zero, 0)), [0, 0]);
  const [tx, ty] = from(phoneLight(50, 25, zero, 0));
  assert.ok(tx < 0, "the top edge came toward you");
  assert.ok(ty > 0 && ty > -tx, "the right edge went away, further");
  // the same physical turn "right edge away", held in each orientation
  assert.ok(from(phoneLight(60, 5, zero, 90))[1] > 0);
  assert.ok(from(phoneLight(20, 5, zero, 270))[1] > 0);
  assert.ok(from(phoneLight(40, -15, zero, 180))[1] > 0);
});

test("a phone crossing the sensor's seam doesn't jump", () => {
  const l = phoneLight(-179, 0, { beta: 179, gamma: 0 }, 0);
  assert.ok(Math.abs(l.tx - REST.tx) < 0.1, JSON.stringify(l));
});

test("neutral follows along when you settle into a new position", () => {
  const zero = { beta: 40, gamma: 0 };
  assert.deepEqual(leash(60, -20, zero), zero, "ordinary tilting leaves it alone");
  const lying = leash(-30, 0, zero);
  assert.equal(lying.beta, 5);
  assert.ok(phoneLight(-20, 0, lying, 0).tx < phoneLight(-30, 0, lying, 0).tx, "and tilting still moves the light from there");
});

test("quality drops only for sustained slow frames, and stops at the last step", () => {
  const frames = (ms: number, n = 30) => new Array(n).fill(ms);
  assert.equal(nextQuality(0, frames(16)), 0);
  assert.equal(nextQuality(0, [...frames(16, 26), 90, 90, 90, 300]), 0, "a few hitches are not a slow machine");
  assert.equal(nextQuality(0, frames(40, 8)), 0, "too soon to say");
  assert.equal(nextQuality(0, frames(40)), 1);
  let q = 0;
  for (let i = 0; i < 9; i++) q = nextQuality(q, frames(60));
  assert.equal(q, 3);
});

console.log(`\n${passed} light checks passed.`);
