"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const m = require("../dist/apps/mobile/src/dotSphereModel.js");

test("relief: no counts, only nulls or zeros lift nothing (null result), never a made-up bump", () => {
  assert.equal(m.buildRelief([]), null);
  assert.equal(m.buildRelief([{ hour: 9, decisionCount: null, orderCount: null }]), null);
  assert.equal(m.buildRelief([{ hour: 9, decisionCount: 0, orderCount: 0 }]), null);
});

test("relief: heights are the hourly counts scaled by the larger peak, per hour sector", () => {
  const r = m.buildRelief([{ hour: 9, decisionCount: 10, orderCount: 2 }, { hour: 10, decisionCount: 5, orderCount: null }, { hour: 30, decisionCount: 99, orderCount: 99 }]);
  assert.equal(r.decision.length, 24);
  assert.equal(r.decision[9], 1);
  assert.equal(r.order[9], 0.2);
  assert.equal(r.decision[10], 0.5);
  assert.equal(r.order[10], 0);
  assert.ok(r.decision.every((v, i) => i === 9 || i === 10 || v === 0), "an out-of-range hour is ignored");
});

test("every dot belongs to one of the 24 hour sectors and all sectors are used", () => {
  const seen = new Set();
  for (let i = 0; i < 400; i += 1) {
    const th = (i / 400) * Math.PI * 2 - Math.PI + 0.001;
    const s = m.sectorOf([Math.cos(th), 0, Math.sin(th)]);
    assert.ok(s >= 0 && s < 24);
    seen.add(s);
  }
  assert.equal(seen.size, 24);
});

test("the sphere lifts dots only from relief heights: pink for orders, ice for decisions, and nothing without relief", () => {
  const src = fs.readFileSync("apps/mobile/src/dotSphere.tsx", "utf8").replace(/\r\n/g, "\n");
  assert.match(src, /const sector = relief == null \? -1 : sectorOf\(d\);/);
  assert.match(src, /c: hOrder >= hDecision \? calmPalette\.order : latticePalette\.ice/);
  const view = fs.readFileSync("apps/mobile/src/nowView.tsx", "utf8").replace(/\r\n/g, "\n");
  assert.match(view, /relief=\{blocked \? null : buildRelief\(terrain\.rows\)\}/);
});
