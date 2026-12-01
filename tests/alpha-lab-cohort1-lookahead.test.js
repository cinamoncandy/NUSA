"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { selectAt, buildRows, FIRST_SIGNAL_DAY } = require("../scripts/alpha-lab/cohort1.js");
const DAY = 86_400_000;

test("selection uses no next-day information, and a missing next close is a counted gap, not a lost day", () => {
  const markets = Array.from({ length: 21 }, (_, index) => "KRW-T" + String(index).padStart(2, "0"));
  const prices = new Map(markets.map((market, index) => [
    market,
    new Map(Array.from({ length: 23 }, (_, day) => [FIRST_SIGNAL_DAY + (day - 20) * DAY, 100 + index * (day % 2)])),
  ]));
  const select = () => selectAt(markets, prices, "low_volatility_20d", FIRST_SIGNAL_DAY);
  const original = select();
  const heldMarket = original.top[0];
  prices.get(heldMarket).delete(FIRST_SIGNAL_DAY + DAY);
  assert.deepEqual(select(), original, "next-day availability changed signal-day selection");
  const [row] = buildRows(markets, prices, FIRST_SIGNAL_DAY + DAY).C1_LOWVOL20_H20;
  assert.equal(row.status, "OK");
  assert.ok(row.gapMarkets >= 1);
  assert.equal(typeof row.net, "number");
});
