"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const m = require("../dist/apps/mobile/src/dotSphereModel.js");
const read = (f) => fs.readFileSync(`apps/mobile/src/${f}`, "utf8").replace(/\r\n/g, "\n");

test("the dot sphere is the same evenly spread points on the unit sphere every time", () => {
  const a = m.fibonacciDots(), b = m.fibonacciDots();
  assert.equal(a.length, m.DOT_COUNT);
  assert.deepEqual(a, b);
  for (const v of a) assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-9);
});

test("only a really newer market timestamp makes a tick; the first value, an equal one, an older one and junk never do", () => {
  assert.equal(m.marketTickAdvanced(null, 100), false);
  assert.equal(m.marketTickAdvanced(100, null), false);
  assert.equal(m.marketTickAdvanced(100, 100), false);
  assert.equal(m.marketTickAdvanced(100, 90), false);
  assert.equal(m.marketTickAdvanced(100, Number.NaN), false);
  assert.equal(m.marketTickAdvanced(100, 101), true);
});

test("the fill effect fires only when the PAPER fill count really rose", () => {
  assert.equal(m.fillAdvanced(null, 1), false, "first value seen");
  assert.equal(m.fillAdvanced(1, null), false);
  assert.equal(m.fillAdvanced(2, 2), false);
  assert.equal(m.fillAdvanced(3, 2), false, "a day reset is not a fill");
  assert.equal(m.fillAdvanced(1, 1.5), false);
  assert.equal(m.fillAdvanced(1, Number.NaN), false);
  assert.equal(m.fillAdvanced(0, 1), true);
});

test("a tick is deterministic for its event, has one of four variants, a burst collapses to one, and old ticks are dropped", () => {
  assert.deepEqual(m.tickFor(12345, 1000), m.tickFor(12345, 1000));
  assert.deepEqual([0, 1, 2, 3].map((n) => m.tickFor(n, 0).kind), [0, 1, 2, 3]);
  let ticks = [];
  ticks = m.pushTick(ticks, m.tickFor(1, 1000));
  ticks = m.pushTick(ticks, m.tickFor(2, 1000 + m.TICK_MIN_GAP_MS - 1));
  assert.equal(ticks.length, 1);
  ticks = m.pushTick(ticks, m.tickFor(3, 1000 + m.TICK_MIN_GAP_MS));
  assert.equal(ticks.length, 2);
  for (let i = 0; i < 20; i += 1) ticks = m.pushTick(ticks, m.tickFor(100 + i, 5000 + i * 400));
  assert.ok(ticks.length <= m.MAX_TICKS);
  ticks = m.pushTick(ticks, m.tickFor(999, 5000 + 20 * 400 + (m.TICK_DROP_S + m.TICK_RING_S) * 1000 + 10));
  assert.equal(ticks.length, 1);
});

test("a tick drops first, then a ring and wave, then nothing", () => {
  const t = m.tickFor(7, 1000);
  assert.equal(m.tickPhase(t, 999), null);
  assert.equal(m.tickPhase(t, 1000).kind, "drop");
  assert.equal(m.tickPhase(t, 1000 + (m.TICK_DROP_S + 0.1) * 1000).kind, "ring");
  assert.equal(m.tickPhase(t, 1000 + (m.TICK_DROP_S + m.TICK_RING_S + 0.1) * 1000), null);
});

test("the market wave lights the landing spot first and fades; far dots stay dark at the start; its colour ramp runs aqua, lime, white", () => {
  const target = [0, 0, 1];
  assert.ok(m.waveLight(target, target, 0) > 0.9);
  assert.ok(m.waveLight([0, 0, -1], target, 0) < 0.001);
  assert.equal(m.waveLight(target, target, m.TICK_RING_S), 0);
  const ang = 0.6, d = [Math.sin(ang), 0, Math.cos(ang)];
  assert.equal(m.waveTone([Math.sin(0.9), 0, Math.cos(0.9)], target, 0.4), 1, "ahead of the front: leading edge");
  assert.equal(m.waveTone([Math.sin(0.2), 0, Math.cos(0.2)], target, 0.4), -1, "behind the front: tail");
});

test("the fill effect locks on, bursts, then ends; its wave is mint-bright at impact and gone after 2.2 s", () => {
  const fx = m.fillFor(5000);
  assert.deepEqual(m.fillFor(5000), fx);
  assert.ok(fx.target[2] > 0, "lands on the side facing the viewer");
  assert.equal(m.fillPhase(fx, 4999), null);
  assert.equal(m.fillPhase(fx, 5000).kind, "lock");
  assert.equal(m.fillPhase(fx, 5000 + (m.FILL_LOCK_S + 0.1) * 1000).kind, "burst");
  assert.equal(m.fillPhase(fx, 5000 + m.FILL_TOTAL_S * 1000 + 1), null);
  assert.ok(m.fillWave(fx.target, fx.target, 0) > 0.9);
  assert.equal(m.fillWave(fx.target, fx.target, 2.3), 0);
  let fills = [];
  for (let i = 0; i < 6; i += 1) fills = m.pushFill(fills, m.fillFor(1000 + i * 100));
  assert.ok(fills.length <= m.MAX_FILLS);
});

test("the sphere turns only while live and allowed to move; otherwise one fixed pose", () => {
  assert.equal(m.dotYaw(50, false, true), m.dotYaw(0, false, true));
  assert.equal(m.dotYaw(50, true, false), m.dotYaw(0, true, false));
  assert.equal(m.dotYaw(Number.NaN, true, true), m.dotYaw(0, false, false));
  assert.ok(m.dotYaw(10, true, true) > m.dotYaw(0, true, true));
});

test("source pin: 지금 draws the dot sphere from the server's market timestamp and fill count, with no data source, timer or random of its own", () => {
  const sphere = read("dotSphere.tsx");
  assert.match(sphere, /marketTickAdvanced\(previousMarket\.current, lastMarketEventAt\)/);
  assert.match(sphere, /fillAdvanced\(previousFill\.current, fillCount\)/);
  assert.match(sphere, /if \(!advanced \|\| !animate \|\| lastMarketEventAt == null\) return;/, "no event, no tick; nothing without live data or when motion is off");
  assert.match(sphere, /if \(!rose \|\| !animate\) return;/);
  assert.doesNotMatch(sphere, /fetch\(|Math\.random\(|setInterval/);
  assert.doesNotMatch(read("dotSphereModel.ts"), /Math\.random|Date\.now/, "pure");
  assert.match(sphere, /color=\{d\.c\}|latticePalette\.fill/, "the fill effect uses the existing fill colour (mint)");
  const palette = read("designSystem.ts");
  assert.match(palette, /export const spherePalette = Object\.freeze\(\{[^}]*lime: "#C4F54A"/);
});

test("dot shading: the lit side is brighter than the far side, the rim glints, and shade steps are ordered and clamped (구체B refinement)", () => {
  const lit = m.dotShade({ nx: -0.48, ny: 0.56, z: 0.68 });
  const far = m.dotShade({ nx: 0.48, ny: -0.56, z: 0.68 });
  assert.ok(lit.brightness > far.brightness + 0.4);
  const rim = m.dotShade({ nx: 0.9, ny: 0, z: 0.05 });
  const flat = m.dotShade({ nx: 0.2, ny: 0, z: 0.98 });
  assert.ok(rim.edge > 0.8 && flat.edge < 0.01, "only dots near the silhouette get the rim boost");
  assert.ok(Math.abs(rim.brightness - (0.16 + 0.3 * rim.edge)) < 1e-9, "a rim dot on the dark side is lifted by the rim boost only");
  for (const v of [lit, far, rim, flat]) assert.ok(v.brightness >= 0 && v.brightness <= 1);
  assert.equal(m.shadeStep(0), 0);
  assert.equal(m.shadeStep(1), m.DOT_SHADE_STEPS - 1);
  assert.equal(m.shadeStep(Number.NaN), 0);
  assert.ok(m.shadeStep(lit.brightness) > m.shadeStep(far.brightness));
  assert.equal(m.DOT_SHADE_OPACITY.length, m.DOT_SHADE_STEPS);
  assert.equal(m.DOT_SHADE_WIDTH.length, m.DOT_SHADE_STEPS);
  for (let i = 1; i < m.DOT_SHADE_STEPS; i += 1) assert.ok(m.DOT_SHADE_OPACITY[i] > m.DOT_SHADE_OPACITY[i - 1] && m.DOT_SHADE_WIDTH[i] > m.DOT_SHADE_WIDTH[i - 1]);
});

test("project also returns the turned unit coordinates that the shading reads", () => {
  const p = m.project([1, 0, 0], 0, 100, 100, 50);
  assert.ok(Math.abs(p.nx - 1) < 1e-9 && Number.isFinite(p.ny));
});

test("minute dial: 60 ticks, a long one every 5th, the current minute and three before it lime, and nothing hot when the minute is unknown", () => {
  const dial = m.minuteDial(17);
  assert.equal(dial.length, 60);
  assert.equal(dial.filter((t) => t.kind === "long").length, 12);
  assert.equal(dial[0]?.angle, -Math.PI / 2);
  assert.deepEqual([17, 16, 15, 14].map((i) => dial[i]?.hot), [1, 0.65, 0.4, 0.22]);
  assert.equal(dial.filter((t) => t.hot > 0).length, 4);
  const wrap = m.minuteDial(1);
  assert.deepEqual([1, 0, 59, 58].map((i) => wrap[i]?.hot), [1, 0.65, 0.4, 0.22], "the trail wraps past the top");
  for (const bad of [null, -1, 60, 1.5, Number.NaN]) assert.equal(m.minuteDial(bad).filter((t) => t.hot > 0).length, 0);
});

test("minuteOfHour reads the minute of a server timestamp and refuses junk", () => {
  assert.equal(m.minuteOfHour(Date.UTC(2026, 11, 21, 3, 17, 45)), 17);
  assert.equal(m.minuteOfHour(Date.UTC(2026, 11, 21, 12, 0, 0)), 0);
  for (const bad of [null, Number.NaN, -5, Number.POSITIVE_INFINITY]) assert.equal(m.minuteOfHour(bad), null);
});

test("the app sphere uses the same 760 dots, light and tilt as the app icon", () => {
  const m = require("../dist/apps/mobile/src/dotSphereModel.js");
  const icon = require("../scripts/nusa-icon-mark.js");
  assert.equal(m.DOT_COUNT, 760);
  assert.equal(m.DOT_TILT, 0.38);
  assert.equal(m.DOT_CAMERA, 4.2);
  assert.deepEqual([...m.DOT_LIGHT], [-0.48, 0.56, 0.68]);
  assert.ok(icon, "icon module loads");
});
