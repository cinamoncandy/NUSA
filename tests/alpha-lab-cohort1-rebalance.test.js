"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { buildRows, FIRST_SIGNAL_DAY } = require("../scripts/alpha-lab/cohort1.js");

test("holdings drift between trades and rebalance charges the resulting turnover", () => {
  const markets = Array.from({ length: 21 }, (_, i) => "KRW-T" + String(i).padStart(2, "0"));
  const prices = new Map(markets.map((market, i) => [
    market,
    new Map(Array.from({ length: 50 }, (_, j) => {
      const offset = j - 28;
      return [FIRST_SIGNAL_DAY + offset * 86400000, i === 0 && offset > 0 ? 200 : 100];
    })),
  ]));
  const rows = buildRows(markets, prices, FIRST_SIGNAL_DAY + 21 * 86400000).C1_LOWVOL20_H20;
  // The first position doubles. Its weight becomes 2/8, and each of the
  // other six held positions has weight 1/8. At day 20 the doubled asset
  // rolls out of the selected basket and a new one enters.
  assert.deepEqual(rows[20].holdings, markets.slice(1, 8));
  assert.ok(Math.abs(rows[20].turnover - 0.5) <= 1e-6, "turnover was " + rows[20].turnover);
  assert.ok(Math.abs(rows[20].net + 0.00075) <= 1e-8, "net excess was " + rows[20].net);
});

test("a held market missing for longer than the gap limit is valued at zero and dropped; the hypothesis keeps recording", () => {
  const day = 86_400_000;
  const markets = Array.from({ length: 21 }, (_, index) => "KRW-T" + String(index).padStart(2, "0"));
  const prices = new Map(markets.map((market) => [market, new Map(
    Array.from({ length: 40 }, (_, index) => [FIRST_SIGNAL_DAY + (index - 28) * day, 100]),
  )]));
  for (let k = 2; k <= 11; k += 1) for (const m of markets.slice(0, 21)) if (m === "KRW-T00") prices.get(m).delete(FIRST_SIGNAL_DAY + k * day);
  const rows = buildRows(markets, prices, FIRST_SIGNAL_DAY + 10 * day).C1_LOWVOL20_H20;
  assert.ok(rows.every((row) => row.status === "OK"));
  assert.ok(rows.some((row) => row.droppedMarkets > 0));
});
