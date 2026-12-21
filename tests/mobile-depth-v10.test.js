"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const read = (f) => fs.readFileSync(`apps/mobile/src/${f}`, "utf8");

test("UI v10: the backdrop has a corner ice glow and a neutral low wash (owner 2026-12-08: softer, no blue-violet)", () => {
  assert.match(read("designSystem.ts"), /aurora: "rgba\(143,211,242,0\.16\)"/);
  const kit = read("aiKit.tsx");
  // 구체B (Sui reference, owner 2026-12-14): the washes are gone; one horizon glow on pure black replaces them.
  assert.doesNotMatch(kit, /aiIslandPalette\.aurora\b|aiIslandPalette\.auroraLow/);
  assert.match(kit, /aiIslandPalette\.horizonNeutral/);
  assert.match(kit, /scaleY: arcH/);
});

test("UI v10: every section label carries the ice tick", () => {
  const kit = read("instrumentKit.tsx");
  assert.match(kit, /labelTick: \{[^}]*latticePalette\.ice/);
  assert.match(kit, /<View style=\{styles\.labelTick\} \/>/);
});
