"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const read = (f) => fs.readFileSync(`apps/mobile/src/${f}`, "utf8").replace(/\r\n/g, "\n");
const { TAB_ICON_PATHS, TAB_ICON_ACTIVE } = require("../dist/apps/mobile/src/tabIconsModel.js");
const { PRIMARY_DESTINATIONS } = require("../dist/apps/mobile/src/navigationContract.js");

test("every primary tab has a lattice-style icon inside the 24 grid (UI v8)", () => {
  for (const d of PRIMARY_DESTINATIONS) {
    const paths = TAB_ICON_PATHS[d];
    assert.ok(paths && paths.length > 0, `${d} has an icon`);
    for (const [path, opacity] of paths) {
      assert.ok(opacity > 0 && opacity <= 1);
      for (const n of path.match(/-?\d+(\.\d+)?/g).map(Number)) assert.ok(n >= -12 && n <= 24, `${d}: ${n} stays on the grid`);
    }
  }
  assert.deepEqual([...TAB_ICON_ACTIVE], ["#FFFFFF", "#BFE9FF"]);
});

test("the tab bar draws the icon under the selected-only indicator and keeps the text label", () => {
  const nav = read("primaryNavigation.tsx");
  assert.match(nav, /<TabIcon destination=\{destination\} active=\{active\} muted=\{active \? spherePalette\.ink : ui\.color\.textMuted\} \/>/);
  assert.doesNotMatch(nav, /indicator/, "구체B: the selected tab is a white pill, no indicator dot");
  assert.match(nav, /primaryDestinationDisplayLabels\[destination\]/);
});

test("new icon set (owner 2026-12-08): each tab has its own shape, no shared sphere outline behind the glyphs, and a closed first path for the selected fill", () => {
  const model = read("tabIconsModel.ts");
  assert.doesNotMatch(model, /const SPHERE/, "the sphere outline is no longer drawn behind the other tabs");
  assert.match(model, /\/\/ Lab: a flask/);
  assert.match(model, /\/\/ 실거래: a padlock with a keyhole/);
  const distinct = new Set(PRIMARY_DESTINATIONS.map((d) => TAB_ICON_PATHS[d].map(([p]) => p).join("|")));
  assert.equal(distinct.size, PRIMARY_DESTINATIONS.length, "every icon is different");
  assert.match(TAB_ICON_PATHS.Live[0][0], /z$/, "the padlock body is a closed shape");
  assert.match(TAB_ICON_PATHS.Home[0][0], /^M4 12A8 8 0 1 0 20 12A8 8 0 1 0 4 12$/, "the sphere is a full circle");
  assert.equal(TAB_ICON_PATHS.Home[0][1], 1);
});
