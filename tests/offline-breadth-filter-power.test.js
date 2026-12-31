"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const look = require("../scripts/alpha-lab/breadth-look.js");
const { WORLDS, HISTORY, HELD, simulate, dayRows, curve, cheapPass, always, filtered, study, withClockAt } = require("../scripts/offline-breadth-filter-power.js");
const { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");
const later = (work) => withClockAt("2027-06-08T00:00:00.000Z", work);

test("the fast day rows equal the registered buildSeries on the same prices", () => {
  const closes = simulate(mulberry32(5), WORLDS.STRONG_60), first = look.addDays(look.FIRST_SIGNAL_DAY, 1 - HISTORY);
  const candles = new Map(look.MARKETS.map((market, m) => [market, new Map(Array.from(closes[m], (close, d) => [look.addDays(first, d), close]))]));
  const registered = later(() => look.buildSeries(candles, "L90")), fast = dayRows(closes);
  assert.equal(fast.length, HELD);
  registered.forEach((row, i) => { assert.equal(row.invested, fast[i].invested); assert.equal(row.breadth, fast[i].breadth); assert.ok(Math.abs(row.dailyReturn - fast[i].dailyReturn) < 1e-9); });
});

test("the conditions without the placebo agree with the registered evaluator", () => {
  const rand = mulberry32(9); let agreed = 0, passed = 0;
  for (let p = 0; p < 12; p += 1) {
    const rows = dayRows(simulate(rand, WORLDS[p % 2 ? "STRONG_60" : "STRONG_120"])).slice(0, 90), result = later(() => look.evaluateLook(rows, "L90"));
    const { condition5: _placebo, ...others } = result.conditions, all = Object.values(others).every(Boolean);
    assert.equal(cheapPass(rows), all); agreed += 1; if (all) passed += 1;
    assert.ok(Math.abs(curve(rows, always, 0.0015).drawdown - result.metrics.benchmark.maxDrawdown) < 1e-12);
    assert.ok(Math.abs(curve(rows, filtered, 0.0015).net - result.metrics.filter.netReturn) < 1e-12);
  }
  assert.equal(agreed, 12); assert.ok(passed > 0 && passed < 12, `both sides are exercised (${passed})`);
});

test("an early rejection ends the study and the clock is given back", () => {
  const falling = Array.from({ length: HELD }, (_, i) => ({ available: true, eligibleCount: 56, invested: i < 30, dailyReturn: i < 30 ? -0.01 : 0.01 }));
  assert.deepEqual(later(() => study(falling)), { at: { L30: "FAIL_EARLY" }, final: "FAIL", endedAt: "L30" });
  const real = Date.now; assert.throws(() => withClockAt("2026-12-31T00:00:00.000Z", () => look.evaluateLook(falling.slice(0, 30), "L30")), /LOOK_NOT_YET_OPEN/); assert.equal(Date.now, real);
});
