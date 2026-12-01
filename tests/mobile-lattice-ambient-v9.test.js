"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");

test("ambient sphere motion (UI v9): breathing and the orbiting rim light exist only for a live, moving sphere", () => {
  const { breathScale, rimGlint, LATTICE_BREATH_DEPTH } = require("../dist/apps/mobile/src/latticeSphereModel.js");
  assert.equal(breathScale(123456, false), 1, "no breathing when not ambient");
  assert.equal(rimGlint(123456, false), null, "no rim light when not ambient");
  assert.equal(breathScale(Number.NaN, true), 1, "a bad clock never changes the look");
  for (let t = 0; t < 8400; t += 70) {
    const b = breathScale(t, true);
    assert.ok(b >= 1 - LATTICE_BREATH_DEPTH - 1e-9 && b <= 1 + LATTICE_BREATH_DEPTH + 1e-9, `breath ${b} stays within the depth`);
    const g = rimGlint(t, true);
    assert.ok(Math.hypot(g.x, g.y) <= 0.8 + 1e-9, "the rim light stays on its orbit");
  }
  assert.deepEqual(rimGlint(0, true), { x: 0.8, y: 0 }, "the orbit starts at the right edge");
  assert.ok(Math.abs(rimGlint(9000, true).x - 0.8) < 1e-9, "one orbit takes 9 seconds");
  assert.equal(breathScale(0, true), 1);
  assert.ok(breathScale(1050, true) > 1.17, "a quarter period is the top of the breath");
});

test("ambient sphere motion (UI v9): never lights a node and only for live + moving + not still", () => {
  const sphere = read("apps/mobile/src/latticeSphere.tsx");
  assert.match(sphere, /const ambient = live && moving && !still;/);
  assert.match(sphere, /breath: breathScale\(now, ambient\), glint: rimGlint\(now, ambient\)/);
  assert.match(sphere, /opacity=\{\(live \? 0\.95 : legible \? 0\.5 : 0\.25\) \* scene\.breath\}/);
  assert.match(sphere, /\{scene\.glint \? <Circle/);
  // The glint is drawn once, before the lattice lines and nodes; it never feeds nodeLight.
  assert.ok(sphere.indexOf("scene.glint ?") < sphere.indexOf("scene.front"));
  assert.doesNotMatch(read("apps/mobile/src/latticeSphereModel.ts").split("Ambient motion of a LIVE")[1], /nodeLight|pulse/i);
});

test("UI v11: two-tone halo, lit volume and a sweep rim light, all static and drawn before the nodes", () => {
  const sphere = fs.readFileSync("apps/mobile/src/latticeSphere.tsx", "utf8");
  assert.match(sphere, /SweepGradient/);
  assert.match(sphere, /rgba\(110,150,255,0\.14\)/);
  assert.ok(sphere.indexOf("SweepGradient c=") < sphere.indexOf("scene.plain.map"), "rim light is drawn before the nodes");
  assert.doesNotMatch(sphere, /pink[^\n]*SweepGradient|SweepGradient[^\n]*pink/i, "pink stays reserved for orders");
});

test("UI v11 motion: the rim turns and three rings swell only when ambient, and never feed nodes", () => {
  const m = require("../dist/apps/mobile/src/latticeSphereModel.js");
  assert.equal(m.rimAngle(5000, false), m.LATTICE_RIM_REST);
  assert.ok(Math.abs(m.rimAngle(m.LATTICE_RIM_TURN_MS, true) - m.LATTICE_RIM_REST) < 1e-9, "one full turn returns to the rest angle");
  assert.notEqual(m.rimAngle(3000, true), m.LATTICE_RIM_REST);
  assert.equal(m.scanRings(1000, false).length, 0);
  const rings = m.scanRings(1000, true);
  assert.equal(rings.length, 3);
  for (const g of rings) { assert.ok(g.a >= 0 && g.a <= 0.9 && g.r > 0.1 && g.r < 1.2); }
  assert.equal(m.scanRings(Number.NaN, true).length, 0);
  const sphere = fs.readFileSync("apps/mobile/src/latticeSphere.tsx", "utf8");
  assert.ok(sphere.indexOf("scene.rings.map") < sphere.indexOf("scene.plain.map"), "rings are drawn before the nodes");
  assert.doesNotMatch(fs.readFileSync("apps/mobile/src/latticeSphereModel.ts", "utf8").split("UI v11: the rim light")[1], /nodeLight|pulse/i);
});

test("UI v11: the halo radius is the canvas half-size, tied to scene.cx not to a magic ratio", () => {
  const sphere = fs.readFileSync("apps/mobile/src/latticeSphere.tsx", "utf8");
  assert.match(sphere, /<Circle cx=\{scene\.cx\} cy=\{scene\.cy\} r=\{scene\.cx\} opacity=/);
  assert.match(sphere, /RadialGradient c=\{vec\(scene\.cx, scene\.cy\)\} r=\{scene\.cx\} colors=\{\["rgba\(143,211,242,0\.34\)"/);
  assert.doesNotMatch(sphere, /scene\.R \* 1\.19/);
  const m = require("../dist/apps/mobile/src/latticeSphereModel.js");
  for (const now of [0, 1234, -5000, 1e9]) { assert.ok(m.scanRings(now, true).every((g) => g.r <= 1.15)); assert.ok(Number.isFinite(m.rimAngle(now, true))); }
  assert.ok(Number.isFinite(m.rimAngle(Number.NaN, true)));
});
