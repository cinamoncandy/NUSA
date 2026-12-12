"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const m = require("../dist/apps/mobile/src/orbitSphereModel.js");
const read = (f) => fs.readFileSync(`apps/mobile/src/${f}`, "utf8").replace(/\r\n/g, "\n");

test("the dot sphere is the same evenly spread points on the unit sphere every time", () => {
  const a = m.fibonacciDots(), b = m.fibonacciDots();
  assert.equal(a.length, m.ORBIT_DOT_COUNT);
  assert.deepEqual(a, b);
  for (const v of a) assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-9);
});

test("ring points lie on their ring, and a ring is a flat circle around its normal", () => {
  for (const ring of m.ORBIT_RINGS) {
    for (const th of [0, 1, 2.5, 4]) {
      const p = m.ringPoint(ring, th);
      assert.ok(Math.abs(Math.hypot(...p) - ring.radius) < 1e-9);
      assert.ok(Math.abs(m.dot(p, ring.normal)) < 1e-9);
    }
  }
});

test("only a really newer market timestamp makes a tick; the first value, an equal one, an older one and junk never do", () => {
  assert.equal(m.marketTickAdvanced(null, 100), false);
  assert.equal(m.marketTickAdvanced(100, null), false);
  assert.equal(m.marketTickAdvanced(100, 100), false);
  assert.equal(m.marketTickAdvanced(100, 90), false);
  assert.equal(m.marketTickAdvanced(100, Number.NaN), false);
  assert.equal(m.marketTickAdvanced(100, 101), true);
});

test("a tick is deterministic for its event, a burst collapses to one, and old ticks are dropped", () => {
  assert.deepEqual(m.tickFor(12345, 1000), m.tickFor(12345, 1000));
  let ticks = [];
  ticks = m.pushTick(ticks, m.tickFor(1, 1000));
  ticks = m.pushTick(ticks, m.tickFor(2, 1000 + m.TICK_MIN_GAP_MS - 1));
  assert.equal(ticks.length, 1, "closer than the minimum gap is the same tick");
  ticks = m.pushTick(ticks, m.tickFor(3, 1000 + m.TICK_MIN_GAP_MS));
  assert.equal(ticks.length, 2);
  for (let i = 0; i < 20; i += 1) ticks = m.pushTick(ticks, m.tickFor(100 + i, 5000 + i * 400));
  assert.ok(ticks.length <= m.MAX_TICKS);
  ticks = m.pushTick(ticks, m.tickFor(999, 5000 + 20 * 400 + (m.TICK_DIVE_S + m.TICK_WAVE_S) * 1000 + 10));
  assert.equal(ticks.length, 1, "finished ticks are gone");
});

test("a tick dives first, then a wave, then nothing", () => {
  const t = m.tickFor(7, 1000);
  assert.equal(m.tickPhase(t, 999), null);
  assert.equal(m.tickPhase(t, 1000).kind, "dive");
  assert.equal(m.tickPhase(t, 1000 + (m.TICK_DIVE_S + 0.1) * 1000).kind, "wave");
  assert.equal(m.tickPhase(t, 1000 + (m.TICK_DIVE_S + m.TICK_WAVE_S + 0.1) * 1000), null);
});

test("the wave lights the landing spot first and fades; far dots stay dark at the start", () => {
  const target = [0, 0, 1];
  assert.ok(m.waveLight(target, target, 0) > 0.9);
  assert.ok(m.waveLight([0, 0, -1], target, 0) < 0.001);
  assert.equal(m.waveLight(target, target, 1), 0);
});

test("the sphere turns only while live and allowed to move; otherwise one fixed pose", () => {
  assert.equal(m.orbitYaw(50, false, true), m.orbitYaw(0, false, true));
  assert.equal(m.orbitYaw(50, true, false), m.orbitYaw(0, true, false));
  assert.equal(m.orbitYaw(Number.NaN, true, true), m.orbitYaw(0, false, false));
  assert.ok(m.orbitYaw(10, true, true) > m.orbitYaw(0, true, true));
});

test("source pin: 지금 draws the orbit sphere from the server's market timestamp, with no data source or timer of its own", () => {
  const sphere = read("orbitSphere.tsx");
  assert.match(sphere, /marketTickAdvanced\(previous\.current, lastMarketEventAt\)/);
  assert.match(sphere, /if \(!advanced \|\| !animate \|\| lastMarketEventAt == null\) return;/, "no event, no tick; no motion without live data or when motion is off");
  assert.doesNotMatch(sphere, /fetch\(|Math\.random\(|setInterval/, "no data source, no random events");
  const palette = read("designSystem.ts");
  assert.match(palette, /export const orbitPalette = Object\.freeze\(\{[^}]*lime: "#C4F54A"/);
});
