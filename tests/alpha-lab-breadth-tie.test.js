"use strict";
// The registration counts an equal drawdown against the filter (early rule 2, condition 5). All numbers here are invented.
const test = require("node:test"), assert = require("node:assert/strict");
const { LOOKS, countSwitches, drawSchedule, evaluateLook } = require("../scripts/alpha-lab/breadth-look.js");
const { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");
const at = (t, name) => t.mock.timers.enable({ apis: ["Date"], now: Date.parse(LOOKS[name].runAt) });
const day = (dailyReturn, invested) => ({ available: true, invested, dailyReturn });

test("a filter that sat through the whole fall has the same drawdown as the basket and fails, whatever the last digits say", (t) => {
  at(t, "L30"); const rand = mulberry32(1), outcomes = {};
  for (let i = 0; i < 500; i += 1) {
    // Rising days, some in cash; then a fall of more than 10 percent that both hold; then rising days again.
    const days = Array.from({ length: 30 }, (_, d) => (d >= 12 && d < 18 ? day(-0.03 - rand() * 0.02, true) : day(0.004 + rand() * 0.001, d === 11 || rand() < 0.7)));
    const { outcome } = evaluateLook(days, "L30"); outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  }
  assert.deepEqual(outcomes, { FAIL_EARLY: 500 });
});

test("a drawdown that is really smaller still continues, and one that is larger still fails", (t) => {
  at(t, "L30"); const fall = (held) => evaluateLook(Array.from({ length: 30 }, (_, d) => (d >= 12 && d < 18 ? day(-0.04, held(d)) : day(0.005, true))), "L30").outcome;
  assert.equal(fall(() => true), "FAIL_EARLY"); assert.equal(fall((d) => d < 17), "CONTINUE"); assert.equal(fall(() => false), "CONTINUE");
  const tiny = (extra) => evaluateLook(Array.from({ length: 30 }, (_, d) => day(d === 12 ? -0.0015 - extra : d > 12 && d < 18 ? -0.04 : 0.005, d > 12)), "L30").outcome; // entering costs 0.0015 itself
  assert.equal(tiny(1e-9), "CONTINUE", "a difference of one in a billion is a difference"); assert.equal(tiny(0), "FAIL_EARLY"); assert.equal(tiny(-1e-9), "FAIL_EARLY");
  const late = Array.from({ length: 30 }, (_, d) => day(d >= 12 && d < 18 ? -0.04 : 0.005, d >= 12)); assert.equal(evaluateLook(late, "L30").outcome, "FAIL_EARLY", "the entry cost makes it larger");
});

test("a random schedule with the same drawdown is not a win for the filter", (t) => {
  at(t, "L90"); const rand = mulberry32(2), days = Array.from({ length: 90 }, (_, d) => day(d >= 50 && d < 53 ? -0.13 - rand() * 0.01 : 0.004 + rand() * 0.001, d % 18 >= 6));
  assert.ok(days.slice(49, 54).every((d) => d.invested));
  // One fall of three days. A schedule that holds all of it has the filter's drawdown, or a larger one when it also pays for entering on its first day or leaving on the day after.
  const mask = days.map((d) => d.invested), memo = new Map(); let larger = 0, same = 0;
  const raw = registeredDraw(20261206);
  for (let i = 0; i < 10_000; i += 1) { const s = drawSchedule(days.map(() => true), mask.filter(Boolean).length, countSwitches(mask), raw, memo); if (!s[50] || !s[51] || !s[52]) continue; if (s[49] && s[53]) same += 1; else larger += 1; }
  assert.ok(same > 1_000 && larger > 100, `${same} ${larger}`); assert.equal(evaluateLook(days, "L90").metrics.placeboWins, larger);
});

/** mulberry32 as 32-bit draws, the form the registration names. */
function registeredDraw(seed) {
  let state = seed | 0;
  return () => { state = (state + 0x6d2b79f5) | 0; let v = Math.imul(state ^ (state >>> 15), 1 | state); v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v; return (v ^ (v >>> 14)) >>> 0; };
}
