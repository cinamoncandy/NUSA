"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { serializeStatusV2 } = require("../scripts/alpha-lab/status-export-v2");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const supportsNoFollow = Number.isSafeInteger(fs.constants.O_NOFOLLOW) && fs.constants.O_NOFOLLOW !== 0;
const COHORT_UNIVERSE_PATH = path.resolve(__dirname, "../docs/research-data/broad-universe-filter-count-20bp-2026-11-24.json");
const COHORT_UNIVERSE_BYTES = fs.readFileSync(COHORT_UNIVERSE_PATH);
const COHORT_UNIVERSE_DOC = JSON.parse(COHORT_UNIVERSE_BYTES.toString("utf8"));
const COHORT_UNIVERSE = [...new Set([...COHORT_UNIVERSE_DOC.discoveryPool, ...COHORT_UNIVERSE_DOC.forwardPool, "KRW-BTC"])].sort();
// The pure-builder fixture is structural; a separate synthetic writer/reader test below verifies
// that the current E1 registry can persist the pinned cohort universe, including KRW-A.
function syntheticRegistryState(specs = []) {
  const hypotheses = new Map(specs.map((spec) => [spec.id, {
    id: spec.id, shortNameKo: spec.shortNameKo, hypothesisSha256: "a".repeat(64),
    kContribution: 1, alphaSpent: 0.0125, hold: spec.hold, universe: spec.universe,
    firstEvaluableDate: "2026-12-06", signal: spec.signal, looks: [{id: "L20", date: "2026-12-26"}],
    registeredAtUtc: "2026-11-28T12:00:00.000Z", verdicts: [], retired: null,
  }]));
  return {rows: [], hypotheses, hashes: new Map(), semanticHashes: new Map()};
}
function buildForRegistryPath(inputs) {
  const { registryPath, checkpointPath, ...rest } = inputs;
  const registryState = inputs.registryState || require("../scripts/alpha-lab/registry").readRegistry(registryPath, checkpointPath);
  const { buildStatusV2 } = require("../scripts/alpha-lab/status-export-v2");
  return buildStatusV2({
    registryState,
    cohortUniverseBytes: inputs.cohortUniverseBytes || COHORT_UNIVERSE_BYTES,
    scheduleBytes: null,
    scheduleSha256Pinned: null,
    observation: null,
    today: null,
    scheduleCommit: null,
    firstObservationRun: null,
    scheduleIsAncestorOfFirstRun: false,
    runEvent: null,
    reviewLedgerRows: null,
    ...rest,
  });
}
const point = (status) => ({pointIndex: 1, evaluationDay: "2026-12-27", minimumOkDays: 20, windowFromDay: "2026-12-06", lowSample: true, status});
const snapshot = (entry) => ({schemaVersion: 2, hypotheses: [{id: "h", shortNameKo: "가설",
  research: {state: "REGISTERED", nextLookDate: "2026-12-29", lastVerdictCode: null},
  recording: {status: "UNKNOWN", lastGoodObservationDay: null, okDays: 0, noDataDays: 0, interruption: null},
  evaluation: {points: [entry]}, review: null}]});

function syntheticObservation(dayCount = 1, status = "OK") {
  const crypto = require("node:crypto");
  const {HYPOTHESES, FIRST_SIGNAL_DAY, chain} = require("../scripts/alpha-lab/cohort1");
  const rows = Object.fromEntries(HYPOTHESES.map(({id}) => [id, chain(Array.from({length: dayCount}, (_, index) => ({
    day: new Date(FIRST_SIGNAL_DAY + index * 86400000).toISOString().slice(0, 10),
    status,
    ...(status === "OK" ? {strategyNet: 0.001, benchmarkReturn: 0, net: 0.001,
      gapMarkets: 0, droppedMarkets: 0} : {}),
  })))]));
  const rawJsonl = Object.fromEntries(Object.entries(rows).map(([id, values]) =>
    [id, values.map((row) => JSON.stringify(row)).join("\n") + (values.length ? "\n" : "")]));
  const files = Object.fromEntries(Object.entries(rawJsonl).map(([id, bytes]) =>
    [id + ".jsonl", crypto.createHash("sha256").update(bytes).digest("hex")]));
  const lastObservationDay = dayCount === 0 ? null
    : new Date(FIRST_SIGNAL_DAY + (dayCount - 1) * 86400000).toISOString().slice(0, 10);
  const checkpoint = {registrationSha256: "a".repeat(64), lastObservationDay, files};
  return {rows, rawJsonl, checkpoint: {expected: structuredClone(checkpoint), actual: structuredClone(checkpoint)}, anchorRunId: 12};
}

function refreshObservationFileAndCheckpoint(observation, id) {
  const crypto = require("node:crypto");
  const bytes = observation.rows[id].map((row) => JSON.stringify(row)).join("\n") + "\n";
  observation.rawJsonl[id] = bytes;
  const digest = crypto.createHash("sha256").update(bytes).digest("hex");
  for (const checkpoint of [observation.checkpoint.expected, observation.checkpoint.actual]) {
    checkpoint.files[id + ".jsonl"] = digest;
  }
  return digest;
}

function syntheticScheduleBytes() {
  const {HYPOTHESES, FIRST_SIGNAL_DAY} = require("../scripts/alpha-lab/cohort1");
  const {canonical} = require("../scripts/alpha-lab/status-export-v2");
  const dayFor = (count) => new Date(FIRST_SIGNAL_DAY + (count - 1) * 86400000).toISOString().slice(0, 10);
  const entry = {maxNoDataDays: 0, maxGapMarketDays: 0, evaluationPoints: [
    {evaluationDay: dayFor(20), lowSample: true, minimumOkDays: 20},
    {evaluationDay: dayFor(40), lowSample: false, minimumOkDays: 40},
  ]};
  return Buffer.from(canonical({cohort: "alpha-lab-cohort-1", hypotheses:
    Object.fromEntries(HYPOTHESES.map(({id}) => [id, entry])), schemaVersion: 1,
    windowFromDay: new Date(FIRST_SIGNAL_DAY).toISOString().slice(0, 10)}) + "\n", "utf8");
}

function syntheticCohortRegistryState(universe = COHORT_UNIVERSE) {
  const {HYPOTHESES} = require("../scripts/alpha-lab/cohort1");
  const signalSpecs = {
    low_volatility_20d: {kind: "low_volatility", lookbackDays: 20},
    long_term_reversal_28d: {kind: "long_term_reversal", lookbackDays: 28},
    short_term_reversal_1d: {kind: "short_term_reversal", lookbackDays: 1},
  };
  return syntheticRegistryState(HYPOTHESES.map(({id, signal, hold}) => ({id,
    shortNameKo: id, hold, universe, signal: signalSpecs[signal]})));
}

function syntheticStatusInput({dayCount = 1, today = "2026-12-08", runEvent = null,
  observation = syntheticObservation(dayCount), registryState = syntheticCohortRegistryState()} = {}) {
  const crypto = require("node:crypto");
  const scheduleBytes = syntheticScheduleBytes();
  const scheduleSha256Pinned = crypto.createHash("sha256").update(scheduleBytes).digest("hex");
  return {registryState, cohortUniverseBytes: COHORT_UNIVERSE_BYTES, scheduleBytes,
    scheduleSha256Pinned, observation, today,
    scheduleCommit: {sha: "a".repeat(40), committedAtUtc: "2026-12-05T00:00:00Z"},
    firstObservationRun: {id: 1, headSha: "b".repeat(40), createdAtUtc: "2026-12-06T00:00:00Z"},
    scheduleIsAncestorOfFirstRun: true,
    runEvent: runEvent || {runId: 12, conclusion: "success", createdAtUtc: `${today}T00:40:00Z`, reasonCode: null},
    reviewLedgerRows: []};
}

function syntheticStatusInputs(options = {}) {
  const {buildStatusV2} = require("../scripts/alpha-lab/status-export-v2");
  return buildStatusV2(syntheticStatusInput(options));
}

test("cohort universe input is hash-pinned and exactly 56 markets", () => {
  const { COHORT_UNIVERSE_SHA256, parseCohortUniverse } = require("../scripts/alpha-lab/status-export-v2");
  const crypto = require("node:crypto");
  const lfText = COHORT_UNIVERSE_BYTES.toString("utf8").replace(/\r\n/g, "\n");
  const canonicalBytes = Buffer.from(lfText, "utf8");
  assert.equal(crypto.createHash("sha256").update(canonicalBytes).digest("hex"), COHORT_UNIVERSE_SHA256);
  assert.deepEqual(parseCohortUniverse(COHORT_UNIVERSE_BYTES), COHORT_UNIVERSE);
  const crlf = Buffer.from(lfText.replace(/\n/g, "\r\n"), "utf8");
  assert.notEqual(crypto.createHash("sha256").update(crlf).digest("hex"), COHORT_UNIVERSE_SHA256);
  assert.deepEqual(parseCohortUniverse(crlf), COHORT_UNIVERSE);
  const mixedEndings = Buffer.from(lfText.replace("\n", "\r\n"), "utf8");
  assert.throws(() => parseCohortUniverse(mixedEndings), /COHORT_UNIVERSE_UNVERIFIED/);
  const bareCarriageReturn = Buffer.from(lfText.replace("\n", "\r"), "utf8");
  assert.throws(() => parseCohortUniverse(bareCarriageReturn), /COHORT_UNIVERSE_UNVERIFIED/);
  const changed = Buffer.from(canonicalBytes);
  changed[changed.length - 2] ^= 1;
  assert.throws(() => parseCohortUniverse(changed), /COHORT_UNIVERSE_UNVERIFIED/);
});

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

test("schedule-unavailable evaluation serializes only the date-free withheld union", () => {
  const value = snapshot(point("NOT_DUE"));
  value.hypotheses[0].evaluation = {status: "WITHHELD", reasonCode: "SCHEDULE_UNVERIFIED", points: []};
  const output = JSON.parse(serializeStatusV2(value));
  assert.deepEqual(output.hypotheses[0].evaluation,
    {status: "WITHHELD", reasonCode: "SCHEDULE_UNVERIFIED", points: []});
  assert.doesNotMatch(serializeStatusV2(value), /strategyNetReturn|benchmarkReturn|excessReturn|evaluationDay/);
  assert.throws(() => serializeStatusV2({...value,
    hypotheses: [{...value.hypotheses[0], evaluation: {status: "WITHHELD", reasonCode: "SCHEDULE_UNVERIFIED", points: [point("NOT_DUE")]}}]}),
  /ALPHA_LAB_HYPOTHESIS_INVALID/);
});

test("builder emits a date-free withheld union when no schedule is available", () => {
  const { HYPOTHESES } = require("../scripts/alpha-lab/cohort1");
  const registryState = syntheticRegistryState([{id: HYPOTHESES[0].id, shortNameKo: "합성 가설", hold: 20,
    universe: COHORT_UNIVERSE, signal: {kind: "low_volatility", lookbackDays: 20}}]);
  const result = buildForRegistryPath({registryState});
  assert.deepEqual(result.hypotheses[0].evaluation,
    {status: "WITHHELD", reasonCode: "SCHEDULE_UNVERIFIED", points: []});
  assert.doesNotMatch(require("../scripts/alpha-lab/status-export-v2").serializeStatusV2(result),
    /evaluationDay|minimumOkDays|strategyNetReturn|benchmarkReturn|excessReturn/);
});

test("builder requires the exact injected input contract", () => {
  const { buildStatusV2, BUILDER_INPUT_KEYS } = require("../scripts/alpha-lab/status-export-v2");
  const valid = {registryState: syntheticRegistryState(), cohortUniverseBytes: COHORT_UNIVERSE_BYTES,
    scheduleBytes: null, scheduleSha256Pinned: null, observation: null, today: null,
    scheduleCommit: null, firstObservationRun: null, scheduleIsAncestorOfFirstRun: false,
    runEvent: null, reviewLedgerRows: []};
  assert.deepEqual(Object.keys(valid).sort(), BUILDER_INPUT_KEYS.slice().sort());
  assert.throws(() => buildStatusV2({...valid, unexpected: true}), /STATUS_V2_INPUT_INVALID/);
  const {reviewLedgerRows, ...missing} = valid;
  assert.throws(() => buildStatusV2(missing), /STATUS_V2_INPUT_INVALID/);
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
  const { findReview, canonical } = require("../scripts/alpha-lab/status-export-v2");
  const crypto = require("node:crypto");
  const id = require("../scripts/alpha-lab/cohort1").HYPOTHESES[0].id;
  const observations = [{day: "2026-12-06", hash: "a".repeat(64)}, {day: "2026-12-07", hash: "b".repeat(64)}];
  const first = {hypothesisId: id, reviewedThroughDay: "2026-12-06", recordTipSha256: "a".repeat(64),
    observationCount: 1, verdictCode: "CONFIRMED", reviewerKind: "independent-review", reference: 1,
    reviewedAtUtc: "2026-12-08T00:00:00Z", prevRowSha256: "0".repeat(64)};
  const second = {...first, reviewedThroughDay: "2026-12-07", recordTipSha256: "b".repeat(64),
    observationCount: 2, reviewedAtUtc: "2026-12-09T00:00:00Z",
    prevRowSha256: crypto.createHash("sha256").update(canonical(first) + "\n").digest("hex")};
  assert.equal(findReview([first], id, observations, true).observationsSinceReview, 1);
  assert.equal(findReview([first], id, observations, true).currentTipMatches, true);
  assert.equal(findReview([first, second], id, observations, true).reviewedThroughDay, "2026-12-07");
  assert.equal(findReview([first, {...second, prevRowSha256: "f".repeat(64)}], id, observations, true), null);
  observations[0].hash = "c".repeat(64);
  assert.equal(findReview([first], id, observations, true).coversThroughDay, null);
});

test("CLI emits a fail-closed snapshot when the schedule file is missing", () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { runCli } = require("../scripts/alpha-lab/status-export-v2");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alpha-v2-"));
  try {
    const input = path.join(dir, "input.json");
    const registryPath = path.join(dir, "empty-registry.jsonl");
    const checkpointPath = path.join(dir, "anchor.json");
    fs.writeFileSync(registryPath, "");
    fs.writeFileSync(checkpointPath, `${require("../scripts/alpha-lab/registry").canonicalJson({schemaVersion: 1,
      registrySha256: require("node:crypto").createHash("sha256").update(Buffer.alloc(0)).digest("hex"),
      registrySequence: 0, tailRowSha256: "0".repeat(64)})}\n`);
    fs.writeFileSync(input, JSON.stringify({registryPath, checkpointPath, cohortUniversePath: COHORT_UNIVERSE_PATH,
      schedulePath: path.join(dir, "missing"), scheduleSha256Pinned: null, observation: null, today: null,
      scheduleCommit: null, firstObservationRun: null, scheduleIsAncestorOfFirstRun: false,
      runEvent: null, reviewLedgerRows: []}));
    let output = "", error = "";
    const result = runCli([input], {stdout: {write: (s) => { output += s; }},
      stderr: {write: (s) => { error += s; }}});
    if (supportsNoFollow) {
      assert.equal(result, 0);
      assert.equal(error, "");
      assert.deepEqual(JSON.parse(output), {schemaVersion: 2, hypotheses: []});
    } else {
      assert.equal(result, 1);
      assert.match(error, /REGISTRY_NOFOLLOW_UNAVAILABLE/);
      assert.equal(output, "", "an unsupported platform must not publish an empty snapshot");
    }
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

test("builder gates future returns using an injected registry-state fixture", () => {
  const os = require("node:os"), path = require("node:path");
  const crypto = require("node:crypto");
  const { HYPOTHESES } = require("../scripts/alpha-lab/cohort1");
  const { canonical, serializeStatusV2 } = require("../scripts/alpha-lab/status-export-v2");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alpha-v2-builder-"));
  try {
    const registryState = syntheticRegistryState([{id: HYPOTHESES[0].id, shortNameKo: "합성 가설", hold: 20,
      universe: COHORT_UNIVERSE, signal: {kind: "low_volatility", lookbackDays: 20}}]);
    const entry = {maxNoDataDays: 0, maxGapMarketDays: 0, evaluationPoints: [
      {evaluationDay: "2026-12-25", minimumOkDays: 20, lowSample: true}]};
    const scheduleBytes = canonical({cohort: "alpha-lab-cohort-1", schemaVersion: 1, windowFromDay: "2026-12-06",
      hypotheses: Object.fromEntries(HYPOTHESES.map(({id}) => [id, entry]))}) + "\n";
    const snapshot = buildForRegistryPath({registryState, scheduleBytes,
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
    const inputs = {registryState, scheduleBytes: newSchedule,
      scheduleSha256Pinned: crypto.createHash("sha256").update(newSchedule).digest("hex"),
      observation, today: "2026-12-26",
      runEvent: {runId: 1, conclusion: "success", createdAtUtc: "2026-12-26T00:40:00Z", reasonCode: null},
      scheduleCommit: {sha: "a".repeat(40), committedAtUtc: "2026-12-05T00:00:00Z"},
      firstObservationRun: {id: 1, headSha: "b".repeat(40), createdAtUtc: "2026-12-08T00:00:00Z"},
      scheduleIsAncestorOfFirstRun: true};
    const full = buildForRegistryPath(inputs);
    assert.equal(serializeStatusV2(buildForRegistryPath(inputs)), serializeStatusV2(full));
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
    const extended = buildForRegistryPath({...inputs, today: "2027-01-15",
      runEvent: {runId: 2, conclusion: "success", createdAtUtc: "2027-01-15T00:40:00Z", reasonCode: null},
      observation: {rows: extendedRows, rawJsonl: extendedRaw, anchorRunId: 2,
        checkpoint: {actual: extendedCheckpoint, expected: structuredClone(extendedCheckpoint)}}});
    assert.equal(extended.hypotheses[0].evaluation.points[1].status, "PUBLISHED");
    assert.deepEqual(extended.hypotheses[0].evaluation.points[0].result, full.hypotheses[0].evaluation.points[0].result);
    assert.doesNotThrow(() => serializeStatusV2(extended));
    assert.doesNotThrow(() => serializeStatusV2(full));
    const firstBytes = serializeStatusV2(full);
    assert.equal(serializeStatusV2(full), firstBytes);
    assert.deepEqual(JSON.parse(firstBytes), full);
    const untrustedSchedule = buildForRegistryPath({...inputs,
      scheduleSha256Pinned: crypto.createHash("sha256").update(newSchedule).digest("hex"),
      observation, today: "2026-12-26",
      runEvent: {runId: 1, conclusion: "success", createdAtUtc: "2026-12-26T00:40:00Z", reasonCode: null},
      scheduleCommit: {sha: "a".repeat(40), committedAtUtc: "2026-12-05T00:00:00Z"},
      firstObservationRun: {id: 1, headSha: "b".repeat(40), createdAtUtc: "2026-12-08T00:00:00Z"},
      scheduleIsAncestorOfFirstRun: false});
    assert.deepEqual(untrustedSchedule.hypotheses[0].evaluation,
      {status: "WITHHELD", reasonCode: "SCHEDULE_UNVERIFIED", points: []});
    assert.doesNotMatch(serializeStatusV2(untrustedSchedule), /strategyNetReturn|benchmarkReturn|excessReturn/);
    const changedObservation = structuredClone(observation);
    changedObservation.rawJsonl[HYPOTHESES[0].id] += " ";
    assert.equal(verifyObservation(changedObservation), false);
    const failed = buildForRegistryPath({...inputs,
      scheduleSha256Pinned: crypto.createHash("sha256").update(newSchedule).digest("hex"),
      observation, today: "2026-12-26",
      runEvent: {runId: 42, conclusion: "failure", createdAtUtc: "2026-12-26T00:40:00Z", reasonCode: "RUN_FAILED"},
      scheduleCommit: {sha: "a".repeat(40), committedAtUtc: "2026-12-05T00:00:00Z"},
      firstObservationRun: {id: 1, headSha: "b".repeat(40), createdAtUtc: "2026-12-08T00:00:00Z"},
      scheduleIsAncestorOfFirstRun: true});
    const future = buildForRegistryPath({...inputs,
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

test("A12: public evaluation timing is independent of the e-process burn-in", () => {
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
  const publicAt19 = evaluatePoint(point, 0, schedule, rows.slice(0, 19), gate);
  const publicAt20 = evaluatePoint(point, 0, schedule, rows, gate);
  const eProcessAt19 = cohort.eProcess(rows.slice(0, 19).map((row) => row.net));
  const eProcessAt20 = cohort.eProcess(rows.map((row) => row.net));
  const eProcessAfterBurnIn = cohort.eProcess([...rows.map((row) => row.net), 0.001]);
  assert.equal(publicAt19.status, "NOT_DUE");
  assert.equal(publicAt20.status, "PUBLISHED");
  assert.equal(eProcessAt19.evaluatedDays, 0);
  assert.equal(eProcessAt20.evaluatedDays, 0);
  assert.equal(eProcessAfterBurnIn.evaluatedDays, 1);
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
  const registryState = syntheticRegistryState();
  const entry = {maxNoDataDays: 0, maxGapMarketDays: 0, evaluationPoints: [
    {evaluationDay: "2026-12-25", minimumOkDays: 20, lowSample: true}]};
  const scheduleBytes = canonical({cohort: "alpha-lab-cohort-1", schemaVersion: 1, windowFromDay: "2026-12-06",
    hypotheses: Object.fromEntries(HYPOTHESES.map(({id}) => [id, entry]))}) + "\n";
  for (const [object, method] of [[fs, "readFileSync"], [fs, "writeFileSync"], [fs, "appendFileSync"],
    [http, "request"], [https, "request"]]) {
    t.mock.method(object, method, () => { throw new Error("unexpected side effect"); });
  }
  const result = buildStatusV2({registryState, cohortUniverseBytes: COHORT_UNIVERSE_BYTES, scheduleBytes,
    scheduleSha256Pinned: require("node:crypto").createHash("sha256").update(scheduleBytes).digest("hex"),
    observation: null, today: "2026-12-07", scheduleCommit: null, firstObservationRun: null,
    scheduleIsAncestorOfFirstRun: false, runEvent: null, reviewLedgerRows: []});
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

test("all three injected cohort registry-state fixtures are projected", () => {
  const crypto = require("node:crypto");
  const { HYPOTHESES } = require("../scripts/alpha-lab/cohort1");
  const { canonical } = require("../scripts/alpha-lab/status-export-v2");
  const signals = [{kind: "low_volatility", lookbackDays: 20},
    {kind: "long_term_reversal", lookbackDays: 28}, {kind: "short_term_reversal", lookbackDays: 1}];
  const registryState = syntheticRegistryState(HYPOTHESES.map((hypothesis, index) => ({
    id: hypothesis.id, shortNameKo: "합성 가설 " + index, hold: hypothesis.hold,
    universe: COHORT_UNIVERSE, signal: signals[index],
  })));
    const entry = {maxNoDataDays: 0, maxGapMarketDays: 0, evaluationPoints: [
      {evaluationDay: "2026-12-25", minimumOkDays: 20, lowSample: true}]};
    const scheduleBytes = canonical({cohort: "alpha-lab-cohort-1", schemaVersion: 1, windowFromDay: "2026-12-06",
      hypotheses: Object.fromEntries(HYPOTHESES.map(({id}) => [id, entry]))}) + "\n";
    const output = buildForRegistryPath({registryState, scheduleBytes,
      scheduleSha256Pinned: crypto.createHash("sha256").update(scheduleBytes).digest("hex"),
      today: "2026-12-07", observation: null,
      scheduleCommit: {sha: "a".repeat(40), committedAtUtc: "2026-12-05T00:00:00Z"},
      firstObservationRun: {id: 1, headSha: "b".repeat(40), createdAtUtc: "2026-12-08T00:00:00Z"},
      scheduleIsAncestorOfFirstRun: true});
    assert.deepEqual(output.hypotheses.map(({id}) => id).sort(), HYPOTHESES.map(({id}) => id).sort());
    assert.ok(output.hypotheses.every(({evaluation}) => evaluation.points[0].status === "WITHHELD"));
});

test("a matching cohort ID with a different signal cannot receive cohort results", () => {
  const { HYPOTHESES } = require("../scripts/alpha-lab/cohort1");
  const { buildStatusV2 } = require("../scripts/alpha-lab/status-export-v2");
  const registryState = syntheticRegistryState([{id: HYPOTHESES[0].id, shortNameKo: "다른 가설", hold: 20,
    universe: COHORT_UNIVERSE, signal: {kind: "momentum", lookbackDays: 28}}]);
  assert.throws(() => buildStatusV2({registryState, cohortUniverseBytes: COHORT_UNIVERSE_BYTES,
    scheduleBytes: null, scheduleSha256Pinned: null, observation: null, today: null,
    scheduleCommit: null, firstObservationRun: null, scheduleIsAncestorOfFirstRun: false,
    runEvent: null, reviewLedgerRows: []}), /COHORT_REGISTRY_MISMATCH/);
});

test("E1 registry round-trips the pinned cohort universe including KRW-A", {skip: supportsNoFollow ? false : "requires O_NOFOLLOW for authoritative registry writes"}, () => {
  const { canonicalJson, readRegistry, registerHypothesis } = require("../scripts/alpha-lab/registry");
  const { HYPOTHESES } = require("../scripts/alpha-lab/cohort1");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alpha-lab-v2-e1-roundtrip-"));
  const registryPath = path.join(directory, "registry", "events.jsonl");
  const checkpointPath = path.join(path.dirname(registryPath), "anchor.json");
  const hypothesisPath = path.join(directory, "hypothesis.json");
  const programmePath = path.join(directory, "programme.json");
  const hypothesis = {
    schemaVersion: 1,
    id: HYPOTHESES[0].id,
    shortNameKo: "합성 코호트 검증",
    kContribution: 1,
    alphaSpent: 0.0125,
    hold: HYPOTHESES[0].hold,
    universe: COHORT_UNIVERSE,
    signal: {kind: "low_volatility", lookbackDays: 20},
    looks: [{id: "L20", date: "2026-12-26"}],
  };
  try {
    fs.mkdirSync(path.dirname(registryPath), {recursive: true});
    fs.writeFileSync(registryPath, Buffer.alloc(0), {mode: 0o600});
    fs.writeFileSync(checkpointPath, `${canonicalJson({schemaVersion: 1,
      registrySha256: require("node:crypto").createHash("sha256").update(Buffer.alloc(0)).digest("hex"),
      registrySequence: 0, tailRowSha256: "0".repeat(64)})}\n`);
    fs.writeFileSync(hypothesisPath, `${canonicalJson(hypothesis)}\n`);
    fs.writeFileSync(programmePath, `${canonicalJson({schemaVersion: 1, annualAlpha: 0.025})}\n`);
    assert.ok(COHORT_UNIVERSE.includes("KRW-A"));
    registerHypothesis(registryPath, hypothesisPath, {
      programmePath,
      checkpointPath,
      now: () => new Date("2026-11-28T12:00:00.000Z"),
    });
    const restored = readRegistry(registryPath, checkpointPath).hypotheses.get(HYPOTHESES[0].id);
    assert.deepEqual(restored.universe, COHORT_UNIVERSE);
    assert.equal(restored.universe.includes("KRW-A"), true);
  } finally {
    fs.rmSync(directory, {recursive: true, force: true});
  }
});

test("checkpoint registrationSha256 mismatch is rejected even when both digests are well formed", () => {
  const {verifyObservation} = require("../scripts/alpha-lab/status-export-v2");
  const observation = syntheticObservation(1);
  observation.checkpoint.actual.registrationSha256 = "b".repeat(64);
  assert.equal(verifyObservation(observation), false);
});

test("matching checkpoint objects still reject a wrong per-file JSONL digest as CHAIN_UNVERIFIED", () => {
  const observation = syntheticObservation(20);
  const fileKey = "C1_LOWVOL20_H20.jsonl";
  for (const checkpoint of [observation.checkpoint.expected, observation.checkpoint.actual]) {
    checkpoint.files[fileKey] = "f".repeat(64);
  }
  assert.deepEqual(observation.checkpoint.expected, observation.checkpoint.actual);
  assert.notEqual(observation.checkpoint.actual.files[fileKey],
    require("node:crypto").createHash("sha256").update(observation.rawJsonl.C1_LOWVOL20_H20).digest("hex"));

  const result = syntheticStatusInputs({dayCount: 20, today: "2026-12-26", observation});
  assert.ok(result.hypotheses.every(({evaluation}) => evaluation.points.every((entry) =>
    entry.status === "WITHHELD" && entry.reasonCode === "CHAIN_UNVERIFIED")));
});

test("checkpoint lastObservationDay must equal the final chained row day", () => {
  const {verifyObservation} = require("../scripts/alpha-lab/status-export-v2");
  const observation = syntheticObservation(1);
  observation.checkpoint.expected.lastObservationDay = "2026-12-07";
  observation.checkpoint.actual.lastObservationDay = "2026-12-07";
  assert.equal(verifyObservation(observation), false);
});

test("observation rejects rehashed file edits unless row chains and canonical row days also verify", () => {
  const {verifyObservation} = require("../scripts/alpha-lab/status-export-v2");
  const {chain} = require("../scripts/alpha-lab/cohort1");
  const id = "C1_LOWVOL20_H20";

  const editedValue = syntheticObservation(2);
  editedValue.rows[id][0].strategyNet = 0.123;
  const editedDigest = refreshObservationFileAndCheckpoint(editedValue, id);
  assert.deepEqual(editedValue.checkpoint.expected, editedValue.checkpoint.actual);
  assert.equal(editedValue.checkpoint.actual.files[id + ".jsonl"], editedDigest);
  assert.equal(editedValue.rawJsonl[id], editedValue.rows[id].map((row) => JSON.stringify(row)).join("\n") + "\n");
  assert.equal(verifyObservation(editedValue), false);

  const editedDay = syntheticObservation(2);
  const plain = editedDay.rows[id].map(({prev, hash, ...row}) => row);
  plain[0].day = "2026-12-05";
  editedDay.rows[id] = chain(plain);
  const rehashedDigest = refreshObservationFileAndCheckpoint(editedDay, id);
  assert.deepEqual(editedDay.checkpoint.expected, editedDay.checkpoint.actual);
  assert.equal(editedDay.checkpoint.actual.files[id + ".jsonl"], rehashedDigest);
  assert.equal(editedDay.rows[id][0].hash, chain(plain)[0].hash);
  assert.equal(verifyObservation(editedDay), false);
});

test("schedule digest mismatch is rejected", () => {
  const {parseSchedule} = require("../scripts/alpha-lab/status-export-v2");
  const bytes = syntheticScheduleBytes();
  assert.throws(() => parseSchedule(bytes, "0".repeat(64)), /SCHEDULE_UNVERIFIED/);
});

test("a correctly hashed but noncanonical schedule is rejected", () => {
  const crypto = require("node:crypto");
  const {parseSchedule} = require("../scripts/alpha-lab/status-export-v2");
  const canonicalBytes = syntheticScheduleBytes();
  const pretty = Buffer.from(JSON.stringify(JSON.parse(canonicalBytes.toString("utf8")), null, 2) + "\n", "utf8");
  assert.deepEqual(JSON.parse(pretty.toString("utf8")), JSON.parse(canonicalBytes.toString("utf8")));
  const matchingDigest = crypto.createHash("sha256").update(pretty).digest("hex");
  assert.notEqual(matchingDigest, crypto.createHash("sha256").update(canonicalBytes).digest("hex"));
  assert.throws(() => parseSchedule(pretty, matchingDigest), /SCHEDULE_UNVERIFIED/);
});

test("evaluation is NOT_DUE on its evaluation day and stale status changes after the two-day grace", () => {
  const {evaluatePoint} = require("../scripts/alpha-lab/status-export-v2");
  const {HYPOTHESES, FIRST_SIGNAL_DAY} = require("../scripts/alpha-lab/cohort1");
  const schedule = JSON.parse(syntheticScheduleBytes().toString("utf8"));
  const rows = syntheticObservation(20).rows[HYPOTHESES[0].id];
  const evaluation = schedule.hypotheses[HYPOTHESES[0].id].evaluationPoints[0];
  assert.equal(evaluatePoint(evaluation, 0, schedule, rows, {validDate: true, scheduleVerified: true,
    chainVerified: true, today: evaluation.evaluationDay, recordingStale: false,
    maxGapMarketDays: 0}).status, "NOT_DUE");

  const lastDay = new Date(FIRST_SIGNAL_DAY).toISOString().slice(0, 10);
  assert.equal(lastDay, "2026-12-06");
  const exactlyTwoDays = syntheticStatusInputs({dayCount: 1, today: "2026-12-08"});
  const threeDays = syntheticStatusInputs({dayCount: 1, today: "2026-12-09"});
  assert.ok(exactlyTwoDays.hypotheses.every(({recording}) => recording.status === "RECORDING"));
  assert.ok(threeDays.hypotheses.some(({recording}) => recording.status === "STALE"));
  assert.ok(threeDays.hypotheses.every(({recording}) => recording.status === "STALE"));
});

test("published result rejects a toDay that differs from the pinned evaluation day", () => {
  const result = {fromDay: "2026-12-06", toDay: "2026-12-26", okDays: 20,
    strategyNetReturn: 0.1, benchmarkReturn: 0, excessReturn: 0.1};
  assert.throws(() => serializeStatusV2(snapshot({...point("PUBLISHED"), result})),
    /ALPHA_LAB_RESULT_INVALID/);
});

test("published result rejects an incorrect fromDay or okDays", () => {
  const base = {fromDay: "2026-12-06", toDay: "2026-12-27", okDays: 20,
    strategyNetReturn: 0.1, benchmarkReturn: 0, excessReturn: 0.1};
  assert.doesNotThrow(() => serializeStatusV2(snapshot({...point("PUBLISHED"), result: base})));
  assert.throws(() => serializeStatusV2(snapshot({...point("PUBLISHED"),
    result: {...base, fromDay: "2026-12-07"}})), /ALPHA_LAB_RESULT_INVALID/);
  assert.throws(() => serializeStatusV2(snapshot({...point("PUBLISHED"),
    result: {...base, okDays: 19}})), /ALPHA_LAB_RESULT_INVALID/);
});

test("return escape guard rejects a result on a non-PUBLISHED point", () => {
  const {assertNoReturnsOutsidePublished} = require("../scripts/alpha-lab/status-export-v2");
  const value = snapshot({...point("NOT_DUE"), result: {strategyNetReturn: 0.1}});
  assert.throws(() => assertNoReturnsOutsidePublished(value), /ALPHA_LAB_RETURN_OUTSIDE_PUBLISHED_RESULT/);
  assert.throws(() => serializeStatusV2(value), /ALPHA_LAB_POINT_INVALID/);
});

test("STALE recording cannot carry a non-null interruption", () => {
  const value = snapshot(point("NOT_DUE"));
  value.hypotheses[0].recording = {status: "STALE", lastGoodObservationDay: "2026-12-25",
    okDays: 20, noDataDays: 0, interruption: {sinceDay: "2026-12-26", reasonCode: "RUN_FAILED", runId: 12}};
  assert.throws(() => serializeStatusV2(value), /ALPHA_LAB_RECORDING_INVALID/);
});

test("evaluation and serialization reject returns outside the registered range", () => {
  const {evaluatePoint} = require("../scripts/alpha-lab/status-export-v2");
  const schedule = {windowFromDay: "2026-12-06"};
  const pointForOneDay = {evaluationDay: "2026-12-06", minimumOkDays: 1, lowSample: true};
  const conditions = {today: "2026-12-07", validDate: true, scheduleVerified: true,
    chainVerified: true, recordingStale: false, maxGapMarketDays: 0};
  for (const strategyNetReturn of [-1.01, 100.01]) {
    const evaluated = evaluatePoint(pointForOneDay, 0, schedule, [{day: "2026-12-06", status: "OK",
      strategyNet: strategyNetReturn, benchmarkReturn: 0, net: 0, gapMarkets: 0, droppedMarkets: 0}], conditions);
    assert.equal(evaluated.status, "WITHHELD");
    assert.equal(evaluated.reasonCode, "SUMMARY_INVALID");

    const result = {fromDay: "2026-12-06", toDay: "2026-12-27", okDays: 20,
      strategyNetReturn, benchmarkReturn: 0, excessReturn: strategyNetReturn};
    assert.throws(() => serializeStatusV2(snapshot({...point("PUBLISHED"), result})),
      /ALPHA_LAB_RESULT_INVALID/);
  }
});

test("parseable tampering of the 56-market universe is refused by the pinned hash", () => {
  const {COHORT_UNIVERSE_SHA256, canonical, parseCohortUniverse} = require("../scripts/alpha-lab/status-export-v2");
  const document = structuredClone(COHORT_UNIVERSE_DOC);
  const replaceIndex = document.discoveryPool.findIndex((market) =>
    market !== "KRW-BTC" && !document.forwardPool.includes(market));
  assert.notEqual(replaceIndex, -1);
  const used = new Set([...document.discoveryPool, ...document.forwardPool, "KRW-BTC"]);
  let replacement = "KRW-ZZZTEST";
  while (used.has(replacement)) replacement += "A";
  document.discoveryPool[replaceIndex] = replacement;
  const tamperedBytes = Buffer.from(canonical(document) + "\n", "utf8");
  const parsed = JSON.parse(tamperedBytes.toString("utf8"));
  const markets = [...new Set([...parsed.discoveryPool, ...parsed.forwardPool, "KRW-BTC"])].sort();
  assert.equal(markets.length, 56);
  assert.ok([...parsed.discoveryPool, ...parsed.forwardPool].every((market) => /^KRW-[A-Z0-9]+$/.test(market)));
  assert.equal(new Set(parsed.discoveryPool).size, parsed.discoveryPool.length);
  assert.equal(new Set(parsed.forwardPool).size, parsed.forwardPool.length);
  assert.notEqual(require("node:crypto").createHash("sha256").update(tamperedBytes).digest("hex"),
    COHORT_UNIVERSE_SHA256);
  assert.throws(() => parseCohortUniverse(tamperedBytes), /COHORT_UNIVERSE_UNVERIFIED/);
});

test("registry rejects a same-length cohort universe with one market replaced", () => {
  const {buildStatusV2} = require("../scripts/alpha-lab/status-export-v2");
  const registryState = syntheticCohortRegistryState();
  const id = "C1_LOWVOL20_H20";
  const registered = registryState.hypotheses.get(id);
  const changedUniverse = registered.universe.filter((market) => market !== "KRW-BTC");
  changedUniverse.push("KRW-ZZZTEST");
  changedUniverse.sort();
  assert.equal(changedUniverse.length, registered.universe.length);
  assert.equal(new Set(changedUniverse).size, registered.universe.length);
  assert.deepEqual(changedUniverse.filter((market) => !registered.universe.includes(market)), ["KRW-ZZZTEST"]);
  assert.deepEqual(registered.universe.filter((market) => !changedUniverse.includes(market)), ["KRW-BTC"]);
  registryState.hypotheses.set(id, {...registered, universe: changedUniverse});

  assert.throws(() => buildStatusV2(syntheticStatusInput({registryState})), /COHORT_REGISTRY_MISMATCH/);
});

test("run-event reason codes preserve known non-OTHER values and reject unknown values", () => {
  const valid = syntheticStatusInputs({today: "2026-12-08", runEvent: {
    runId: 25, conclusion: "failure", createdAtUtc: "2026-12-08T00:40:00Z", reasonCode: "PREDECESSOR_MISSING",
  }});
  assert.ok(valid.hypotheses.every(({recording}) => recording.status === "INTERRUPTED" &&
    recording.interruption.reasonCode === "PREDECESSOR_MISSING"));

  const unknown = syntheticStatusInputs({today: "2026-12-08", runEvent: {
    runId: 26, conclusion: "failure", createdAtUtc: "2026-12-08T00:40:00Z", reasonCode: "UNRECOGNIZED_REASON",
  }});
  assert.ok(unknown.hypotheses.every(({recording}) => recording.status === "UNKNOWN" &&
    recording.interruption === null));
});
