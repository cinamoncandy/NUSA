"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const m = require("../scripts/offline-edge-decay-power.js"), { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");

test("the noise has mean 0, deviation 1 and the stated correlation inside a day", () => {
  for (const cluster of [{ size: 1, rho: 0 }, { size: 5, rho: 0.5 }]) {
    const e = m.noise(mulberry32(1), 400_000, cluster), mean = e.reduce((a, b) => a + b, 0) / e.length, sd = Math.sqrt(e.reduce((a, b) => a + (b - mean) ** 2, 0) / e.length);
    let pair = 0, n = 0; for (let i = 0; i + 4 < e.length; i += 5) for (let a = 0; a < 5; a += 1) for (let b = a + 1; b < 5; b += 1) { pair += e[i + a] * e[i + b]; n += 1; }
    assert.ok(Math.abs(mean) < 0.01 && Math.abs(sd - 1) < 0.04, `${mean} ${sd}`); assert.ok(Math.abs(pair / n - cluster.rho) < 0.03, `${pair / n}`);
  }
});

test("each statistic is the one described", () => {
  const seen = []; m.walk([1, -2, -1, 3], 0.2, (i, s) => { seen.push(s); });
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} ${b}`);
  near(seen[0].CUSUM, 0); near(seen[1].CUSUM, 2.1); near(seen[2].CUSUM, 3.2); near(seen[3].CUSUM, 0.3);
  near(seen[2].FROM_START, 2.3); near(seen[2].DRAWDOWN, 3); near(seen[3].DRAWDOWN, 0); near(seen[2].LOSS, 2); assert.equal(seen[3].WINDOW50, -Infinity);
  let last; m.walk(Array.from({ length: 60 }, (_, i) => (i < 10 ? 5 : -1)), 0.2, (i, s) => { last = s; }); near(last.WINDOW50, 1);
  const r = Array.from(m.noise(mulberry32(3), 400, { size: 1, rho: 0 })); m.walk(r, 0.1, (i, s) => { if (i >= 49) near(s.WINDOW50, -r.slice(i - 49, i + 1).reduce((a, b) => a + b, 0) / 50); });
});

test("limits hold their false alarm rate on fresh numbers, and a failed strategy is stopped sooner than a working one", () => {
  const cluster = { size: 1, rho: 0 }, limit = m.limits(0.2, cluster, 1_500, 5), good = m.judge(0.2, cluster, limit, 0, 1, 1_500, 6), bad = m.judge(0.2, cluster, limit, 0, -1, 1_500, 7);
  for (const k of m.RULES) { assert.ok(good[k].within1000 > 0.06 && good[k].within1000 < 0.14, `${k} ${good[k].within1000}`); assert.ok(bad[k].within300 > good[k].within300 + 0.3, k); }
  assert.ok(Math.abs(m.FIXED.DRAWDOWN_8PCT - 10.6667) < 1e-3 && Math.abs(m.FIXED.LOSS_15PCT - 20) < 1e-9);
});
