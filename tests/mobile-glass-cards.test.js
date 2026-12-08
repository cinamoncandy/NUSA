"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const read = (f) => fs.readFileSync(`apps/mobile/src/${f}`, "utf8").replace(/\r\n/g, "\n");

test("glass cards (owner 2026-12-08): GlassPanel and every tile share the lit top edge and a faint sheen", () => {
  const kit = read("aiKit.tsx");
  assert.match(kit, /<GlassSheen \/>\{children\}/);
  assert.match(kit, /borderTopColor: aiIslandPalette\.glassTopEdge, overflow: "hidden"/);
  assert.match(kit, /sheen: \{ position: "absolute", top: 0, left: 0, right: 0, height: "46%"/);
  assert.match(kit, /pointerEvents="none" style=\{styles\.sheen\}/, "the sheen never takes touches");
  for (const f of ["recordsView.tsx", "uiKit.tsx"]) assert.match(read(f), /<GlassSheen \/>/, `${f} tile has the sheen`);
  const ds = read("designSystem.ts");
  const sheen = /glassSheen: "rgba\(255,255,255,([0-9.]+)\)"/.exec(ds);
  assert.ok(sheen && Number(sheen[1]) <= 0.06, "a sheen, not a highlight spot or a wash that hurts contrast");
});

test("no blur is added to cards (blur only where content scrolls under: the menu bar)", () => {
  assert.doesNotMatch(read("aiKit.tsx"), /glassBlur|GlassBlur/);
  assert.match(read("primaryNavigation.tsx"), /<GlassBlur \/>/);
});
