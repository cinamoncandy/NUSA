"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("the Learning tab uses the restored panels, not the aura kit", () => {
  const panels = fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src/learningPanels.tsx"), "utf8");
  assert.doesNotMatch(panels, /from "\.\/auraKit"|from "\.\/dotMatrix"|from "\.\/auraMotion"/);
});
