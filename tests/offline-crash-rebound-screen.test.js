"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const m = require("../scripts/offline-crash-rebound-screen.js");
const T0 = Date.parse("2026-08-10T00:00:00Z"), MIN = 60_000, bar = (i, c, o = c) => [T0 + i * MIN, o, c], R1 = m.SETTINGS[0];
const limits = { from: T0, to: T0 + 864e5 }, crash = [100, 100, 100, 100, 96.9, 96.5, 96.8].map((c, i) => bar(i, c));

test("a crash is measured from the highest close of the unbroken minutes before it", () => {
  assert.equal(m.crashedAt(crash, 4, R1), true);
  assert.equal(m.crashedAt([100, 100, 100, 100, 97.01].map((c, i) => bar(i, c)), 4, R1), false);
  assert.equal(m.crashedAt([bar(0, 100), bar(1, 100), bar(2, 100), bar(3, 100), bar(5, 90)], 4, R1), false, "a missing minute");
});

test("bought at the open after the first rising close, sold at the first open from 30 minutes on", () => {
  assert.equal(m.confirmAfter(crash, 4), 6);
  const after = Array.from({ length: 40 }, (_, k) => bar(7 + k, 97 + k * 0.1, 97 + k * 0.1 - 0.05));
  const [t, ...rest] = m.simulate([...crash, ...after], R1, limits);
  assert.equal(rest.length, 0); assert.equal(t.at, T0 + 7 * MIN); assert.equal(t.why, "TIME");
  assert.ok(Math.abs(t.gross - (after[30][1] / after[0][1] - 1)) < 1e-12, "minute 37 is the first at or after the entry plus 30");
  const [cut] = m.simulate([...crash, ...after.slice(0, 10)], R1, limits);
  assert.equal(cut.why, "DATA_END"); assert.ok(Math.abs(cut.gross - (after[9][2] / after[0][1] - 1)) < 1e-12);
});

test("no rise within five unbroken minutes means no trade", () => {
  assert.equal(m.confirmAfter([...crash.slice(0, 5), ...[96, 95, 94, 93, 92, 95].map((c, k) => bar(5 + k, c))], 4), -1);
  assert.equal(m.confirmAfter([...crash.slice(0, 5), bar(6, 98)], 4), -1, "a gap before the rise");
});

test("the verdict needs both halves, the stress cost and the shared p bar; other data is refused", () => {
  const ok = { trades: 100, halfAGrossBp: 31, halfBGrossBp: 31, breakEvenRoundTripBp: 51, pBase: 0.006 };
  assert.equal(m.verdictOf(ok), "CANDIDATE_FOR_FORWARD");
  assert.equal(m.verdictOf({ ...ok, trades: 99 }), "INSUFFICIENT");
  for (const bad of [{ halfAGrossBp: 30 }, { halfBGrossBp: 30 }, { breakEvenRoundTripBp: 50 }, { pBase: 0.00625 }]) assert.equal(m.verdictOf({ ...ok, ...bad }), "NO_EDGE_AFTER_COST");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crash-"));
  fs.writeFileSync(path.join(dir, "markets.json"), '["KRW-X"]'); fs.writeFileSync(path.join(dir, "KRW-X.json"), JSON.stringify({ hours: 1, spans: [crash] }));
  assert.throws(() => m.evaluate(dir), /DATA_NOT_REGISTERED/);
  fs.rmSync(dir, { recursive: true });
});
