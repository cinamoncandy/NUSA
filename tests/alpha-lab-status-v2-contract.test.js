"use strict";
// The v2 phone/server contract validator against synthetic contract examples
// plus hand-made hostile variants. No production registry, research schedule,
// hypothesis, universe, or market input is read by this test.
const test = require("node:test");
const assert = require("node:assert/strict");
const { validateAlphaLabStatusSnapshotV2 } = require("../dist/packages/contracts/src/alphaLabStatusV2.js");
const { validateAlphaLabStatusSnapshot } = require("../dist/packages/contracts/src/alphaLabStatus.js");

const IDS = ["SYNTHETIC_ALPHA_A", "SYNTHETIC_ALPHA_B", "SYNTHETIC_ALPHA_C"];
const EVALUATION_POINTS = [
  { pointIndex: 1, evaluationDay: "2026-12-25", minimumOkDays: 20, windowFromDay: "2026-12-06", lowSample: true },
  { pointIndex: 2, evaluationDay: "2027-01-14", minimumOkDays: 40, windowFromDay: "2026-12-06", lowSample: false },
];

function syntheticSnapshot({ days = 3, today = "2026-12-09", runEvent, verified = true } = {}) {
  const interruption = runEvent ? {
    sinceDay: today,
    reasonCode: runEvent.reasonCode || "RUN_FAILED",
    runId: runEvent.runId,
  } : null;
  const recording = days === 0
    ? { status: "NOT_STARTED", lastGoodObservationDay: null, okDays: 0, noDataDays: 0, interruption: null }
    : interruption
      ? { status: "INTERRUPTED", lastGoodObservationDay: "2026-12-08", okDays: days, noDataDays: 0, interruption }
      : { status: "RECORDING", lastGoodObservationDay: "2026-12-08", okDays: days, noDataDays: 0, interruption: null };
  const evaluation = verified ? {
    points: EVALUATION_POINTS.map((point) => {
      if (today < point.evaluationDay) return { ...point, status: "NOT_DUE" };
      if (days < point.minimumOkDays) return { ...point, status: "WITHHELD", reasonCode: "TOO_FEW_DAYS" };
      return {
        ...point,
        status: "PUBLISHED",
        result: {
          fromDay: point.windowFromDay,
          toDay: point.evaluationDay,
          okDays: point.minimumOkDays,
          strategyNetReturn: 0.1,
          benchmarkReturn: 0.05,
          excessReturn: 0.05,
        },
      };
    }),
  } : { status: "WITHHELD", reasonCode: "SCHEDULE_UNVERIFIED", points: [] };
  return {
    schemaVersion: 2,
    hypotheses: IDS.map((id) => ({
      id,
      shortNameKo: `합성 가설 ${id.slice(-1)}`,
      research: { state: "REGISTERED", nextLookDate: "2027-01-14", lastVerdictCode: null },
      recording,
      evaluation,
      review: null,
    })),
  };
}
const clone = (v) => JSON.parse(JSON.stringify(v));
const rejects = (value, label) => assert.throws(() => validateAlphaLabStatusSnapshotV2(value), (e) => /^ALPHA_LAB_STATUS/.test(e.message), label);

test("accepts synthetic v2 contract examples for not-due, withheld, interrupted, and published states", () => {
  const notDue = validateAlphaLabStatusSnapshotV2(syntheticSnapshot());
  assert.deepEqual(notDue.hypotheses.map((h) => h.id), IDS);
  assert.ok(notDue.hypotheses.every((h) => h.evaluation.points.every((p) => p.status === "NOT_DUE") && h.recording.status === "RECORDING"));
  const unverified = validateAlphaLabStatusSnapshotV2(syntheticSnapshot({ verified: false }));
  assert.ok(unverified.hypotheses.every((h) => h.evaluation.status === "WITHHELD" && h.evaluation.reasonCode === "SCHEDULE_UNVERIFIED" && h.evaluation.points.length === 0));
  const interrupted = validateAlphaLabStatusSnapshotV2(syntheticSnapshot({ runEvent: { runId: 9, conclusion: "failure", createdAtUtc: "2026-12-09T00:45:00Z", reasonCode: "RUN_FAILED" } }));
  assert.ok(interrupted.hypotheses.every((h) => h.recording.status === "INTERRUPTED" && h.recording.interruption.runId === 9));
  const published = validateAlphaLabStatusSnapshotV2(syntheticSnapshot({ days: 20, today: "2026-12-26" }));
  for (const h of published.hypotheses) {
    const [first, second] = h.evaluation.points;
    assert.equal(first.status, "PUBLISHED", "the 20-day point is due and published");
    assert.equal(first.result.fromDay, "2026-12-06"); assert.equal(first.result.toDay, "2026-12-25");
    assert.equal(second.status, "NOT_DUE");
  }
  assert.equal(Object.isFrozen(published), true);
});

test("the v2 contract does not weaken v1 and v1 still rejects a v2 snapshot", () => {
  assert.throws(() => validateAlphaLabStatusSnapshot(syntheticSnapshot()));
  assert.throws(() => validateAlphaLabStatusSnapshotV2({ schemaVersion: 1, hypotheses: [] }));
});

test("rejects extra, missing and wrongly typed fields at every level", () => {
  const base = syntheticSnapshot();
  for (const mutate of [
    (s) => { s.extra = 1; }, (s) => { delete s.hypotheses; }, (s) => { s.schemaVersion = 3; }, (s) => { s.hypotheses[0].extra = 1; },
    (s) => { delete s.hypotheses[0].review; }, (s) => { s.hypotheses[0].research.extra = 1; }, (s) => { s.hypotheses[0].recording.extra = 1; },
    (s) => { s.hypotheses[0].recording.okDays = -1; }, (s) => { s.hypotheses[0].recording.okDays = 1.5; }, (s) => { s.hypotheses[0].recording.status = "OK"; },
    (s) => { s.hypotheses[0].recording.lastGoodObservationDay = "2026-02-30"; }, (s) => { s.hypotheses[0].evaluation.extra = 1; },
    (s) => { s.hypotheses[0].evaluation.points = []; }, (s) => { s.hypotheses[0].evaluation.points[0].extra = 1; },
    (s) => { s.hypotheses[0].evaluation.points[0].pointIndex = 2; }, (s) => { s.hypotheses[0].evaluation.points[0].lowSample = "yes"; },
    (s) => { s.hypotheses[0].research.state = "LIVE"; }, (s) => { s.hypotheses.push(clone(s.hypotheses[0])); }, (s) => { s.hypotheses[0].id = "bad id"; },
  ]) { const s = clone(base); mutate(s); rejects(s, mutate.toString()); }
});

test("no return key may appear outside a PUBLISHED result: NOT_DUE, WITHHELD, research, recording and top level all refuse it", () => {
  const notDue = syntheticSnapshot();
  for (const key of ["strategyNetReturn", "benchmarkReturn", "excessReturn"]) {
    const a = clone(notDue); a.hypotheses[0].evaluation.points[0][key] = 0.1; rejects(a, "NOT_DUE point " + key);
    const b = clone(notDue); b.hypotheses[0].research[key] = 0.1; rejects(b, "research " + key);
    const c = clone(notDue); c.hypotheses[0].recording[key] = 0.1; rejects(c, "recording " + key);
    const d = clone(notDue); d[key] = 0.1; rejects(d, "top level " + key);
  }
  const withheld = clone(notDue); const point = withheld.hypotheses[0].evaluation.points[0];
  point.status = "WITHHELD"; point.reasonCode = "TOO_FEW_DAYS"; assert.ok(validateAlphaLabStatusSnapshotV2(withheld), "positive control");
  point.result = { fromDay: point.windowFromDay, toDay: point.evaluationDay, okDays: 20, strategyNetReturn: 0, benchmarkReturn: 0, excessReturn: 0 }; rejects(withheld, "result under WITHHELD");
  const union = syntheticSnapshot({ verified: false }); union.hypotheses[0].evaluation.strategyNetReturn = 0.1; rejects(union, "return key in the schedule-unverified union");
  const unionPoints = syntheticSnapshot({ verified: false }); unionPoints.hypotheses[0].evaluation.points = [clone(notDue.hypotheses[0].evaluation.points[0])]; rejects(unionPoints, "points in the unverified union");
});

test("PUBLISHED results: same window, the difference identity, the value range and the ordering rules", () => {
  const base = syntheticSnapshot({ days: 20, today: "2026-12-26" });
  const bad = (mutate, label) => { const s = clone(base); mutate(s.hypotheses[0].evaluation.points[0].result, s.hypotheses[0]); rejects(s, label); };
  bad((r) => { r.excessReturn += 0.01; }, "difference identity");
  bad((r) => { r.strategyNetReturn = -1.5; r.excessReturn = r.strategyNetReturn - r.benchmarkReturn; }, "below -1");
  bad((r) => { r.strategyNetReturn = 101; r.excessReturn = 101 - r.benchmarkReturn; }, "above 100");
  bad((r) => { r.toDay = "2026-12-26"; }, "window end must equal the evaluation day");
  bad((r) => { r.fromDay = "2026-12-07"; }, "window start must equal the window start");
  bad((r) => { r.strategyNetReturn = null; }, "null figure");
  bad((r) => { r.okDays = 0; }, "okDays");
  bad((r) => { delete r.benchmarkReturn; }, "missing figure");
  const reorder = clone(base); reorder.hypotheses[0].evaluation.points[0].status = "NOT_DUE"; delete reorder.hypotheses[0].evaluation.points[0].result;
  const second = reorder.hypotheses[0].evaluation.points[1];
  second.status = "PUBLISHED"; second.result = { fromDay: second.windowFromDay, toDay: second.evaluationDay, okDays: 40, strategyNetReturn: 0.1, benchmarkReturn: 0.05, excessReturn: 0.05 };
  rejects(reorder, "a later point cannot be PUBLISHED while an earlier one is NOT_DUE");
  const days = clone(base); days.hypotheses[0].evaluation.points[1].evaluationDay = days.hypotheses[0].evaluation.points[0].evaluationDay; rejects(days, "evaluationDay must increase");
});

test("recording consistency: INTERRUPTED needs its interruption, no other status may carry one, STALE is not a failure", () => {
  const interrupted = syntheticSnapshot({ runEvent: { runId: 9, conclusion: "failure", createdAtUtc: "2026-12-09T00:45:00Z", reasonCode: "RUN_FAILED" } });
  const noInterruption = clone(interrupted); noInterruption.hypotheses[0].recording.interruption = null; rejects(noInterruption, "INTERRUPTED without interruption");
  const stale = clone(interrupted); stale.hypotheses[0].recording.status = "STALE"; rejects(stale, "STALE with an interruption");
  const badRun = clone(interrupted); badRun.hypotheses[0].recording.interruption.runId = 0; rejects(badRun, "runId must be positive");
  const url = clone(interrupted); url.hypotheses[0].recording.interruption.runId = "https://evil.example/run"; rejects(url, "runId is a number, never a link");
  const code = clone(interrupted); code.hypotheses[0].recording.interruption.reasonCode = "free text"; rejects(code, "closed reason list");
  const notStarted = syntheticSnapshot({ days: 0 });
  assert.ok(validateAlphaLabStatusSnapshotV2(notStarted).hypotheses.every((h) => h.recording.status === "NOT_STARTED"));
  const lie = clone(notStarted); lie.hypotheses[0].recording.okDays = 3; rejects(lie, "NOT_STARTED with observations");
  const recording = clone(syntheticSnapshot()); recording.hypotheses[0].recording.lastGoodObservationDay = null; rejects(recording, "RECORDING without a last good day");
});

test("review: exact shape, the tip rule and no unscoped claim", () => {
  const review = { reviewedThroughDay: "2026-12-20", recordTipSha256: "d".repeat(64), observationCount: 15, verdictCode: "NEEDS_MORE_DATA", coversThroughDay: "2026-12-20", observationsSinceReview: 9, currentTipMatches: true };
  const withReview = (r) => { const s = syntheticSnapshot(); s.hypotheses[0].review = r; return s; };
  assert.deepEqual(validateAlphaLabStatusSnapshotV2(withReview(review)).hypotheses[0].review, review);
  assert.equal(validateAlphaLabStatusSnapshotV2(withReview({ ...review, currentTipMatches: false, coversThroughDay: null })).hypotheses[0].review.coversThroughDay, null);
  for (const [label, r] of Object.entries({
    "tip changed but still covers": { ...review, currentTipMatches: false },
    "tip matches but covers nothing": { ...review, coversThroughDay: null },
    "covers another day": { ...review, coversThroughDay: "2026-12-19" },
    "bad hash": { ...review, recordTipSha256: "xyz" }, "bad verdict": { ...review, verdictCode: "APPROVED" }, "zero observations": { ...review, observationCount: 0 },
    "extra field": { ...review, reviewer: "x" }, "missing field": (({ currentTipMatches, ...rest }) => rest)(review),
  })) rejects(withReview(r), label);
});

test("returns a deeply frozen copy and accepts an empty hypothesis list", () => {
  const snapshot = validateAlphaLabStatusSnapshotV2(syntheticSnapshot());
  assert.throws(() => { "use strict"; snapshot.hypotheses[0].research.state = "RETIRED"; });
  assert.throws(() => { "use strict"; snapshot.hypotheses[0].evaluation.points[0].status = "PUBLISHED"; });
  assert.deepEqual(validateAlphaLabStatusSnapshotV2({ schemaVersion: 2, hypotheses: [] }).hypotheses, []);
});

// ---- review hardening (independent review of #3401) ----
test("rules that had no test of their own: finite figures, point count, the union's reason, minimumOkDays and the window order", () => {
  const base = syntheticSnapshot({ days: 20, today: "2026-12-26" });
  const bad = (mutate, label) => { const s = clone(base); mutate(s.hypotheses[0]); rejects(s, label); };
  // JSON cannot carry NaN or Infinity, so they arrive as null; a hostile non-JSON caller is covered by the snapshot test below.
  bad((h) => { h.evaluation.points[0].result.strategyNetReturn = null; }, "null figure");
  bad((h) => {
    const days = ["2026-12-25", "2027-01-14", "2027-02-03", "2027-02-23", "2027-03-15"];
    h.evaluation.points = days.map((day, index) => ({ pointIndex: index + 1, evaluationDay: day, minimumOkDays: 20 * (index + 1), windowFromDay: "2026-12-06", lowSample: index === 0, status: "NOT_DUE" }));
  }, "five points, otherwise valid and in order");
  bad((h) => { h.evaluation.points[0].minimumOkDays = 0; }, "minimumOkDays 0");
  bad((h) => { h.evaluation.points[1].windowFromDay = "2027-02-01"; }, "window after the evaluation day");
  const union = syntheticSnapshot({ verified: false }); union.hypotheses[0].evaluation.reasonCode = "TOO_FEW_DAYS"; rejects(union, "union with another reason");
  const figures = clone(base); const result = figures.hypotheses[0].evaluation.points[0].result;
  for (const bogus of [Number.NaN, Infinity, -Infinity]) { const s = clone(figures); const r = s.hypotheses[0].evaluation.points[0].result; r.strategyNetReturn = bogus; r.excessReturn = bogus; rejects(s, "non-JSON figure " + bogus); }
  assert.ok(result);
});

test("hostile non-JSON input is read once and refused with a fixed code: getters, proxies, sparse arrays, cycles, depth, extra array properties", () => {
  const good = syntheticSnapshot();
  // A getter that changes its answer cannot slip a bad value past the checks: the value is snapshotted first.
  const flip = clone(good); let reads = 0;
  Object.defineProperty(flip.hypotheses[0].recording, "okDays", { enumerable: true, get() { reads += 1; return reads <= 2 ? 1 : -5; } });
  const accepted = (() => { try { return validateAlphaLabStatusSnapshotV2(flip); } catch { return null; } })();
  assert.ok(accepted === null || accepted.hypotheses[0].recording.okDays >= 0, "never an accepted -5");
  const sparse = clone(good); sparse.hypotheses.length = sparse.hypotheses.length + 2; rejects(sparse, "sparse hypotheses");
  const sparsePoints = clone(good); sparsePoints.hypotheses[0].evaluation.points.length = 4; rejects(sparsePoints, "sparse points");
  const cyclic = clone(good); cyclic.self = cyclic; rejects(cyclic, "cyclic");
  let deep = {}; const root = deep; for (let i = 0; i < 50_000; i += 1) { deep.n = {}; deep = deep.n; }
  rejects({ schemaVersion: 2, hypotheses: [], deep: root }, "deep nesting");
  rejects(new Proxy({}, { ownKeys() { throw new Error("hostile"); }, get() { throw new Error("hostile"); } }), "throwing proxy");
  for (const nonData of [undefined, () => 1, Symbol("x"), 10n]) rejects(nonData, "non-data input " + String(typeof nonData));
  const extraProp = clone(good); extraProp.hypotheses.foo = 1; extraProp.hypotheses[0].evaluation.points.strategyNetReturn = 1;
  assert.deepEqual(validateAlphaLabStatusSnapshotV2(extraProp), validateAlphaLabStatusSnapshotV2(good), "properties on arrays never reach the output");
});
