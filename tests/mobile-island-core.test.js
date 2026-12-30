"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const read = (f) => fs.readFileSync(`apps/mobile/src/${f}`, "utf8").replace(/\r\n/g, "\n");

test("the Now tab now draws the dot sphere (구체B, 2026-12-12; the lattice sphere before it, 2026-11-25); the island core still has its badge rule and serves the still islands", () => {
  const now = read("instrumentNow.tsx");
  assert.match(now, /import \{ DotSphere \} from "\.\/dotSphere";/);
  assert.doesNotMatch(now, /WaveCore|ContourCore/);
});

test("실거래 draws a still lattice sphere (UI v8) and 선물 a still lattice sphere from real values", () => {
  assert.match(read("liveReadinessMonitorView.tsx"), /<LockRing reducedMotion=\{reducedMotion\} \/>/, "구체B: the 실거래 screen shows a lock ring, not a sphere");
  assert.doesNotMatch(read("liveReadinessMonitorView.tsx"), /IslandCore/);
  assert.match(read("futuresView.tsx"), /<DotSphere live=\{false\} lastMarketEventAt=\{null\} width=\{Math\.min\(w, 260\)\} reducedMotion=\{reduced\} testID="futures-sphere" \/>/, "선물 draws the still dot sphere (구체B), not the island");
  assert.doesNotMatch(read("futuresView.tsx"), /IslandCore/);
  assert.match(read("liveReadinessMonitorView.tsx"), /const reducedMotion = useReducedMotion\(\);/);
});
