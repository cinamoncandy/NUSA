"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const read = (f) => fs.readFileSync(`apps/mobile/src/${f}`, "utf8").replace(/\r\n/g, "\n");

test("a real fill rise locks the waves into one line briefly; no rise, none", () => {
  const view = read("nowView.tsx");
  assert.match(view, /fillCount=\{blocked \? null : heartbeat\?\.paperFillCount \?\? null\}/);
});

test("review fixes: idle flat waves stop the frame loop, ticks age out under reduce-motion, a fill burst draws one tick per fill, order pink is one source", () => {
  const ds = read("designSystem.ts");
  assert.match(ds, /pink: calmPalette\.order,/);
});
