"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src", f), "utf8").replace(/\r\n/g, "\n");

test("a zero profit and loss is never drawn in the profit colour", () => {
  assert.match(read("homeView.tsx"), /totalPnl == null \|\| totalPnl === 0 \? theme\.colors\.text : totalPnl > 0 \? theme\.colors\.success : theme\.colors\.danger/);
  assert.match(read("orderHistoryView.tsx"), /trade\.pnl === 0 \? theme\.colors\.text : trade\.pnl < 0 \? theme\.colors\.danger : theme\.colors\.success/);
});
