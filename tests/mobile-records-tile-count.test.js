const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { recordsTileCount } = require("../dist/apps/mobile/src/recordsScreenModel.js");

test("only the order and decision tiles carry a count, from the heartbeat's own counters", () => {
  const hb = { paperOrderCount: 3, decisionCount: 12345 };
  assert.equal(recordsTileCount("OrderHistory", hb), "3건");
  assert.equal(recordsTileCount("PaperEvidence", hb), "12,345건");
  for (const d of ["Performance", "Portfolio", "Strategies", "Risk", "Notifications", "SystemStatus", "Settings", "Help"]) assert.equal(recordsTileCount(d, hb), null, `${d} has no counter`);
});

test("a stale snapshot or a missing or malformed counter shows nothing, never a 0 that was not reported", () => {
  assert.equal(recordsTileCount("OrderHistory", null), null);
  assert.equal(recordsTileCount("OrderHistory", undefined), null);
  assert.equal(recordsTileCount("OrderHistory", {}), null);
  assert.equal(recordsTileCount("OrderHistory", { paperOrderCount: -1 }), null);
  assert.equal(recordsTileCount("OrderHistory", { paperOrderCount: 1.5 }), null);
  assert.equal(recordsTileCount("OrderHistory", { paperOrderCount: "3" }), null);
  assert.equal(recordsTileCount("OrderHistory", { paperOrderCount: Number.NaN }), null);
  assert.equal(recordsTileCount("OrderHistory", { paperOrderCount: 0 }), "0건", "a reported zero is shown");
});

test("the tile row shows the count next to its number without changing the tile height", () => {
  const src = fs.readFileSync("apps/mobile/src/recordsView.tsx", "utf8").replace(/\r\n/g, "\n");
  assert.match(src, /testID=\{`records-count-\$\{item\.destination\}`\}/);
  assert.match(src, /tileTop: \{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" \}/);
  assert.doesNotMatch(src.match(/tileCount: \{[^}]*\}/)[0], /#[0-9a-fA-F]{3,6}\b/, "no raw hex");
});
