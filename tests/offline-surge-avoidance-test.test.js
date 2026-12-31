"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const m = require("../scripts/offline-surge-avoidance-test.js");
const { mulberry32 } = require("../scripts/lib/preregisteredStudyStats.js");
const { FROM, MIN } = m, DAY = 864e5, HOUR = 36e5, T0 = FROM + DAY, limits = { from: FROM, to: m.TO };
const bar = (i, c, o = c) => [T0 + i * MIN, o, c], calm = Array.from({ length: 10 }, (_, i) => bar(i, 100));

test("the window lies before the one the idea came from, with two equal halves", () => {
  assert.equal(new Date(m.TO).toISOString(), "2026-07-20T00:00:00.000Z"); assert.equal(m.HALF - FROM, m.TO - m.HALF);
  assert.ok(Date.parse("2026-08-03T00:00:00Z") - m.TO === 14 * DAY);
});

test("a surge is 3 percent above the lowest close of ten unbroken minutes", () => {
  assert.equal(m.surged([...calm, bar(10, 103)], 10), true); assert.equal(m.surged([...calm, bar(10, 102.9)], 10), false);
  assert.equal(m.surged([...calm.slice(0, 5), ...calm.slice(6), bar(10, 110)], 9), false, "too few minutes");
  assert.equal(m.surged([bar(-1, 100), ...calm.slice(0, 5), ...calm.slice(6), bar(10, 110)], 10), false, "a missing minute");
});

test("both buys and the shared sale are the registered ones, and the next event waits until this one is over", () => {
  const after = Array.from({ length: 20 }, (_, i) => bar(11 + i, 90 + i, 200 + i)), [e, ...more] = m.events([...calm, bar(10, 103), ...after], limits);
  // Fill minute 11, completed minutes 12..23, sale at the open of minute 24.
  assert.ok(Math.abs(e.now - (213 / 200 - 1)) < 1e-12); assert.ok(Math.abs(e.later - (213 / 201 - 1)) < 1e-12); assert.equal(e.complete, true);
  assert.ok(more.every((x) => x.at > T0 + 23 * MIN));
  const [gap] = m.events([...calm, bar(10, 103), bar(13, 104, 102)], limits);
  assert.ok(Math.abs(gap.now - (104 / 103 - 1)) < 1e-12, "no trade in the next minute: the surge close"); assert.equal(gap.complete, false);
  const [alone] = m.events([...calm, bar(10, 103)], limits); assert.equal(alone.now, 0); assert.equal(alone.later, null);
  assert.deepEqual(m.events([...calm, bar(10, 103)], { from: T0 + DAY, to: m.TO }), [], "outside the window");
});

test("the verdict needs enough events, both buys and both halves below zero", () => {
  const rand = mulberry32(5), list = (now, later = now, halfB = now) => Array.from({ length: 1400 }, (_, i) => { const at = FROM + (i % 56) * DAY + i, noise = (rand() - 0.5) * 0.01; return { at, now: (at < m.HALF ? now : halfB) + noise, later: later + noise, complete: true }; });
  assert.equal(m.judge(list(-0.002)).verdict, "AVOIDANCE_SUPPORTED");
  assert.equal(m.judge(list(0)).verdict, "NOT_SUPPORTED"); assert.equal(m.judge(list(0.002)).verdict, "NOT_SUPPORTED");
  assert.equal(m.judge(list(-0.002, 0.001)).verdict, "NOT_SUPPORTED", "only the next open loses: the price side, not a drift");
  assert.equal(m.judge(list(-0.006, -0.002, 0.001)).verdict, "NOT_SUPPORTED", "one half only");
  assert.equal(m.judge(list(-0.002).slice(0, 999)).verdict, "INSUFFICIENT");
});

test("no event is lost by fetching only the hours the prescreen keeps", () => {
  const rand = mulberry32(9), full = []; let c = 100, burst = 0;
  for (let i = 0; i < 30 * 1440; i += 1) { if (burst === 0 && rand() < 0.003) burst = 12; c *= 1 + (burst > 0 ? rand() * 0.012 : (rand() - 0.5) * 0.0006); if (burst > 0) burst -= 1; else c += (100 - c) * 0.004; if (rand() > 0.03) full.push(bar(i, c, c * (1 + (rand() - 0.5) * 0.001))); }
  const hours = new Map(); for (const [t, o, x] of full) { const s = Math.floor(t / HOUR) * HOUR, v = hours.get(s) ?? [s, 0, Infinity]; v[1] = Math.max(v[1], o, x); v[2] = Math.min(v[2], o, x); hours.set(s, v); }
  const spans = m.neededSpans([...hours.values()]), inner = { from: T0 + 2 * HOUR, to: T0 + 29 * DAY }, all = m.events(full, inner), parts = spans.flatMap(([a, b]) => m.events(full.filter(([t]) => t >= a && t < b), inner));
  assert.ok(all.length > 30 && spans.reduce((n, [a, b]) => n + b - a, 0) < 29 * DAY, `${all.length} events, some hours left out`); assert.deepEqual(parts, all);
});

test("a file the fetch would not write is refused, and the evaluation reads only the listed markets", (t) => {
  const ok = { hours: 5, spans: [[bar(0, 1), bar(2, 1)]] };
  assert.equal(m.checked("X", ok), ok);
  for (const [value, code] of [[null, /SHAPE/], [{ hours: 0, spans: ok.spans }, /SHAPE/], [{ hours: 5, spans: [[]] }, /EMPTY_SPAN/], [{ hours: 5, spans: [[bar(1, 1), bar(1, 1)]] }, /ORDER/], [{ hours: 5, spans: [[bar(1, 0)]] }, /PRICE/], [{ hours: 5, spans: [[[m.TO + HOUR, 1, 1]]] }, /OUTSIDE/]]) assert.throws(() => m.checked("X", value), code);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-surge-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "markets.json"), JSON.stringify(["KRW-X"])); fs.writeFileSync(path.join(dir, "KRW-X.json"), JSON.stringify({ hours: 5, spans: [[...calm, bar(10, 103), bar(11, 102)]] })); fs.writeFileSync(path.join(dir, "KRW-Y.json"), "broken");
  const r = m.evaluate(dir); assert.equal(r.now.events, 1); assert.equal(r.verdict, "INSUFFICIENT"); assert.equal(r.marketsWithEvents, 1);
});
