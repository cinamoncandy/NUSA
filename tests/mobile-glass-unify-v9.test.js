"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8").replace(/\r\n/g, "\n");

test("glass surface (UI v9): one token set, used by the tiles of every tab and the Lab status card (the 기록 rows keep the shared GlassEdge)", () => {
  const ds = read("apps/mobile/src/designSystem.ts");
  assert.match(ds, /export const glassSurface = Object\.freeze\(\{\n  fill: "rgba\(255,255,255,0\.035\)",\n  border: "rgba\(191,233,255,0\.16\)",\n  topEdge: "rgba\(255,255,255,0\.26\)",\n  radius: 22,/);
  for (const file of ["uiKit.tsx", "alphaLabStatusPanel.tsx"]) {
    const src = read(`apps/mobile/src/${file}`);
    assert.match(src, /import \{[^}]*glassSurface[^}]*\} from "\.\/designSystem"/, `${file} imports the shared token`);
    assert.match(src, /borderColor: glassSurface\.border, borderTopColor: glassSurface\.topEdge, backgroundColor: glassSurface\.fill, borderRadius: glassSurface\.radius/, `${file} uses the glass surface`);
  }
  assert.doesNotMatch(read("apps/mobile/src/alphaLabStatusPanel.tsx"), /theme\.colors\.surface/, "the Lab card no longer paints a flat theme surface");
});
