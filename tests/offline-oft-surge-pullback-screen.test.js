"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), path = require("node:path");
const m = require("../scripts/offline-oft-surge-pullback-screen.js");
const { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");
const { evaluatePaperSurgePullbackCandidate } = require(path.join(__dirname, "..", "dist/apps/cloud/src/paperSurgePullbackContract.js"));
const T0 = Date.parse("2026-08-10T00:00:00Z"), bar = (i, c, o = c) => [T0 + i * m.MIN, o, c];
const P1 = m.SETTINGS[0], shape = [100, 100, 100, 100, 104, 103, 102.5, 102.8, 103.2];

test("the entry rule is the canonical OFT rule on random minutes, gaps included", () => {
  const rand = mulberry32(7); let buys = 0;
  for (let n = 0; n < 6000; n += 1) {
    const s = m.SETTINGS[n % 4], bars = []; let c = 100, at = 0;
    for (let i = 0; i < s.surgeBars + 9; i += 1) { at += rand() < 0.01 ? 2 : 1; c *= 1 + (i < s.surgeBars + 1 ? rand() * 0.03 - 0.005 : rand() * 0.02 - 0.01); bars.push(bar(at, c)); }
    const now = bars.at(-1)[0] + m.MIN;
    const spec = { candidateId: "x", familyId: "surge-pullback-buy", specificationHash: "a".repeat(64), costModelVersion: "v", parameters: { surgeBars: s.surgeBars, minSurgeRate: s.minSurge, minRetraceRate: m.RETRACE[0], maxRetraceRate: m.RETRACE[1], maxSpreadBps: 10, maxSlippageBps: 10 } };
    const r = evaluatePaperSurgePullbackCandidate({ spec, market: "KRW-X", now, positionContext: { status: "FLAT" }, bars: bars.map(([t, , close]) => ({ minuteStartAt: t, closeAvailableAt: t + m.MIN, close })) });
    const mine = m.entryAt(bars, bars.length - 1, s);
    assert.equal(mine != null, r.action === "BUY", `${n} ${r.reason}`);
    if (mine) { buys += 1; assert.equal(mine.support, r.surgePullbackSignalEvidence.support); }
  }
  assert.ok(buys > 100, `the comparison saw real signals (${buys})`);
});

test("entry at the next open, the fill minute is not judged, exits sell at the open after the decision", () => {
  const limits = { from: T0, to: T0 + 864e5 }, run = (after, target = 110) => m.simulate([...shape.map((c, i) => bar(i, c)), ...after.map(([o, c], i) => bar(9 + i, c, o))], P1, () => target, limits).trades;
  const [stop] = run([[103.3, 90], [103, 102.4], [101, 101]]);
  assert.equal(stop.why, "STOP"); assert.ok(Math.abs(stop.gross - (101 / 103.3 - 1)) < 1e-12, "the low close of the fill minute is ignored");
  const [target] = run([[103.3, 103], [103, 111], [109, 109]]);
  assert.equal(target.why, "TARGET"); assert.ok(Math.abs(target.gross - (109 / 103.3 - 1)) < 1e-12);
  const [time] = run(Array.from({ length: 20 }, () => [103.3, 103.3]));
  assert.deepEqual([time.why, time.minutes], ["TIME", 13]);
  assert.equal(run([[103.3, 103]], null).length, 0, "no risk to price, no trade");
});

test("the hourly prescreen keeps every hour a surge can touch", () => {
  const H = 3_600_000;
  assert.deepEqual(m.neededSpans([[0, 100, 99], [H, 102.5, 101], [2 * H, 102.6, 102.5]]), [[0, 3 * H]], "across an hour boundary");
  assert.deepEqual(m.neededSpans([[0, 100, 99], [H, 100, 99]]), []);
});

test("verdict needs trades, both halves and the corrected p", () => {
  const ok = { trades: 100, halfAGrossBp: 31, halfBGrossBp: 31, pBase: 0.01 };
  assert.equal(m.verdictOf(ok), "CANDIDATE_FOR_FORWARD");
  assert.equal(m.verdictOf({ ...ok, trades: 99 }), "INSUFFICIENT");
  for (const bad of [{ halfAGrossBp: 30 }, { halfBGrossBp: 29 }, { pBase: 0.0125 }]) assert.equal(m.verdictOf({ ...ok, ...bad }), "NO_EDGE_AFTER_COST");
  const at = (d, g) => ({ at: T0 + d * 864e5, gross: g });
  assert.ok(m.dayBootstrapP(Array.from({ length: 20 }, (_, d) => at(d, 0.01)), 30, { rounds: 500 }) < 0.01);
  assert.ok(m.dayBootstrapP(Array.from({ length: 20 }, (_, d) => at(d, 0.001)), 30, { rounds: 500 }) > 0.99);
});

test("the five best days can be taken out, and that never changes the verdict", () => {
  const rows = Array.from({ length: 10 }, (_, d) => ({ at: T0 + d * 864e5, gross: d < 5 ? 0.1 : 0 }));
  assert.ok(Math.abs(m.withoutBestDays(rows, 30) - -0.003) < 1e-12);
  assert.equal(m.withoutBestDays(rows.slice(0, 5), 30), null);
  assert.doesNotMatch(m.verdictOf.toString(), /Best5/);
});
