"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const read = (f) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");

test("구체B 위험/시스템 상태 art is an illustration: no needle, no measured value, labelled", () => {
  const art = read("apps/mobile/src/detailArt.tsx");
  const view = read("apps/mobile/src/moreDetailView.tsx");
  assert.match(art, /값 없음/);
  assert.match(art, /연출이며 값이 아님/);
  assert.match(view, /destination === "Risk" \? <RiskGaugeArt \/>/);
  assert.match(view, /destination === "SystemStatus" \? <HeartbeatArt \/>/);
  assert.match(view, /심박선 · 연출, 값 아님/);
  assert.doesNotMatch(art, /needle|health|snapshot/i, "the art reads no data");
});
