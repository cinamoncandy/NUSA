"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const src = fs.readFileSync("apps/mobile/src/dotSphere.tsx", "utf8").replace(/\r\n/g, "\n");

test("the fill chip appears only from a real rise of the fill count and then goes away", () => {
  assert.match(src, /if \(rose && fillCount != null\) setChip\(fillCount\);/);
  assert.match(src, /setTimeout\(\(\) => setChip\(null\), FILL_CHIP_MS\)/);
  assert.match(src, /testID="now-fill-chip"/);
  assert.match(src, /체결 \{chip\.toLocaleString\("ko-KR"\)\}건/);
});

test("the fill haptic is one short tap, only for a real rise and only when the OS allows motion", () => {
  assert.match(src, /if \(rose && moving\) Vibration\.vibrate\(FILL_HAPTIC_MS\);/);
  assert.match(src, /FILL_HAPTIC_MS = 30/);
  const manifest = fs.readFileSync("apps/mobile/android/app/src/main/AndroidManifest.xml", "utf8");
  assert.match(manifest, /android\.permission\.VIBRATE/);
});
