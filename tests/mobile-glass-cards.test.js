"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const read = (f) => fs.readFileSync(`apps/mobile/src/${f}`, "utf8").replace(/\r\n/g, "\n");

test("AI glass (owner 2026-12-08): GlassPanel, every tile and the menu bar share one gradient edge and a diagonal sheen", () => {
  const kit = read("aiKit.tsx");
  assert.match(kit, /<GlassEdge radius=\{18\} \/>\{children\}/);
  assert.match(kit, /export function GlassEdge\(\{ radius \}/);
  assert.match(kit, /pointerEvents="none" style=\{StyleSheet\.absoluteFill\}/, "the edge never takes touches");
  assert.match(kit, /style="stroke" strokeWidth=\{1\}/, "a one-pixel gradient edge");
  assert.match(kit, /aiIslandPalette\.glassEdgeLit, aiIslandPalette\.glassEdgeMid, aiIslandPalette\.glassEdgeFar/);
  for (const f of ["recordsView.tsx", "uiKit.tsx"]) assert.match(read(f), /<GlassEdge radius=\{glassSurface\.radius\} \/>/, `${f} tile has the glass edge`);
  assert.match(read("primaryNavigation.tsx"), /<GlassEdge radius=\{22\} \/>/, "the menu bar has it too");
  const ds = read("designSystem.ts");
  const lit = /glassBodyLit: "rgba\(255,255,255,([0-9.]+)\)"/.exec(ds);
  assert.ok(lit && Number(lit[1]) <= 0.12, "a sheen, not a wash that hurts text contrast");
  for (const name of ["glassEdgeLit", "glassEdgeMid", "glassEdgeFar", "glassBodyLit", "glassBodyMid", "glassBodyFar", "orbMid", "orbLow"]) {
    const m = new RegExp(`${name}: "rgba\\((\\d+),(\\d+),(\\d+),`).exec(ds);
    assert.ok(m, `${name} is an rgba token`);
    const [r, g, b] = [m[1], m[2], m[3]].map(Number);
    assert.ok(r >= 143 && b >= r && g >= 0.9 * r, `${name} is white or ice (no violet, teal or warm tint)`);
  }
});

test("two soft ice lights sit behind the cards", () => {
  const kit = read("aiKit.tsx");
  assert.match(kit, /aiIslandPalette\.orbMid/);
  assert.match(kit, /aiIslandPalette\.orbLow/);
});

test("no blur is added to cards (blur only where content scrolls under: the menu bar)", () => {
  assert.doesNotMatch(read("aiKit.tsx"), /glassBlur|GlassBlur/);
  assert.match(read("primaryNavigation.tsx"), /<GlassBlur \/>/);
});
