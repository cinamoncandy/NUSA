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
  assert.match(read("apps/mobile/src/instrumentNow.tsx"), /<InstrumentHero index="01 \/ 지금" topGap=\{20\}/);
  assert.match(read("apps/mobile/src/instrumentKit.tsx"), /topGap > 0 \? \{ paddingTop: 12 \+ topGap \} : null/);
});
