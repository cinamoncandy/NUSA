"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");

test("선물 (UI v9): the empty (not started) state uses the corner sphere and keeps the big sphere only once started", () => {
  const view = read("apps/mobile/src/futuresView.tsx");
  assert.match(view, /<CornerSphere testID="futures-empty-sphere" \/>/);
  assert.match(view, /\{model\.started \? <IslandWidth>/, "the 260 px sphere appears only when started");
  assert.match(view, /reserve=\{CORNER_SPHERE_RESERVE\}/);
});

test("지금 (UI v9): the server-signal bar and the live dot are lattice ice, not the pink reserved for orders", () => {
  assert.match(read("apps/mobile/src/heartbeatPulse.tsx"), /rest: \{ \.\.\.StyleSheet\.absoluteFill, backgroundColor: latticePalette\.ice/);
  assert.match(read("apps/mobile/src/instrumentKit.tsx"), /pulse: \{ width: 6, height: 6, borderRadius: 3, backgroundColor: latticePalette\.ice \}/);
});

test("지금 (UI v9): the head keeps clear of the status strip (topGap), other tabs unchanged", () => {
  // 구체B (owner 2026-12-13): the big headline is gone; only a state that needs attention gets one quiet banner above the sphere.
  assert.match(read("apps/mobile/src/instrumentNow.tsx"), /testID=\{attention \? "now-banner" : "now-statement"\}/);
  assert.match(read("apps/mobile/src/instrumentKit.tsx"), /topGap > 0 \? \{ paddingTop: 12 \+ topGap \} : null/);
});

test("작은 회색 구체 (UI v9): the legible lift applies only below 130 px and only when not live", () => {
  const sphere = read("apps/mobile/src/latticeSphere.tsx");
  assert.match(sphere, /export const SMALL_SPHERE_PX = 130;/);
  assert.match(sphere, /const legible = !live && size < SMALL_SPHERE_PX;/);
  assert.match(sphere, /opacity=\{live \? 0\.35 : legible \? 0\.5 : 0\.2\}/);
  assert.match(sphere, /opacity=\{live \? 0\.5 : legible \? 0\.7 : 0\.22\}/);
  assert.match(sphere, /opacity=\{live \? 0\.13 : legible \? 0\.2 : 0\.1\}/);
  assert.match(sphere, /Math\.max\(0\.75, nodeOpacity\(BUCKETS\[b\]!\.z, live\)\)/);
});

test("타일 (UI v9): CalmTiles uses the display face with tabular figures and a glass surface, values are never cut", () => {
  const kit = read("apps/mobile/src/uiKit.tsx");
  assert.match(kit, /styles\.tileValue, fieldFonts\.display, \{ color: calmToneColor/);
  assert.match(kit, /tileValue: \{ fontSize: readableFont\(24\), lineHeight: 32, letterSpacing: -0\.4, fontVariant: \["tabular-nums"\] \}/);
  assert.match(kit, /borderTopColor: glassSurface\.topEdge/);
  assert.match(kit, /borderRadius: glassSurface\.radius, overflow: "hidden" \}/);
});
