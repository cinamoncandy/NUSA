"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");
const sphere = () => read("apps/mobile/src/latticeSphere.tsx");
const model = () => read("apps/mobile/src/latticeSphereModel.ts");

// Owner 2026-12-01, repeatedly: the round halo, the expanding rings, the breathing halo, the crossing streaks and the light that
// sweeps over the ball ("still a streak of light passes") all looked wrong. The sphere is calm: it turns (its lattice rotates) and
// its nodes light for real events; nothing else moves on or behind it. These tests pin that, so no ambient light effect returns by accident.

test("no ambient light effect exists any more in the sphere model", () => {
  const m = require("../dist/apps/mobile/src/latticeSphereModel.js");
  for (const name of ["breathScale", "rimGlint", "rimAngle", "scanRings", "backglowAngle", "sheenSweep", "sheenAlpha", "sheenCentre"]) {
    assert.equal(m[name], undefined, `${name} is gone`);
  }
  for (const name of ["LATTICE_BREATH_MS", "LATTICE_BREATH_DEPTH", "LATTICE_GLINT_MS", "LATTICE_RIM_TURN_MS", "LATTICE_RING_MS", "LATTICE_BACKGLOW_TURN_MS", "LATTICE_SHEEN_MS", "LATTICE_SHEEN_SWEEP", "LATTICE_SHEEN_TRAVEL"]) {
    assert.equal(m[name], undefined, `${name} is gone`);
  }
  assert.equal(m.LATTICE_RIM_REST, -0.9, "the rim highlight stands at a fixed angle");
});

test("the sphere draws nothing that sweeps, turns, pulses or expands on or behind the ball", () => {
  const s = sphere();
  assert.doesNotMatch(s, /sheen|glint|scanRings|backglow|BACKGLOW|breath|scene\.rim\b|rimAngle|rimGlint|const ambient/i);
  assert.doesNotMatch(s, /positions=\{\[0\.62, 0\.84, 1\]\}|scene\.R \* 1\.19/, "no concentric halo");
  assert.doesNotMatch(s, /Animated|useSharedValue|withRepeat|withTiming/, "the sphere owns no animation loop besides its existing frame clock");
  assert.match(s, /transform=\{\[\{ rotate: LATTICE_RIM_REST \}\]\}/, "the rim highlight is rotated by a constant, never by time");
  assert.equal(model().split("UI v11: the highlight arc")[1].split("\n").filter((l) => !l.trimStart().startsWith("/**") && l.includes("export")).join("\n").trim(), "export const LATTICE_RIM_REST = -0.9;", "the only thing after the rim comment is the fixed angle constant");
});

test("one static floor pool of light sits under the ball, drawn behind it, dimmer when not live", () => {
  const s = sphere();
  assert.match(s, /transform=\{\[\{ scaleY: 0\.14 \}\]\}/, "a flat pool, not a circle");
  assert.match(s, /r=\{size \* 0\.4\} opacity=\{live \? 0\.9 : legible \? 0\.5 : 0\.25\}>/);
  assert.match(s, /positions=\{\[0, 0\.55, 1\]\}/);
  assert.match(s, /"rgba\(143,211,242,0\)"\]/, "the pool fades to a transparent of its own colour, not black");
  assert.ok(s.indexOf("scaleY: 0.14") < s.indexOf('color="rgba(14,18,22,0.55)"'), "the pool is drawn behind the ball");
  const size = 100, R = size * 0.42, cy = size / 2;
  const bottom = cy + R * 0.97 + 0.14 * size * 0.4;
  assert.ok(0.5 * size - 0.4 * size > 0 && bottom <= size, `the pool stays inside the canvas (bottom ${bottom})`);
});

test("lit volume, rim highlight and the lattice are drawn before the nodes; pink stays reserved for orders", () => {
  const s = sphere();
  assert.match(s, /SweepGradient/);
  assert.ok(s.indexOf("SweepGradient c=") < s.indexOf("scene.plain.map"), "the rim highlight is drawn before the nodes");
  assert.doesNotMatch(s, /pink[^\n]*SweepGradient|SweepGradient[^\n]*pink/i);
  assert.match(s, /rgba\(143,211,242,0\.12\)/, "the floor pool stays ice all the way (owner 2026-12-08: no blue-violet wash)");
});
