"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const read = (f) => fs.readFileSync(`apps/mobile/src/${f}`, "utf8");

test("UI v10: the backdrop has a corner aurora and a cool low wash", () => {
  assert.match(read("designSystem.ts"), /aurora: "rgba\(143,211,242,0\.20\)"/);
  const kit = read("aiKit.tsx");
  assert.match(kit, /aiIslandPalette\.aurora/);
  assert.match(kit, /aiIslandPalette\.auroraLow/);
});

test("UI v10: every section label carries the ice tick", () => {
  const kit = read("instrumentKit.tsx");
  assert.match(kit, /labelTick: \{[^}]*latticePalette\.ice/);
  assert.match(kit, /<View style=\{styles\.labelTick\} \/>/);
});
