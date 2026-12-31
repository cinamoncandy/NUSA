"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const b = require("../scripts/offline-oft-failure-breakdown.js");
const { FROM, MIN } = require("../scripts/offline-oft-surge-pullback-screen.js");
const HOUR = 60 * MIN, DAY = 24 * HOUR;

test("every trade falls into exactly one named slice of each cut, edges included", () => {
  const t = { at: FROM, btc24h: 0, stepBp: 1, surge: 0.03, nth: 1, why: "STOP" };
  assert.equal(b.CUTS.week(t), "week 1"); assert.equal(b.CUTS.week({ ...t, at: FROM + 56 * DAY - 1 }), "week 8");
  assert.deepEqual([-0.0101, -0.01, 0.0099, 0.01, null].map((v) => b.CUTS.btc24h({ ...t, btc24h: v }).split(" ")[1] ?? "unknown"), ["down", "within", "within", "up", "unknown"]);
  assert.deepEqual([0, 15, 21, 3, 9].map((h) => b.CUTS.kstTime({ ...t, at: FROM + h * HOUR })), ["06-12 KST", "00-06 KST", "06-12 KST", "12-18 KST", "18-24 KST"]);
  assert.deepEqual([4.9, 5, 20].map((v) => b.CUTS.priceStep({ ...t, stepBp: v })), ["step under 5 bp", "step 5-20 bp", "step over 20 bp"]);
  assert.deepEqual([0.049, 0.05, 0.1].map((v) => b.CUTS.surge({ ...t, surge: v })), ["surge 3-5%", "surge 5-10%", "surge over 10%"]);
  assert.notEqual(b.CUTS.sameDay(t), b.CUTS.sameDay({ ...t, nth: 2 }));
});

test("the mean and its interval are right on a known case, and an empty slice says so", () => {
  const rows = Array.from({ length: 40 }, (_, d) => ({ at: FROM + d * DAY, gross: d % 2 ? 0.01 : -0.02 })), r = b.describe(rows);
  assert.equal(r.grossBp, -50); assert.equal(r.netBaseBp, -80); assert.equal(r.days, 40);
  assert.ok(r.low95Bp < -50 && r.low95Bp > -110 && r.high95Bp > -50 && r.high95Bp < 10);
  assert.deepEqual(b.describe([]), { trades: 0 });
});

test("the BTC change uses only hours that were over, and a missing hour is unknown", () => {
  const hours = new Map(Array.from({ length: 30 }, (_, i) => [FROM + i * HOUR, 100 + i]));
  const at = FROM + 26 * HOUR + 5 * MIN;
  assert.equal(b.btcChange(hours, at), 125 / 101 - 1, "the running hour 26 is not used");
  hours.delete(FROM + HOUR); assert.equal(b.btcChange(hours, at), null);
});

test("the price step is the smallest move seen, and a flat span has none", () => {
  assert.ok(Math.abs(b.stepBp([[0, 100, 100], [MIN, 100, 101], [2 * MIN, 101, 100.5]], 100) - 50) < 1e-9);
  assert.equal(b.stepBp([[0, 100, 100], [MIN, 100, 100]], 100), null);
});

test("the average that unseen trades would need brings the whole mean to the goal", () => {
  const need = b.neededBp(1000, -50, 100, 0);
  assert.equal(need, 500); assert.equal((1000 * -50 + 100 * need) / 1100, 0);
  assert.ok(Math.abs((1000 * -50 + 100 * b.neededBp(1000, -50, 100, 30)) / 1100 - 30) < 0.1);
  assert.equal(b.neededBp(1000, -50, 0, 0), null);
});

test("the difference of two rules is taken on the same days", () => {
  const rows = (g) => Array.from({ length: 60 }, (_, d) => ({ at: FROM + (d % 30) * DAY, gross: g + (d % 30) * 0.001 }));
  assert.deepEqual(b.difference(rows(0), rows(0.002)), { differenceBp: -20, low95Bp: -20, high95Bp: -20 }, "what both share on a day cancels out");
});
