"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const src = fs.readFileSync("apps/mobile/src/dotSphere.tsx", "utf8").replace(/\r\n/g, "\n");

test("the fill chip appears only from a real rise of the fill count and then goes away", () => {
  assert.match(src, /if \(rose && fillCount != null\) setChip\(fillCount\);/);
  assert.match(src, /setTimeout\(\(\) => setChip\(null\), FILL_CHIP_MS\)/);
  assert.match(src, /testID="now-fill-chip"/);
  assert.match(src, /체결 \{chip\.toLocaleString\("ko-KR"\)\}건/);
});
