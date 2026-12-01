"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { serializeStatusV2 } = require("../scripts/alpha-lab/status-export-v2");
const point = (status) => ({pointIndex: 1, evaluationDay: "2026-12-27", minimumOkDays: 20, windowFromDay: "2026-12-06", lowSample: true, status});
const snapshot = (entry) => ({schemaVersion: 2, hypotheses: [{id: "h", shortNameKo: "가설",
  research: {state: "REGISTERED", nextLookDate: "2026-12-29", lastVerdictCode: null},
  recording: {status: "UNKNOWN", lastGoodObservationDay: null, okDays: 0, noDataDays: 0, interruption: null},
  evaluation: {points: [entry]}, review: null}]});

test("withheld and future points cannot serialize returns", () => {
  for (const status of ["NOT_DUE", "WITHHELD"]) {
    assert.throws(() => serializeStatusV2(snapshot({...point(status), result: {strategyNetReturn: 0.1}})));
  }
});

test("unrelated fields cannot carry returns", () => {
  assert.throws(() => serializeStatusV2({...snapshot(point("NOT_DUE")), strategyNetReturn: 0.1}),
    /ALPHA_LAB_STATUS_V2_INVALID/);
});

test("future point serializes without result", () => {
  assert.equal(JSON.parse(serializeStatusV2(snapshot(point("NOT_DUE")))).hypotheses[0].evaluation.points[0].status, "NOT_DUE");
});

test("schedule verifies exact canonical bytes, hash and cohort dates", () => {
  const { canonical, parseSchedule } = require("../scripts/alpha-lab/status-export-v2");
  const { HYPOTHESES } = require("../scripts/alpha-lab/cohort1");
  const crypto = require("node:crypto");
  const schedule = { cohort: "alpha-lab-cohort-1", schemaVersion: 1, windowFromDay: "2026-12-06",
    hypotheses: Object.fromEntries(HYPOTHESES.map(({id}) => [id, {maxNoDataDays: 0, maxGapMarketDays: 0,
      evaluationPoints: [{evaluationDay: "2026-12-25", minimumOkDays: 20, lowSample: true}]}])) };
  const raw = canonical(schedule) + "\n";
  const digest = crypto.createHash("sha256").update(raw).digest("hex");
  assert.deepEqual(parseSchedule(raw, digest), schedule);
  assert.throws(() => parseSchedule(raw + " ", digest), /SCHEDULE_UNVERIFIED/);
  schedule.hypotheses[HYPOTHESES[0].id].evaluationPoints[0].evaluationDay = "2026-12-26";
  const wrong = canonical(schedule) + "\n";
  assert.throws(() => parseSchedule(wrong, crypto.createHash("sha256").update(wrong).digest("hex")), /SCHEDULE_UNVERIFIED/);
});

test("observation requires matching checkpoint and unchanged chains", () => {
  const { verifyObservation } = require("../scripts/alpha-lab/status-export-v2");
  const { HYPOTHESES, chain } = require("../scripts/alpha-lab/cohort1");
  const rows = Object.fromEntries(HYPOTHESES.map(({ id }) => [id, chain([{ day: "2026-12-06", status: "NO_DATA" }])]));
  const crypto = require("node:crypto");
  const files = Object.fromEntries(Object.entries(rows).map(([id, values]) => [id + ".jsonl",
    crypto.createHash("sha256").update(values.map((row) => JSON.stringify(row)).join("\n") + "\n").digest("hex")]));
  const checkpoint = { registrationSha256: "a".repeat(64), lastObservationDay: "2026-12-06", files };
  const observation = { rows, rawJsonl: Object.fromEntries(Object.entries(rows).map(([id, values]) =>
    [id, values.map((row) => JSON.stringify(row)).join("\n") + "\n"])),
    checkpoint: { expected: structuredClone(checkpoint), actual: structuredClone(checkpoint) }, anchorRunId: 12 };
  assert.equal(verifyObservation(observation), true);
  observation.rows[HYPOTHESES[0].id][0].status = "OK";
  assert.equal(verifyObservation(observation), false);
  observation.rows[HYPOTHESES[0].id] = chain([{ day: "2026-12-06", status: "NO_DATA" }]);
  observation.rows[HYPOTHESES[0].id] = chain([{ day: "2026-12-06", status: "OK" }]);
  assert.equal(verifyObservation(observation), false);
  observation.rows[HYPOTHESES[0].id] = chain([{ day: "2026-12-06", status: "NO_DATA" }]);
  observation.checkpoint.expected.registrationSha256 = "b".repeat(64);
  assert.equal(verifyObservation(observation), false);
});

test("each evaluation point uses only its own completed period", () => {
  const { evaluatePoint } = require("../scripts/alpha-lab/status-export-v2");
  const schedule = { windowFromDay: "2026-12-06" };
  const rows = Array.from({length: 3}, (_, i) => ({day: `2026-12-0${6+i}`, status: "OK",
    strategyNet: -0.1, benchmarkReturn: -0.2, net: 0.1, gapMarkets: 0, droppedMarkets: 0}));
  const conditions = {validDate: true, scheduleVerified: true, chainVerified: true,
    today: "2026-12-09", recordingStale: false, maxGapMarketDays: 0};
  const first = {evaluationDay: "2026-12-07", minimumOkDays: 2, lowSample: true};
  const result = evaluatePoint(first, 0, schedule, rows, conditions);
  assert.equal(result.status, "PUBLISHED");
  assert.ok(Math.abs(result.result.strategyNetReturn - (-0.19)) < 1e-9);
  assert.ok(Math.abs(result.result.benchmarkReturn - (-0.36)) < 1e-9);
  assert.ok(Math.abs(result.result.excessReturn - 0.17) < 1e-9);
  assert.deepEqual(evaluatePoint(first, 0, schedule, rows.slice(0, 2), conditions).result, result.result);
  assert.equal(evaluatePoint({...first, evaluationDay: "2026-12-09", minimumOkDays: 4},
    1, schedule, rows, conditions).status, "NOT_DUE");
  assert.equal(evaluatePoint(first, 0, schedule, rows, {...conditions, chainVerified: false}).reasonCode, "CHAIN_UNVERIFIED");
});

test("schedule evidence requires ancestry and an earlier valid timestamp", () => {
  const { verifyScheduleEvidence } = require("../scripts/alpha-lab/status-export-v2");
  const commit = {sha: "a".repeat(40), committedAtUtc: "2026-12-05T00:00:00Z"};
  const run = {id: 1, headSha: "b".repeat(40), createdAtUtc: "2026-12-08T00:00:00Z"};
  assert.equal(verifyScheduleEvidence(commit, run, true), true);
  assert.equal(verifyScheduleEvidence(commit, run, false), false);
  assert.equal(verifyScheduleEvidence(commit, null, true), false);
  assert.equal(verifyScheduleEvidence({...commit, committedAtUtc: "2026-12-09T00:00:00Z"}, run, true), false);
  assert.equal(verifyScheduleEvidence({...commit, committedAtUtc: "2026-02-30T00:00:00Z"}, run, true), false);
});

test("a review covers only its matching chain prefix", () => {
  const { findReview } = require("../scripts/alpha-lab/status-export-v2");
  const id = require("../scripts/alpha-lab/cohort1").HYPOTHESES[0].id;
  const observations = [{day: "2026-12-06", hash: "a".repeat(64)}, {day: "2026-12-07", hash: "b".repeat(64)}];
  const ledger = [{hypothesisId: id, reviewedThroughDay: "2026-12-06", recordTipSha256: "a".repeat(64),
    observationCount: 1, verdictCode: "CONFIRMED", reviewerKind: "independent-review", reference: 1,
    reviewedAtUtc: "2026-12-08T00:00:00Z", prevRowSha256: "0".repeat(64)}];
  assert.equal(findReview(ledger, id, observations, true).observationsSinceReview, 1);
  assert.equal(findReview(ledger, id, observations, true).currentTipMatches, true);
  observations[0].hash = "c".repeat(64);
  assert.equal(findReview(ledger, id, observations, true).coversThroughDay, null);
  ledger[0].prevRowSha256 = "f".repeat(64);
  assert.equal(findReview(ledger, id, observations, true), null);
});

test("CLI refuses a missing schedule without emitting a snapshot", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { runCli } = require("../scripts/alpha-lab/status-export-v2");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alpha-v2-"));
  try {
    const input = path.join(dir, "input.json");
    fs.writeFileSync(input, JSON.stringify({schedulePath: path.join(dir, "missing")}));
    let output = "", error = "";
    const result = runCli([input], {stdout: {write: (s) => { output += s; }},
      stderr: {write: (s) => { error += s; }}});
    assert.equal(result, 1);
    assert.equal(output, "");
    assert.match(error, /SCHEDULE_UNVERIFIED/);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("published results reject mismatched returns and unexpected keys", () => {
  const result = {fromDay: "2026-12-06", toDay: "2026-12-27", okDays: 20,
    strategyNetReturn: -0.19, benchmarkReturn: -0.36, excessReturn: 0.17};
  const published = {...point("PUBLISHED"), result};
  assert.doesNotThrow(() => serializeStatusV2(snapshot(published)));
  assert.throws(() => serializeStatusV2(snapshot({...published, result: {...result, excessReturn: 1}})),
    /ALPHA_LAB_RESULT_INVALID/);
  assert.throws(() => serializeStatusV2(snapshot({...published, result: {...result, extra: 1}})),
    /ALPHA_LAB_RESULT_INVALID/);
});

test("builder exposes no future returns with a synthetic preregistered registry", () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const crypto = require("node:crypto");
  const { HYPOTHESES } = require("../scripts/alpha-lab/cohort1");
  const { canonicalJson, registerHypothesis } = require("../scripts/alpha-lab/registry");
  const { canonical, buildStatusV2, serializeStatusV2 } = require("../scripts/alpha-lab/status-export-v2");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alpha-v2-builder-"));
  try {
    const registryPath = path.join(dir, "events.jsonl"), spec = path.join(dir, "spec.json"), policy = path.join(dir, "policy.json");
    fs.writeFileSync(policy, canonicalJson({schemaVersion: 1, annualAlpha: 0.05}) + "\n");
    fs.writeFileSync(spec, canonicalJson({schemaVersion: 1, id: HYPOTHESES[0].id, shortNameKo: "합성 가설",
      kContribution: 1, alphaSpent: 0.0125, hold: 20, universe: ["KRW-BTC", "KRW-ETH"],
      signal: {kind: "low_volatility", lookbackDays: 20}, looks: [{id: "L30", date: "2026-12-29"}]}) + "\n");
    registerHypothesis(registryPath, spec, {programmePath: policy, now: () => new Date("2026-11-28T12:00:00Z")});
    const entry = {maxNoDataDays: 0, maxGapMarketDays: 0, evaluationPoints: [
      {evaluationDay: "2026-12-25", minimumOkDays: 20, lowSample: true}]};
    const scheduleBytes = canonical({cohort: "alpha-lab-cohort-1", schemaVersion: 1, windowFromDay: "2026-12-06",
      hypotheses: Object.fromEntries(HYPOTHESES.map(({id}) => [id, entry]))}) + "\n";
    const snapshot = buildStatusV2({registryPath, scheduleBytes,
      scheduleSha256Pinned: crypto.createHash("sha256").update(scheduleBytes).digest("hex"),
      today: "2026-12-07", observation: null,
      scheduleCommit: {sha: "a".repeat(40), committedAtUtc: "2026-12-05T00:00:00Z"},
      firstObservationRun: {id: 1, headSha: "b".repeat(40), createdAtUtc: "2026-12-08T00:00:00Z"},
      scheduleIsAncestorOfFirstRun: true});
    assert.equal(snapshot.hypotheses[0].evaluation.points[0].reasonCode, "CHAIN_UNVERIFIED");
    assert.doesNotMatch(serializeStatusV2(snapshot), /strategyNetReturn|benchmarkReturn|excessReturn/);
    const { chain, FIRST_SIGNAL_DAY } = require("../scripts/alpha-lab/cohort1");
    const { verifyObservation } = require("../scripts/alpha-lab/status-export-v2");
    const rows = Object.fromEntries(HYPOTHESES.map(({id}) => [id, chain(Array.from({length: 20}, (_, i) => ({
      day: new Date(FIRST_SIGNAL_DAY + i * 86400000).toISOString().slice(0, 10),
      status: "OK", strategyNet: -0.001, benchmarkReturn: -0.002, net: 0.001,
      gapMarkets: 0, droppedMarkets: 0,
    })))]));
    const files = Object.fromEntries(Object.entries(rows).map(([id, entries]) => [id + ".jsonl",
      crypto.createHash("sha256").update(entries.map((row) => JSON.stringify(row)).join("\n") + "\n").digest("hex")]));
    const checkpoint = {registrationSha256: "a".repeat(64), lastObservationDay: "2026-12-25", files};
    const observation = {rows, rawJsonl: Object.fromEntries(Object.entries(rows).map(([id, entries]) =>
      [id, entries.map((row) => JSON.stringify(row)).join("\n") + "\n"])),
      checkpoint: {actual: checkpoint, expected: structuredClone(checkpoint)}, anchorRunId: 1};
    assert.equal(verifyObservation(observation), true);
    entry.evaluationPoints.push({evaluationDay: "2027-01-14", minimumOkDays: 40, lowSample: false});
    const newSchedule = canonical({cohort: "alpha-lab-cohort-1", schemaVersion: 1, windowFromDay: "2026-12-06",
      hypotheses: Object.fromEntries(HYPOTHESES.map(({id}) => [id, entry]))}) + "\n";
    const inputs = {registryPath, scheduleBytes: newSchedule,
      scheduleSha256Pinned: crypto.createHash("sha256").update(newSchedule).digest("hex"),
      observation, today: "2026-12-26",
      runEvent: {runId: 1, conclusion: "success", createdAtUtc: "2026-12-26T00:40:00Z", reasonCode: null},
      scheduleCommit: {sha: "a".repeat(40), committedAtUtc: "2026-12-05T00:00:00Z"},
      firstObservationRun: {id: 1, headSha: "b".repeat(40), createdAtUtc: "2026-12-08T00:00:00Z"},
      scheduleIsAncestorOfFirstRun: true};
    const mock = require("node:test").mock;
    const http = require("node:http"), https = require("node:https");
    const spies = [[fs, "writeFileSync"], [fs, "appendFileSync"], [http, "request"], [https, "request"], [globalThis, "fetch"]]
      .map(([object, method]) => mock.method(object, method, () => { throw new Error("unexpected side effect"); }));
    let full;
    try { full = buildStatusV2(inputs); }
    finally { for (const spy of spies) spy.mock.restore(); }
    assert.equal(serializeStatusV2(buildStatusV2(inputs)), serializeStatusV2(full));
    assert.equal(full.hypotheses[0].evaluation.points[0].status, "PUBLISHED");
    assert.equal(full.hypotheses[0].evaluation.points[1].status, "NOT_DUE");
    const extendedRows = Object.fromEntries(HYPOTHESES.map(({id}) => [id, chain(Array.from({length: 40}, (_, i) => ({
      day: new Date(FIRST_SIGNAL_DAY + i * 86400000).toISOString().slice(0, 10),
      status: "OK", strategyNet: i < 20 ? -0.001 : 0.002,
      benchmarkReturn: -0.002, net: i < 20 ? 0.001 : 0.004, gapMarkets: 0, droppedMarkets: 0,
    })))]));
    const extendedRaw = Object.fromEntries(Object.entries(extendedRows).map(([id, entries]) =>
      [id, entries.map((row) => JSON.stringify(row)).join("\n") + "\n"]));
    const extendedFiles = Object.fromEntries(Object.entries(extendedRaw).map(([id, bytes]) =>
      [id + ".jsonl", crypto.createHash("sha256").update(bytes).digest("hex")]));
    const extendedCheckpoint = {registrationSha256: "a".repeat(64), lastObservationDay: "2027-01-14", files: extendedFiles};
    const extended = buildStatusV2({...inputs, today: "2027-01-15",
      runEvent: {runId: 2, conclusion: "success", createdAtUtc: "2027-01-15T00:40:00Z", reasonCode: null},
      observation: {rows: extendedRows, rawJsonl: extendedRaw, anchorRunId: 2,
        checkpoint: {actual: extendedCheckpoint, expected: structuredClone(extendedCheckpoint)}}});
    assert.equal(extended.hypotheses[0].evaluation.points[1].status, "PUBLISHED");
    assert.deepEqual(extended.hypotheses[0].evaluation.points[0].result, full.hypotheses[0].evaluation.points[0].result);
    assert.doesNotThrow(() => serializeStatusV2(extended));
    assert.doesNotThrow(() => serializeStatusV2(full));
    const schedulePath = path.join(dir, "schedule.json");
    const cliInputPath = path.join(dir, "cli-input.json");
    fs.writeFileSync(schedulePath, newSchedule);
    fs.writeFileSync(cliInputPath, JSON.stringify({...inputs, schedulePath, scheduleBytes: undefined}));
    let cliOutput = "", cliError = "";
    const { runCli } = require("../scripts/alpha-lab/status-export-v2");
    const exitCode = runCli([cliInputPath], {stdout: {write: (s) => {cliOutput += s;}},
      stderr: {write: (s) => {cliError += s;}}});
    assert.equal(exitCode, 0);
    assert.equal(cliError, "");
    assert.equal(cliOutput, serializeStatusV2(full));
    const firstBytes = serializeStatusV2(full);
    assert.equal(serializeStatusV2(full), firstBytes);
    assert.deepEqual(JSON.parse(firstBytes), full);
    const untrustedSchedule = buildStatusV2({registryPath, scheduleBytes: newSchedule,
      scheduleSha256Pinned: crypto.createHash("sha256").update(newSchedule).digest("hex"),
      observation, today: "2026-12-26",
      runEvent: {runId: 1, conclusion: "success", createdAtUtc: "2026-12-26T00:40:00Z", reasonCode: null},
      scheduleCommit: {sha: "a".repeat(40), committedAtUtc: "2026-12-05T00:00:00Z"},
      firstObservationRun: {id: 1, headSha: "b".repeat(40), createdAtUtc: "2026-12-08T00:00:00Z"},
      scheduleIsAncestorOfFirstRun: false});
    assert.equal(untrustedSchedule.hypotheses[0].evaluation.points[0].reasonCode, "SCHEDULE_UNVERIFIED");
    assert.doesNotMatch(serializeStatusV2(untrustedSchedule), /strategyNetReturn|benchmarkReturn|excessReturn/);
    const changedObservation = structuredClone(observation);
    changedObservation.rawJsonl[HYPOTHESES[0].id] += " ";
    assert.equal(verifyObservation(changedObservation), false);
    const failed = buildStatusV2({registryPath, scheduleBytes: newSchedule,
      scheduleSha256Pinned: crypto.createHash("sha256").update(newSchedule).digest("hex"),
      observation, today: "2026-12-26",
      runEvent: {runId: 42, conclusion: "failure", createdAtUtc: "2026-12-26T00:40:00Z", reasonCode: "RUN_FAILED"},
      scheduleCommit: {sha: "a".repeat(40), committedAtUtc: "2026-12-05T00:00:00Z"},
      firstObservationRun: {id: 1, headSha: "b".repeat(40), createdAtUtc: "2026-12-08T00:00:00Z"},
      scheduleIsAncestorOfFirstRun: true});
    const future = buildStatusV2({registryPath, scheduleBytes: newSchedule,
      scheduleSha256Pinned: crypto.createHash("sha256").update(newSchedule).digest("hex"),
      observation, today: "2026-12-26",
      runEvent: {runId: 42, conclusion: "success", createdAtUtc: "2026-12-27T00:40:00Z", reasonCode: null},
      scheduleCommit: {sha: "a".repeat(40), committedAtUtc: "2026-12-05T00:00:00Z"},
      firstObservationRun: {id: 1, headSha: "b".repeat(40), createdAtUtc: "2026-12-08T00:00:00Z"},
      scheduleIsAncestorOfFirstRun: true});
    assert.equal(future.hypotheses[0].recording.status, "UNKNOWN");
    assert.equal(future.hypotheses[0].evaluation.points[0].status, "WITHHELD");
    assert.equal(failed.hypotheses[0].recording.status, "INTERRUPTED");
    assert.equal(failed.hypotheses[0].recording.lastGoodObservationDay, "2026-12-25");
    assert.equal(failed.hypotheses[0].recording.interruption.runId, 42);
    assert.deepEqual(failed.hypotheses[0].research, full.hypotheses[0].research);
    assert.equal(failed.hypotheses[0].evaluation.points[0].reasonCode, "RECORDING_STALE");
    assert.doesNotMatch(serializeStatusV2(failed), /strategyNetReturn|benchmarkReturn|excessReturn/);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("invalid observation status and invalid dates are refused", () => {
  const entry = snapshot(point("NOT_DUE"));
  entry.hypotheses[0].recording.status = "NORMAL";
  assert.throws(() => serializeStatusV2(entry), /ALPHA_LAB_RECORDING_INVALID/);
  assert.throws(() => serializeStatusV2(snapshot({...point("NOT_DUE"), evaluationDay: "2026-02-30"})),
    /ALPHA_LAB_POINT_INVALID/);
});

test("public evaluation timing is independent of the e-process burn-in", () => {
  const cohort = require("../scripts/alpha-lab/cohort1");
  const { evaluatePoint } = require("../scripts/alpha-lab/status-export-v2");
  const point = { evaluationDay: "2026-12-25", minimumOkDays: 20, lowSample: true };
  const schedule = { windowFromDay: "2026-12-06" };
  const rows = Array.from({ length: 20 }, (_, index) => ({
    day: new Date(cohort.FIRST_SIGNAL_DAY + index * 86400000).toISOString().slice(0, 10),
    status: "OK", strategyNet: 0.001, benchmarkReturn: 0, net: 0.001,
    gapMarkets: 0, droppedMarkets: 0,
  }));
  const gate = { validDate: true, scheduleVerified: true, chainVerified: true,
    today: "2026-12-26", recordingStale: false, maxGapMarketDays: 0 };
  assert.equal(evaluatePoint(point, 0, schedule, rows.slice(0, 19), gate).status, "NOT_DUE");
  assert.equal(evaluatePoint(point, 0, schedule, rows, gate).status, "PUBLISHED");
  assert.equal(cohort.eProcess(rows.slice(0, 19).map((row) => row.net)).evaluatedDays, 0);
  assert.equal(cohort.eProcess(rows.map((row) => row.net)).evaluatedDays, 0);
  assert.equal(cohort.eProcess([...rows.map((row) => row.net), 0.001]).evaluatedDays, 1);
});

test("review claim cannot cover a mismatched observation tip", () => {
  const entry = snapshot(point("NOT_DUE"));
  entry.hypotheses[0].review = {reviewedThroughDay: "2026-12-06", recordTipSha256: "a".repeat(64),
    observationCount: 1, verdictCode: "CONFIRMED", coversThroughDay: "2026-12-06",
    observationsSinceReview: 0, currentTipMatches: false};
  assert.throws(() => serializeStatusV2(entry), /ALPHA_LAB_REVIEW_INVALID/);
});

test("builder performs no network requests or file writes for injected inputs", (t) => {
  const fs = require("node:fs"), http = require("node:http"), https = require("node:https");
  const { buildStatusV2, canonical } = require("../scripts/alpha-lab/status-export-v2");
  const { HYPOTHESES } = require("../scripts/alpha-lab/cohort1");
  const crypto = require("node:crypto");
  const entry = {maxNoDataDays: 0, maxGapMarketDays: 0, evaluationPoints: [
    {evaluationDay: "2026-12-25", minimumOkDays: 20, lowSample: true}]};
  const scheduleBytes = canonical({cohort: "alpha-lab-cohort-1", schemaVersion: 1, windowFromDay: "2026-12-06",
    hypotheses: Object.fromEntries(HYPOTHESES.map(({id}) => [id, entry]))}) + "\n";
  for (const [object, method] of [[fs, "writeFileSync"], [fs, "appendFileSync"], [http, "request"], [https, "request"]]) {
    t.mock.method(object, method, () => { throw new Error("unexpected side effect"); });
  }
  const result = buildStatusV2({registryPath: "/nonexistent/isolated-registry", scheduleBytes,
    scheduleSha256Pinned: crypto.createHash("sha256").update(scheduleBytes).digest("hex"),
    today: "2026-12-07", observation: null});
  assert.deepEqual(result, {schemaVersion: 2, hypotheses: []});
});

test("an extra root object cannot impersonate a published evaluation", () => {
  const injected = {...snapshot(point("NOT_DUE")), forged: {status: "PUBLISHED",
    result: {strategyNetReturn: 0.2}}};
  assert.throws(() => serializeStatusV2(injected), /ALPHA_LAB_STATUS_V2_INVALID/);
});

test("incomplete or invalid evaluation windows never publish a return", () => {
  const { evaluatePoint } = require("../scripts/alpha-lab/status-export-v2");
  const point = {evaluationDay: "2026-12-07", minimumOkDays: 2, lowSample: true};
  const schedule = {windowFromDay: "2026-12-06"};
  const rows = ["2026-12-06", "2026-12-07"].map((day) => ({day, status: "OK", strategyNet: -0.1,
    benchmarkReturn: -0.2, net: 0.1, gapMarkets: 0, droppedMarkets: 0}));
  const base = {today: "2026-12-08", validDate: true, scheduleVerified: true,
    chainVerified: true, recordingStale: false, maxGapMarketDays: 0};
  const cases = [
    [{...base, validDate: false}, rows, "DATE_UNKNOWN"],
    [{...base, today: "2026-12-05"}, rows, "CLOCK_INVALID"],
    [{...base, scheduleVerified: false}, rows, "SCHEDULE_UNVERIFIED"],
    [{...base, chainVerified: false}, rows, "CHAIN_UNVERIFIED"],
    [{...base, recordingStale: true}, rows, "RECORDING_STALE"],
    [base, [{...rows[0], status: "NO_DATA"}, rows[1]], "NO_DATA_DAYS"],
    [base, [{...rows[0], gapMarkets: 1}, rows[1]], "GAP_MARKETS"],
    [base, [{...rows[0], strategyNet: NaN}, rows[1]], "SUMMARY_INVALID"],
  ];
  for (const [conditions, inputRows, reason] of cases) {
    const result = evaluatePoint(point, 0, schedule, inputRows, conditions);
    assert.equal(result.status, "WITHHELD");
    assert.equal(result.reasonCode, reason);
    assert.equal(Object.hasOwn(result, "result"), false);
  }
});


test("research verdict claims cannot appear as verified outcomes", () => {
  const value = snapshot(point("NOT_DUE"));
  value.hypotheses[0].research.state = "PASS";
  assert.throws(() => serializeStatusV2(value), /ALPHA_LAB_RESEARCH_INVALID/);
});

test("duplicate hypotheses and interrupted status without run details are rejected", () => {
  const entry = snapshot(point("NOT_DUE"));
  entry.hypotheses.push(structuredClone(entry.hypotheses[0]));
  assert.throws(() => serializeStatusV2(entry), /ALPHA_LAB_HYPOTHESIS_INVALID/);
  entry.hypotheses.pop();
  entry.hypotheses[0].recording.status = "INTERRUPTED";
  assert.throws(() => serializeStatusV2(entry), /ALPHA_LAB_RECORDING_INVALID/);
});

test("a later evaluation point does not change the earlier published result", () => {
  const { evaluatePoint } = require("../scripts/alpha-lab/status-export-v2");
  const { FIRST_SIGNAL_DAY } = require("../scripts/alpha-lab/cohort1");
  const rows = Array.from({length: 40}, (_, i) => ({
    day: new Date(FIRST_SIGNAL_DAY + i * 86400000).toISOString().slice(0, 10),
    status: "OK", strategyNet: i < 20 ? 0.001 : -0.005,
    benchmarkReturn: 0, net: i < 20 ? 0.001 : -0.005, gapMarkets: 0, droppedMarkets: 0,
  }));
  const schedule = {windowFromDay: "2026-12-06"};
  const conditions = {validDate: true, scheduleVerified: true, chainVerified: true,
    today: "2027-01-15", recordingStale: false, maxGapMarketDays: 0};
  const first = {evaluationDay: "2026-12-25", minimumOkDays: 20, lowSample: true};
  const second = {evaluationDay: "2027-01-14", minimumOkDays: 40, lowSample: false};
  const earlier = evaluatePoint(first, 0, schedule, rows.slice(0, 20), conditions);
  const after = evaluatePoint(first, 0, schedule, rows, conditions);
  assert.deepEqual(after.result, earlier.result);
  assert.equal(evaluatePoint(second, 1, schedule, rows, conditions).status, "PUBLISHED");
});

test("review ledger verifies each link and rejects temporal regression", () => {
  const crypto = require("node:crypto");
  const { findReview, canonical } = require("../scripts/alpha-lab/status-export-v2");
  const { HYPOTHESES } = require("../scripts/alpha-lab/cohort1");
  const id = HYPOTHESES[0].id;
  const rows = [{day: "2026-12-06", hash: "a".repeat(64)}, {day: "2026-12-07", hash: "b".repeat(64)}];
  const first = {hypothesisId: id, reviewedThroughDay: rows[0].day, recordTipSha256: rows[0].hash,
    observationCount: 1, verdictCode: "NEEDS_MORE_DATA", reviewerKind: "independent-review", reference: 1,
    reviewedAtUtc: "2026-12-08T00:00:00Z", prevRowSha256: "0".repeat(64)};
  const second = {...first, reviewedThroughDay: rows[1].day, recordTipSha256: rows[1].hash,
    observationCount: 2, verdictCode: "CONFIRMED", reviewedAtUtc: "2026-12-09T00:00:00Z",
    prevRowSha256: crypto.createHash("sha256").update(canonical(first) + "\n").digest("hex")};
  assert.equal(findReview([first, second], id, rows, true).coversThroughDay, rows[1].day);
  assert.equal(findReview([first, {...second, reviewedAtUtc: "2026-12-07T01:00:00Z"}], id, rows, true), null);
  assert.equal(findReview([first, {...second, prevRowSha256: "f".repeat(64)}], id, rows, true), null);
});

test("schedule proof rejects equal commit and observation timestamps and malformed identities", () => {
  const { verifyScheduleEvidence } = require("../scripts/alpha-lab/status-export-v2");
  const commit = {sha: "a".repeat(40), committedAtUtc: "2026-12-08T00:00:00Z"};
  const run = {id: 12, headSha: "b".repeat(40), createdAtUtc: "2026-12-08T00:00:00Z"};
  assert.equal(verifyScheduleEvidence(commit, run, true), false);
  assert.equal(verifyScheduleEvidence({...commit, committedAtUtc: "2026-12-07T00:00:00Z"},
    {...run, headSha: "invalid"}, true), false);
  assert.equal(verifyScheduleEvidence({...commit, committedAtUtc: "2026-12-07T00:00:00Z"},
    {...run, id: 0}, true), false);
});

test("points must be ordered and cannot publish after an unready earlier point", () => {
  const earlier = point("NOT_DUE");
  const later = {...point("PUBLISHED"), pointIndex: 2, evaluationDay: "2027-01-14",
    minimumOkDays: 40, result: {fromDay: "2026-12-06", toDay: "2027-01-14", okDays: 40,
      strategyNetReturn: 0.1, benchmarkReturn: 0, excessReturn: 0.1}};
  const value = snapshot(earlier);
  value.hypotheses[0].evaluation.points.push(later);
  assert.throws(() => serializeStatusV2(value), /ALPHA_LAB_POINT_ORDER_INVALID/);
  later.status = "NOT_DUE";
  delete later.result;
  later.pointIndex = 3;
  assert.throws(() => serializeStatusV2(value), /ALPHA_LAB_POINT_INVALID/);
});

test("all three synthetic cohort registrations are projected", () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const crypto = require("node:crypto");
  const { HYPOTHESES } = require("../scripts/alpha-lab/cohort1");
  const { canonicalJson, registerHypothesis } = require("../scripts/alpha-lab/registry");
  const { canonical, buildStatusV2 } = require("../scripts/alpha-lab/status-export-v2");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alpha-v2-three-"));
  try {
    const registryPath = path.join(dir, "events.jsonl"), policy = path.join(dir, "policy.json");
    fs.writeFileSync(policy, canonicalJson({schemaVersion: 1, annualAlpha: 0.05}) + "\n");
    const signals = [{kind: "low_volatility", lookbackDays: 20},
      {kind: "long_term_reversal", lookbackDays: 28}, {kind: "short_term_reversal", lookbackDays: 1}];
    HYPOTHESES.forEach((hypothesis, index) => {
      const spec = path.join(dir, "hypothesis-" + index + ".json");
      fs.writeFileSync(spec, canonicalJson({schemaVersion: 1, id: hypothesis.id, shortNameKo: "합성 가설 " + index,
        kContribution: 1, alphaSpent: 0.0125, hold: hypothesis.hold, universe: ["KRW-BTC", "KRW-ETH"],
        signal: signals[index], looks: [{id: "L20", date: "2026-12-26"}]}) + "\n");
      registerHypothesis(registryPath, spec, {programmePath: policy, now: () => new Date("2026-11-28T12:00:00Z")});
    });
    const entry = {maxNoDataDays: 0, maxGapMarketDays: 0, evaluationPoints: [
      {evaluationDay: "2026-12-25", minimumOkDays: 20, lowSample: true}]};
    const scheduleBytes = canonical({cohort: "alpha-lab-cohort-1", schemaVersion: 1, windowFromDay: "2026-12-06",
      hypotheses: Object.fromEntries(HYPOTHESES.map(({id}) => [id, entry]))}) + "\n";
    const output = buildStatusV2({registryPath, scheduleBytes,
      scheduleSha256Pinned: crypto.createHash("sha256").update(scheduleBytes).digest("hex"),
      today: "2026-12-07", observation: null});
    assert.deepEqual(output.hypotheses.map(({id}) => id).sort(), HYPOTHESES.map(({id}) => id).sort());
    assert.ok(output.hypotheses.every(({evaluation}) => evaluation.points[0].status === "WITHHELD"));
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test("a matching cohort ID with a different signal cannot receive cohort results", () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const { HYPOTHESES } = require("../scripts/alpha-lab/cohort1");
  const { canonicalJson, registerHypothesis } = require("../scripts/alpha-lab/registry");
  const { buildStatusV2 } = require("../scripts/alpha-lab/status-export-v2");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alpha-v2-mismatch-"));
  try {
    const registryPath = path.join(dir, "events.jsonl"), policy = path.join(dir, "policy.json");
    const spec = path.join(dir, "spec.json");
    fs.writeFileSync(policy, canonicalJson({schemaVersion: 1, annualAlpha: 0.05}) + "\n");
    fs.writeFileSync(spec, canonicalJson({schemaVersion: 1, id: HYPOTHESES[0].id, shortNameKo: "다른 가설",
      kContribution: 1, alphaSpent: 0.0125, hold: 20, universe: ["KRW-BTC", "KRW-ETH"],
      signal: {kind: "momentum", lookbackDays: 28}, looks: [{id: "L20", date: "2026-12-26"}]}) + "\n");
    registerHypothesis(registryPath, spec, {programmePath: policy, now: () => new Date("2026-11-28T12:00:00Z")});
    assert.throws(() => buildStatusV2({registryPath}), /COHORT_REGISTRY_MISMATCH/);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});
