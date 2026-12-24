"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const m = require("../dist/apps/mobile/src/dotSphereModel.js");

test("sphere detail (구체B mock): five parallels and 70 specks of dust, fixed and finite", () => {
  assert.equal(m.DOT_LATITUDES.length, 5);
  assert.equal(m.DOT_DUST.length, 70);
  for (const v of m.DOT_DUST) {
    assert.ok(v.every(Number.isFinite));
    const r = Math.hypot(v[0], v[1], v[2]);
    assert.ok(r >= 1.29 && r <= 1.81, `dust at radius ${r}`);
  }
  const again = require("../dist/apps/mobile/src/dotSphereModel.js");
  assert.deepEqual(again.DOT_DUST, m.DOT_DUST, "deterministic");
  for (const lat of m.DOT_LATITUDES) for (const v of m.parallelPoints(lat)) assert.ok(Math.abs(Math.hypot(...v) - 1) < 1e-9, "parallels lie on the unit sphere");
});

test("the sphere matches the app icon (no parallels, dust or far-side dots drawn); the hero title is thin with a lime bar", () => {
  const sph = fs.readFileSync("apps/mobile/src/dotSphere.tsx", "utf8").replace(/\r\n/g, "\n");
  assert.doesNotMatch(sph, /scene\.parallels|scene\.dust|scene\.back/);
  assert.match(sph, /the icon shows the front face only/);
  const kit = fs.readFileSync("apps/mobile/src/instrumentKit.tsx", "utf8").replace(/\r\n/g, "\n");
  assert.match(kit, /heroLine: \{ color: calmColors\.text, fontSize: 40, lineHeight: 44, fontWeight: "300"/);
  assert.match(kit, /bar: \{ width: 26, height: 3/);
});
