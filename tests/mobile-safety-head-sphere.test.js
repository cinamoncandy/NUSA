"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("the 실거래 head no longer carries the corner sphere: the frozen sphere with a lock replaced it (owner 2026-12-21)", () => {
  const view = fs.readFileSync(path.join(__dirname, "../apps/mobile/src/safetyView.tsx"), "utf8");
  assert.match(view, /<InstrumentHero index="03 \/ 실거래" lines=\{\[\{ text: "실제 돈은" \}, \{ text: "안 움직여요" \}\]\} \/>/);
  assert.doesNotMatch(view, /CornerSphere|HoloSphere/);
  assert.match(view, /<FrozenLockSphere \/>/);
});
