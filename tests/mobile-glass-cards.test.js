"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const read = (f) => fs.readFileSync(`apps/mobile/src/${f}`, "utf8").replace(/\r\n/g, "\n");

test("구체B (owner 2026-12-13, 리퀴드글라스 없애): cards keep one hairline edge with a faint lit top line; the menu bar no longer uses the glass edge", () => {
  const kit = read("aiKit.tsx");
  assert.match(kit, /<GlassEdge radius=\{18\} \/>\{children\}/);
  assert.match(kit, /export function GlassEdge\(\{ radius \}/);
  assert.match(kit, /pointerEvents="none" style=\{StyleSheet\.absoluteFill\}/, "the edge never takes touches");
  for (const f of ["recordsView.tsx", "uiKit.tsx"]) assert.match(read(f), /<GlassEdge radius=\{glassSurface\.radius\} \/>/, `${f} tile keeps the shared edge`);
  assert.doesNotMatch(read("primaryNavigation.tsx"), /GlassEdge|GlassBlur/, "the menu bar is a plain dark bar");
});

test("no ice lights sit behind the cards (구체B)", () => {
  const kit = read("aiKit.tsx");
  // 구체B (owner 2026-12-14): no ice orbs behind the cards any more, only the horizon glow at the top.
  assert.doesNotMatch(kit, /aiIslandPalette\.orbMid|aiIslandPalette\.orbLow/);
});

test("no blur anywhere in the shell: neither the cards nor the menu bar", () => {
  assert.doesNotMatch(read("aiKit.tsx"), /glassBlur|GlassBlur/);
  assert.doesNotMatch(read("primaryNavigation.tsx"), /GlassBlur/);
});

test("liquid glass is gone: the shared edge draws no specular catch, light streak or lower rim, and the menu bar is still a pill", () => {
  const kit = read("aiKit.tsx");
  const edge = kit.slice(kit.indexOf("export function GlassEdge"), kit.indexOf("export function PanelLabel"));
  assert.doesNotMatch(edge, /glassSpecular|glassStreak|glassRimLow|RadialGradient/);
  assert.doesNotMatch(edge, /#[0-9a-fA-F]{3,8}\b|rgba\(/, "no raw colours in the component");
  const nav = read("primaryNavigation.tsx");
  assert.match(nav, /const NAV_RADIUS = 30;/);
  assert.match(nav, /borderRadius: NAV_RADIUS,/);
});

test("구체B backdrop (owner 2026-12-15): indigo-black ground, sixty fixed specks, a faint horizon arc, nothing else", () => {
  const kit = read("aiKit.tsx");
  assert.match(kit, /length: 60/);
  assert.match(kit, /aiIslandPalette\.speck/);
  assert.doesNotMatch(kit, /GRID_STEP|aurora|orbMid/);
  assert.match(read("designSystem.ts"), /ground: "#05071A"/);
});
