"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");

test("ambient sphere motion: the orbiting rim light exists only for a live, moving sphere and there is no breathing halo", () => {
  const model = require("../dist/apps/mobile/src/latticeSphereModel.js");
  const { rimGlint } = model;
  assert.equal(rimGlint(123456, false), null, "no rim light when not ambient");
  for (let t = 0; t < 9100; t += 70) assert.ok(Math.hypot(rimGlint(t, true).x, rimGlint(t, true).y) <= 0.8 + 1e-9, "the rim light stays on its orbit");
  assert.deepEqual(rimGlint(0, true), { x: 0.8, y: 0 }, "the orbit starts at the right edge");
  assert.ok(Math.abs(rimGlint(9000, true).x - 0.8) < 1e-9, "one orbit takes 9 seconds");
  // Owner 2026-12-01: the halo breathing read as a growing circle; it is gone and must not come back.
  assert.equal(model.breathScale, undefined);
  assert.equal(model.LATTICE_BREATH_DEPTH, undefined);
});

test("ambient sphere motion (UI v9): never lights a node and only for live + moving + not still", () => {
  const sphere = read("apps/mobile/src/latticeSphere.tsx");
  assert.match(sphere, /const ambient = live && moving && !still;/);
  assert.match(sphere, /glint: rimGlint\(now, ambient\), rim: rimAngle\(now, ambient\), backglow: backglowAngle\(now, ambient\), sheen, clip/);
  assert.match(sphere, /opacity=\{live \? 0\.95 : legible \? 0\.5 : 0\.25\}>/);
  assert.doesNotMatch(sphere, /scene\.breath|breathScale/);
  assert.match(sphere, /\{scene\.glint \? <Circle/);
  // The glint is drawn once, before the lattice lines and nodes; it never feeds nodeLight.
  assert.ok(sphere.indexOf("scene.glint ?") < sphere.indexOf("scene.front"));
  assert.doesNotMatch(read("apps/mobile/src/latticeSphereModel.ts").split("Ambient motion of a LIVE")[1], /nodeLight|pulse/i);
});

test("UI v11: back light streaks, lit volume and a sweep rim light, all drawn before the nodes", () => {
  const sphere = fs.readFileSync("apps/mobile/src/latticeSphere.tsx", "utf8");
  assert.match(sphere, /SweepGradient/);
  assert.match(sphere, /rgba\(110,150,255,0\.12\)/, "the streaks keep the ice-into-deep-blue tone");
  assert.ok(sphere.indexOf("SweepGradient c=") < sphere.indexOf("scene.plain.map"), "rim light is drawn before the nodes");
  assert.doesNotMatch(sphere, /pink[^\n]*SweepGradient|SweepGradient[^\n]*pink/i, "pink stays reserved for orders");
});

test("UI v11 motion: the rim turns only when ambient, and there are no expanding rings behind the sphere", () => {
  const m = require("../dist/apps/mobile/src/latticeSphereModel.js");
  assert.equal(m.rimAngle(5000, false), m.LATTICE_RIM_REST);
  assert.ok(Math.abs(m.rimAngle(m.LATTICE_RIM_TURN_MS, true) - m.LATTICE_RIM_REST) < 1e-9, "one full turn returns to the rest angle");
  assert.notEqual(m.rimAngle(3000, true), m.LATTICE_RIM_REST);
  // Owner 2026-12-01: the circles swelling behind the sphere looked wrong; they are gone and must not come back.
  assert.equal(m.scanRings, undefined);
  assert.equal(m.LATTICE_RING_MS, undefined);
  const sphere = fs.readFileSync("apps/mobile/src/latticeSphere.tsx", "utf8");
  assert.doesNotMatch(sphere, /scanRings|scene\.rings|ring\$\{/);
  assert.doesNotMatch(fs.readFileSync("apps/mobile/src/latticeSphereModel.ts", "utf8").split("UI v11: the rim light")[1], /nodeLight|pulse/i);
});

test("UI v11 back light: two crossing streaks replace the concentric halo, tied to the canvas half-size, turning only when ambient", () => {
  const sphere = fs.readFileSync("apps/mobile/src/latticeSphere.tsx", "utf8");
  const m = require("../dist/apps/mobile/src/latticeSphereModel.js");
  // Owner 2026-12-01 (twice): the round effect behind the sphere looked wrong. There must be no concentric halo circle any more.
  assert.doesNotMatch(sphere, /positions=\{\[0\.62, 0\.84, 1\]\}/);
  assert.doesNotMatch(sphere, /scene\.R \* 1\.19|scene\.breath|breathScale|scanRings/);
  assert.match(sphere, /\[0, LATTICE_BACKGLOW_CROSS\]\.map\(\(offset, i\)/, "two streaks");
  assert.match(sphere, /transform=\{\[\{ scaleY: 0\.3 \}\]\}/, "each streak is a flat ellipse, not a circle");
  assert.match(sphere, /<Circle cx=\{scene\.cx\} cy=\{scene\.cy\} r=\{scene\.cx\} opacity=\{live \? 0\.95 : legible \? 0\.5 : 0\.25\}>/, "long radius is the canvas half-size; opacity sits on the circle, not on a layer Group");
  assert.match(sphere, /positions=\{\[0\.45, 0\.78, 1\]\}/, "the streak fades smoothly to nothing; no disc edge");
  assert.match(sphere, /"rgba\(110,150,255,0\)"\]/, "the tail fades to a transparent of its own colour, not black");
  assert.doesNotMatch(sphere, /rotate: scene\.backglow \+ offset \}\]\} opacity=/, "no opacity on the rotating Group (it would force an offscreen layer)");
  assert.ok(sphere.indexOf("scene.backglow + offset") < sphere.indexOf('color="rgba(14,18,22,0.55)"'), "streaks are drawn behind the ball");
  assert.equal(m.backglowAngle(5000, false), m.LATTICE_BACKGLOW_REST, "still, grey or reduce-motion sphere: fixed angle");
  assert.equal(m.backglowAngle(Number.NaN, true), m.LATTICE_BACKGLOW_REST);
  assert.ok(Math.abs(m.backglowAngle(m.LATTICE_BACKGLOW_TURN_MS, true) - m.LATTICE_BACKGLOW_REST) < 1e-9, "one full turn returns to the rest angle");
  assert.equal(m.LATTICE_BACKGLOW_TURN_MS, 30000, "one turn takes 30 seconds");
  assert.equal(m.LATTICE_BACKGLOW_REST, 0.5, "the fixed angle of a still sphere");
  assert.notEqual(m.backglowAngle(7000, true), m.LATTICE_BACKGLOW_REST);
  assert.equal(m.backglowAngle(-1000, true), m.backglowAngle(m.LATTICE_BACKGLOW_TURN_MS - 1000, true), "negative time wraps");
  assert.ok(m.LATTICE_BACKGLOW_CROSS > 0.5 && m.LATTICE_BACKGLOW_CROSS < 2.6, "the two streaks cross at an angle");
  for (const now of [0, 1234, -5000, 1e9]) { assert.ok(Number.isFinite(m.rimAngle(now, true))); assert.ok(Number.isFinite(m.backglowAngle(now, true))); }
  assert.doesNotMatch(fs.readFileSync("apps/mobile/src/latticeSphereModel.ts", "utf8").split("UI v11 back light")[1], /nodeLight|pulse/i);
});

test("UI v11 sheen: a soft diagonal band sweeps once and rests, only when ambient, clipped to the ball, never lighting a node", () => {
  const m = require("../dist/apps/mobile/src/latticeSphereModel.js");
  assert.equal(m.sheenSweep(1000, false), null);
  assert.equal(m.sheenSweep(Number.NaN, true), null);
  assert.equal(m.sheenSweep(0, true), 0, "the sweep starts at the left edge");
  let sweeping = 0, resting = 0;
  for (let t = 0; t < m.LATTICE_SHEEN_MS; t += 50) { const v = m.sheenSweep(t, true); if (v == null) resting += 1; else { sweeping += 1; assert.ok(v >= 0 && v <= 1); } }
  assert.ok(sweeping > 0 && resting > 0, "it sweeps for part of the cycle and then rests");
  assert.ok(m.sheenSweep(m.LATTICE_SHEEN_MS * m.LATTICE_SHEEN_SWEEP * 0.5, true) > 0.45, "the middle of the sweep is the middle of the ball");
  assert.equal(m.sheenSweep(-3500 + m.LATTICE_SHEEN_MS, true), m.sheenSweep(3500, true), "negative time wraps like positive time");
  const sphere = fs.readFileSync("apps/mobile/src/latticeSphere.tsx", "utf8");
  assert.match(sphere, /<Group clip=\{scene\.clip\}/);
  assert.ok(sphere.indexOf("scene.sheen == null") < sphere.indexOf("scene.plain.map"), "the sheen is drawn before the nodes");
  assert.doesNotMatch(fs.readFileSync("apps/mobile/src/latticeSphereModel.ts", "utf8").split("Glass sheen (UI v11)")[1].split("Rim light orbiting")[0], /nodeLight|pulse/i);
});

test("UI v11 sheen geometry: the band is fully outside the ball at both ends and fades in and out (review fix)", () => {
  const m = require("../dist/apps/mobile/src/latticeSphereModel.js");
  assert.equal(m.LATTICE_SHEEN_SWEEP, 0.5, "the band crosses for the first half of the cycle");
  assert.equal(m.LATTICE_SHEEN_MS, 7000);
  // 45 degree axis: the ball spans +-1 R in (x+y)/sqrt2; the band reaches half-width * sqrt2 / 2 * 2 = 0.7071 R either side of its centre.
  const reach = m.LATTICE_SHEEN_HALF_WIDTH * Math.SQRT2;
  for (const s of [0, 1]) assert.ok(Math.abs(m.sheenCentre(s)) / Math.SQRT2 - reach >= 1, `band fully outside the ball at s=${s}`);
  assert.equal(m.sheenCentre(0.5), 0, "the middle of the sweep is the middle of the ball");
  assert.ok(m.sheenCentre(0.25) < 0 && m.sheenCentre(0.75) > 0, "it travels left to right");
  assert.ok(Math.abs(m.sheenAlpha(0)) < 1e-12 && Math.abs(m.sheenAlpha(1)) < 1e-9, "alpha is 0 at both ends");
  assert.ok(m.sheenAlpha(0.5) > 0.999, "full strength in the middle");
  assert.equal(m.sheenAlpha(-1), 0);
  const sphere = fs.readFileSync("apps/mobile/src/latticeSphere.tsx", "utf8");
  assert.match(sphere, /\* sheenAlpha\(scene\.sheen\)\}>/);
  assert.match(sphere, /sheenCentre\(scene\.sheen\) \* scene\.R - LATTICE_SHEEN_HALF_WIDTH \* scene\.R/);
  assert.match(sphere, /const sheen = sheenSweep\(now, ambient\);/, "the ambient flag is passed, never a constant");
  assert.match(sphere, /const clip = sheen == null \? null : Skia\.Path\.Make\(\);/);
  assert.doesNotMatch(sphere, /null as any/);
  const model = fs.readFileSync("apps/mobile/src/latticeSphereModel.ts", "utf8");
  assert.match(model, /\(\(now % LATTICE_SHEEN_MS\) \+ LATTICE_SHEEN_MS\) % LATTICE_SHEEN_MS/, "double modulo for negative time");
});
