#!/usr/bin/env node
"use strict";

const crypto = require("node:crypto");
const cohort = require("./cohort1.js");
const { buildStatusFromRegistry } = require("./status-export.js");
const COHORT_UNIVERSE_SHA256 = "8c145fed3cd2e0d88919418ff7c2c3af0fd1a62e02efa6c1a9c3872211ea330d";
const MARKET_RE = /^KRW-[A-Z0-9]+$/;

function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") {
    return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}

function parseCohortUniverse(bytes) {
  const raw = Buffer.isBuffer(bytes) ? bytes : typeof bytes === "string" ? Buffer.from(bytes, "utf8") : null;
  if (!raw) throw new Error("COHORT_UNIVERSE_UNVERIFIED");
  let text;
  try { text = new TextDecoder("utf-8", {fatal: true}).decode(raw); }
  catch { throw new Error("COHORT_UNIVERSE_UNVERIFIED"); }
  const withoutCrLf = text.replace(/\r\n/g, "");
  if (/\r/.test(withoutCrLf) || (text.includes("\r\n") && /\n/.test(withoutCrLf))) {
    throw new Error("COHORT_UNIVERSE_UNVERIFIED");
  }
  const canonicalText = text.replace(/\r\n/g, "\n");
  const canonicalBytes = Buffer.from(canonicalText, "utf8");
  if (crypto.createHash("sha256").update(canonicalBytes).digest("hex") !== COHORT_UNIVERSE_SHA256) {
    throw new Error("COHORT_UNIVERSE_UNVERIFIED");
  }
  let document;
  try { document = JSON.parse(canonicalText); }
  catch { throw new Error("COHORT_UNIVERSE_UNVERIFIED"); }
  if (!document || typeof document !== "object" || Array.isArray(document) ||
      !Array.isArray(document.discoveryPool) || !Array.isArray(document.forwardPool) ||
      document.discoveryPool.some((market) => typeof market !== "string" || !MARKET_RE.test(market)) ||
      document.forwardPool.some((market) => typeof market !== "string" || !MARKET_RE.test(market)) ||
      new Set(document.discoveryPool).size !== document.discoveryPool.length ||
      new Set(document.forwardPool).size !== document.forwardPool.length) {
    throw new Error("COHORT_UNIVERSE_UNVERIFIED");
  }
  const markets = [...new Set([...document.discoveryPool, ...document.forwardPool, "KRW-BTC"])].sort();
  if (markets.length !== 56) throw new Error("COHORT_UNIVERSE_UNVERIFIED");
  return markets;
}

function parseSchedule(bytes, pinnedHash) {
  const raw = Buffer.from(bytes);
  if (!/^[a-f0-9]{64}$/.test(pinnedHash || "") ||
      crypto.createHash("sha256").update(raw).digest("hex") !== pinnedHash) {
    throw new Error("SCHEDULE_UNVERIFIED");
  }
  let schedule;
  try { schedule = JSON.parse(raw.toString("utf8")); }
  catch { throw new Error("SCHEDULE_UNVERIFIED"); }
  if (canonical(schedule) + "\n" !== raw.toString("utf8") ||
      Object.keys(schedule).sort().join(",") !== "cohort,hypotheses,schemaVersion,windowFromDay" ||
      schedule.cohort !== "alpha-lab-cohort-1" || schedule.schemaVersion !== 1 ||
      schedule.windowFromDay !== new Date(cohort.FIRST_SIGNAL_DAY).toISOString().slice(0, 10) ||
      !schedule.hypotheses || typeof schedule.hypotheses !== "object" ||
      Object.keys(schedule.hypotheses).sort().join(",") !== cohort.HYPOTHESES.map((h) => h.id).sort().join(",")) {
    throw new Error("SCHEDULE_UNVERIFIED");
  }
  for (const entry of Object.values(schedule.hypotheses)) {
    if (!entry || Object.keys(entry).sort().join(",") !== "evaluationPoints,maxGapMarketDays,maxNoDataDays" ||
        entry.maxNoDataDays !== 0 || !Number.isSafeInteger(entry.maxGapMarketDays) || entry.maxGapMarketDays < 0 ||
        !Array.isArray(entry.evaluationPoints) || entry.evaluationPoints.length < 1 || entry.evaluationPoints.length > 4) {
      throw new Error("SCHEDULE_UNVERIFIED");
    }
    let previous = 0;
    for (const point of entry.evaluationPoints) {
      if (!point || Object.keys(point).sort().join(",") !== "evaluationDay,lowSample,minimumOkDays" ||
          !Number.isSafeInteger(point.minimumOkDays) || point.minimumOkDays <= previous ||
          typeof point.lowSample !== "boolean" ||
          point.evaluationDay !== new Date(cohort.FIRST_SIGNAL_DAY + (point.minimumOkDays - 1) * 86400000).toISOString().slice(0, 10)) {
        throw new Error("SCHEDULE_UNVERIFIED");
      }
      previous = point.minimumOkDays;
    }
  }
  return schedule;
}

function verifyScheduleEvidence(scheduleCommit, firstObservationRun, scheduleIsAncestorOfFirstRun) {
  const iso = (value) => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return null;
    const millis = Date.parse(value);
    return Number.isFinite(millis) && new Date(millis).toISOString() === value.replace(/Z$/, value.includes(".") ? "Z" : ".000Z") ? millis : null;
  };
  if (!scheduleCommit || !firstObservationRun || scheduleIsAncestorOfFirstRun !== true ||
      !/^[a-f0-9]{40}$/.test(scheduleCommit.sha || "") ||
      !/^[a-f0-9]{40}$/.test(firstObservationRun.headSha || "") ||
      !Number.isSafeInteger(firstObservationRun.id) || firstObservationRun.id < 1) return false;
  const committed = iso(scheduleCommit.committedAtUtc);
  const started = iso(firstObservationRun.createdAtUtc);
  return committed !== null && started !== null && committed < started;
}

function verifyObservation(observation) {
  try {
    const ids = cohort.HYPOTHESES.map((hypothesis) => hypothesis.id);
    const checkpoint = observation.checkpoint;
    if (!Number.isSafeInteger(observation.anchorRunId) || observation.anchorRunId < 1 ||
        !checkpoint.expected || !checkpoint.actual ||
        canonical(checkpoint.expected) !== canonical(checkpoint.actual) ||
        !/^[a-f0-9]{64}$/.test(checkpoint.actual.registrationSha256) ||
        !checkpoint.actual.files || typeof checkpoint.actual.files !== "object" ||
        !Object.values(checkpoint.actual.files).every((hash) => /^[a-f0-9]{64}$/.test(hash)) ||
        Object.keys(observation.rows).sort().join(",") !== ids.slice().sort().join(",")) return false;
    if (Object.keys(checkpoint.actual).sort().join("|") !== "files|lastObservationDay|registrationSha256" ||
        Array.isArray(checkpoint.actual.files)) return false;
    let rowCount = null;
    for (const id of ids) {
      const rows = observation.rows[id];
      if (!Array.isArray(rows) || (rowCount !== null && rows.length !== rowCount)) return false;
      rowCount = rows.length;
      if (rows.length > 0) {
        const bytes = observation.rawJsonl?.[id];
        if (typeof bytes !== "string" || bytes !== rows.map((row) => JSON.stringify(row)).join("\n") + "\n") return false;
        const digest = crypto.createHash("sha256").update(bytes).digest("hex");
        if (checkpoint.actual.files[id + ".jsonl"] !== digest) return false;
      }
      const plain = rows.map(({ prev, hash, ...row }) => row);
      const rebuilt = cohort.chain(plain);
      if (rows.some((row, index) => canonical(row) !== canonical(rebuilt[index]) ||
          row.day !== new Date(cohort.FIRST_SIGNAL_DAY + index * 86400000).toISOString().slice(0, 10))) return false;
    }
    const lastDay = rowCount === 0 ? null
      : new Date(cohort.FIRST_SIGNAL_DAY + (rowCount - 1) * 86400000).toISOString().slice(0, 10);
    return checkpoint.actual.lastObservationDay === lastDay;
  } catch {
    return false;
  }
}

function evaluatePoint(point, index, schedule, rows, conditions) {
  const base = {
    pointIndex: index + 1, evaluationDay: point.evaluationDay,
    minimumOkDays: point.minimumOkDays, windowFromDay: schedule.windowFromDay,
    lowSample: point.lowSample,
  };
  const withhold = (reasonCode) => ({ ...base, status: "WITHHELD", reasonCode });
  if (!conditions.validDate) return withhold("DATE_UNKNOWN");
  if (!conditions.scheduleVerified) return withhold("SCHEDULE_UNVERIFIED");
  if (!conditions.chainVerified) return withhold("CHAIN_UNVERIFIED");
  const lastDay = rows.at(-1)?.day;
  if (lastDay && conditions.today < lastDay) return withhold("CLOCK_INVALID");
  if (conditions.today <= point.evaluationDay || !lastDay || lastDay < point.evaluationDay) {
    return { ...base, status: "NOT_DUE" };
  }
  if (conditions.recordingStale) return withhold("RECORDING_STALE");
  const window = rows.filter((row) => row.day >= schedule.windowFromDay && row.day <= point.evaluationDay);
  if (window.some((row) => row.status !== "OK")) return withhold("NO_DATA_DAYS");
  if (window.length !== point.minimumOkDays) return withhold("TOO_FEW_DAYS");
  if (window.some((row) => !Number.isSafeInteger(row.gapMarkets) || row.gapMarkets < 0) ||
      window.reduce((sum, row) => sum + row.gapMarkets, 0) > conditions.maxGapMarketDays) {
    return withhold("GAP_MARKETS");
  }
  const summary = cohort.summarizeRows(window, null);
  const values = [summary.strategyNetReturn, summary.benchmarkReturn, summary.excessReturn];
  if (values.some((value) => typeof value !== "number" || !Number.isFinite(value) || value < -1 || value > 100) ||
      Math.abs(values[0] - values[1] - values[2]) > 1e-9) return withhold("SUMMARY_INVALID");
  return {
    ...base, status: "PUBLISHED",
    result: { fromDay: schedule.windowFromDay, toDay: point.evaluationDay, okDays: window.length,
      strategyNetReturn: values[0], benchmarkReturn: values[1], excessReturn: values[2] },
  };
}

function findReview(reviewLedgerRows, hypothesisId, observations, chainVerified) {
  if (!chainVerified || !Array.isArray(reviewLedgerRows)) return null;
  let previous = "0".repeat(64);
  let previousTimestamp = 0;
  let selected = null;
  for (const row of reviewLedgerRows) {
    const keys = ["hypothesisId", "reviewedThroughDay", "recordTipSha256", "observationCount",
      "verdictCode", "reviewerKind", "reference", "reviewedAtUtc", "prevRowSha256"];
    if (!row || Object.keys(row).sort().join("|") !== keys.sort().join("|") ||
        row.prevRowSha256 !== previous || row.reviewerKind !== "independent-review" ||
        !["CONFIRMED", "REJECTED", "NEEDS_MORE_DATA"].includes(row.verdictCode) ||
        !/^[a-f0-9]{64}$/.test(row.recordTipSha256 || "") ||
        !Number.isSafeInteger(row.observationCount) || row.observationCount < 1 ||
        !cohort.HYPOTHESES.some((hypothesis) => hypothesis.id === row.hypothesisId) ||
        typeof row.reviewedThroughDay !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.reviewedThroughDay) ||
        !Number.isFinite(Date.parse(row.reviewedThroughDay + "T00:00:00Z")) ||
        new Date(row.reviewedThroughDay + "T00:00:00Z").toISOString().slice(0, 10) !== row.reviewedThroughDay ||
        typeof row.reviewedAtUtc !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(row.reviewedAtUtc) ||
        !Number.isFinite(Date.parse(row.reviewedAtUtc)) || Date.parse(row.reviewedAtUtc) < previousTimestamp ||
        new Date(Date.parse(row.reviewedAtUtc)).toISOString() !== row.reviewedAtUtc.replace(/Z$/, row.reviewedAtUtc.includes(".") ? "Z" : ".000Z") ||
        Date.parse(row.reviewedAtUtc) < Date.parse(row.reviewedThroughDay + "T00:00:00Z") ||
        !((Number.isSafeInteger(row.reference) && row.reference > 0) ||
          (typeof row.reference === "string" && /^[a-f0-9]{40}$/.test(row.reference)))) return null;
    previousTimestamp = Date.parse(row.reviewedAtUtc);
    previous = crypto.createHash("sha256").update(canonical(row) + "\n").digest("hex");
    if (row.hypothesisId === hypothesisId) selected = row;
  }
  if (!selected) return null;
  const index = observations.findIndex((row) => row.day === selected.reviewedThroughDay);
  if (index < 0 || selected.observationCount !== index + 1) return null;
  const currentTipMatches = observations[index].hash === selected.recordTipSha256;
  return { reviewedThroughDay: selected.reviewedThroughDay, recordTipSha256: selected.recordTipSha256,
    observationCount: selected.observationCount, verdictCode: selected.verdictCode,
    coversThroughDay: currentTipMatches ? selected.reviewedThroughDay : null,
    observationsSinceReview: observations.length - index - 1, currentTipMatches };
}

const BUILDER_INPUT_KEYS = Object.freeze([
  "registryState", "cohortUniverseBytes", "scheduleBytes", "scheduleSha256Pinned", "observation", "today",
  "scheduleCommit", "firstObservationRun", "scheduleIsAncestorOfFirstRun", "runEvent", "reviewLedgerRows",
]);

function buildStatusV2(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).sort().join("|") !== BUILDER_INPUT_KEYS.slice().sort().join("|")) {
    throw new Error("STATUS_V2_INPUT_INVALID");
  }
  const { registryState, cohortUniverseBytes, scheduleBytes, scheduleSha256Pinned, observation, today,
    scheduleCommit, firstObservationRun, scheduleIsAncestorOfFirstRun, runEvent, reviewLedgerRows } = input;
  if (!registryState || !(registryState.hypotheses instanceof Map)) throw new Error("REGISTRY_STATE_INVALID");
  const researchEntries = buildStatusFromRegistry(registryState).hypotheses;
  const registry = registryState;
  const cohortMarkets = parseCohortUniverse(cohortUniverseBytes);
  const signals = {
    C1_LOWVOL20_H20: { kind: "low_volatility", lookbackDays: 20, hold: 20 },
    C1_REV28_H20: { kind: "long_term_reversal", lookbackDays: 28, hold: 20 },
    C1_STR1_H5: { kind: "short_term_reversal", lookbackDays: 1, hold: 5 },
  };
  for (const entry of researchEntries) {
    const registered = registry.hypotheses.get(entry.id);
    const expected = signals[entry.id];
    if (!registered || !expected || registered.signal?.kind !== expected.kind ||
        registered.signal?.lookbackDays !== expected.lookbackDays || registered.hold !== expected.hold) {
      throw new Error("COHORT_REGISTRY_MISMATCH");
    }
    if (!Array.isArray(registered.universe) || registered.universe.length !== cohortMarkets.length ||
        registered.universe.some((market, index) => market !== cohortMarkets[index])) {
      throw new Error("COHORT_REGISTRY_MISMATCH");
    }
  }
  let schedule = null;
  try { schedule = parseSchedule(scheduleBytes, scheduleSha256Pinned); } catch { /* Withhold all figures. */ }
  const chainVerified = verifyObservation(observation);
  const scheduleVerified = !!schedule && verifyScheduleEvidence(scheduleCommit, firstObservationRun, scheduleIsAncestorOfFirstRun);
  const validDate = typeof today === "string" && /^\d{4}-\d{2}-\d{2}$/.test(today) &&
    Number.isFinite(Date.parse(today + "T00:00:00Z")) &&
    new Date(today + "T00:00:00Z").toISOString().slice(0, 10) === today;
  const hypotheses = researchEntries.map(({ id, shortNameKo, ...research }) => {
    const rows = chainVerified ? observation.rows[id] || [] : [];
    const lastGoodObservationDay = rows.at(-1)?.day || null;
    const reasonCodes = ["RUN_FAILED", "PREDECESSOR_MISSING", "ANCHOR_MISMATCH", "ARTIFACT_EXPIRED", "GENESIS_BLOCKED", "OTHER"];
    const eventTime = runEvent && typeof runEvent.createdAtUtc === "string" ? Date.parse(runEvent.createdAtUtc) : NaN;
    const eventIso = Number.isFinite(eventTime) ? new Date(eventTime).toISOString() : null;
    const originalIso = runEvent && typeof runEvent.createdAtUtc === "string"
      ? runEvent.createdAtUtc.replace(/Z$/, runEvent.createdAtUtc.includes(".") ? "Z" : ".000Z") : null;
    const eventValid = runEvent && Number.isSafeInteger(runEvent.runId) && runEvent.runId > 0 &&
      ["success", "failure", "cancelled", "timed_out"].includes(runEvent.conclusion) &&
      Number.isFinite(eventTime) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(runEvent.createdAtUtc) &&
      eventIso === originalIso && (!validDate || eventIso.slice(0, 10) <= today) &&
      (runEvent.reasonCode === null || reasonCodes.includes(runEvent.reasonCode));
    const isFailed = eventValid && runEvent.conclusion !== "success";
    const status = isFailed ? "INTERRUPTED" : !eventValid || !chainVerified || !validDate ? "UNKNOWN"
      : !lastGoodObservationDay ? "NOT_STARTED"
        : today > new Date(Date.parse(lastGoodObservationDay + "T00:00:00Z") + 2 * 86400000).toISOString().slice(0, 10)
          ? "STALE" : "RECORDING";
    const interruption = isFailed ? {
      sinceDay: new Date(eventTime).toISOString().slice(0, 10),
      reasonCode: runEvent.reasonCode || "OTHER", runId: runEvent.runId,
    } : null;
    const recording = { status, lastGoodObservationDay,
      okDays: rows.filter((row) => row.status === "OK").length,
      noDataDays: rows.filter((row) => row.status === "NO_DATA").length, interruption };
    const entry = schedule?.hypotheses[id];
    const evaluation = !schedule || !scheduleVerified
      ? { status: "WITHHELD", reasonCode: "SCHEDULE_UNVERIFIED", points: [] }
      : { points: entry ? entry.evaluationPoints.map((point, index) => evaluatePoint(point, index, schedule, rows, {
        today, validDate, scheduleVerified, chainVerified, recordingStale: status !== "RECORDING",
        maxGapMarketDays: entry.maxGapMarketDays,
      })) : [] };
    return { id, shortNameKo, research, recording, evaluation, review: findReview(reviewLedgerRows, id, rows, chainVerified) };
  });
  return { schemaVersion: 2, hypotheses };
}

// The v2 serializer is deliberately fail-closed until the builder is complete.
const RETURN_KEYS = new Set(["strategyNetReturn", "benchmarkReturn", "excessReturn"]);

function assertNoReturnsOutsidePublished(value, publishedResult = false) {
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) assertNoReturnsOutsidePublished(item, false);
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (RETURN_KEYS.has(key) && !publishedResult) {
      throw new Error("ALPHA_LAB_RETURN_OUTSIDE_PUBLISHED_RESULT");
    }
    const isPublishedResult = key === "result" && value.status === "PUBLISHED";
    assertNoReturnsOutsidePublished(child, isPublishedResult);
  }
}

function serializeStatusV2(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot) ||
      Object.keys(snapshot).sort().join("|") !== "hypotheses|schemaVersion" ||
      snapshot.schemaVersion !== 2 || !Array.isArray(snapshot.hypotheses)) {
    throw new Error("ALPHA_LAB_STATUS_V2_INVALID");
  }
  const ids = new Set();
  for (const hypothesis of snapshot.hypotheses) {
    const exact = (object, keys) => object && typeof object === "object" && !Array.isArray(object)
      && Object.keys(object).sort().join("|") === keys.sort().join("|");
    if (!exact(hypothesis, ["id", "shortNameKo", "research", "recording", "evaluation", "review"]) ||
        !exact(hypothesis.research, ["state", "nextLookDate", "lastVerdictCode"]) ||
        !exact(hypothesis.recording, ["status", "lastGoodObservationDay", "okDays", "noDataDays", "interruption"])) {
      throw new Error("ALPHA_LAB_HYPOTHESIS_INVALID");
    }
    const noSchedule = exact(hypothesis.evaluation, ["status", "reasonCode", "points"]) &&
      hypothesis.evaluation.status === "WITHHELD" && hypothesis.evaluation.reasonCode === "SCHEDULE_UNVERIFIED" &&
      Array.isArray(hypothesis.evaluation.points) && hypothesis.evaluation.points.length === 0;
    const scheduledEvaluation = exact(hypothesis.evaluation, ["points"]);
    if (!noSchedule && !scheduledEvaluation) throw new Error("ALPHA_LAB_HYPOTHESIS_INVALID");
    if (ids.has(hypothesis.id)) throw new Error("ALPHA_LAB_HYPOTHESIS_INVALID");
    ids.add(hypothesis.id);
    const research = hypothesis.research;
    const researchStates = ["REGISTERED", "OPEN_WITH_VERDICTS", "RETIRED", "CLAIMED_PASS", "CLAIMED_FAIL", "CLAIMED_FAIL_EARLY"];
    const verdictCodes = ["CLAIMED_PASS", "CLAIMED_FAIL", "CLAIMED_FAIL_EARLY", "CLAIMED_NOT_INFORMATIVE", "CLAIMED_NO_INFORMATION_YET"];
    if (typeof hypothesis.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(hypothesis.id) ||
        typeof hypothesis.shortNameKo !== "string" || hypothesis.shortNameKo.length < 1 ||
        hypothesis.shortNameKo.trim() !== hypothesis.shortNameKo ||
        /[\u0000-\u001f\u007f]/.test(hypothesis.shortNameKo) || hypothesis.shortNameKo.length > 80 || researchStates.includes(research.state) === false ||
        (research.lastVerdictCode !== null && !verdictCodes.includes(research.lastVerdictCode))) {
      throw new Error("ALPHA_LAB_RESEARCH_INVALID");
    }
    const recording = hypothesis.recording;
    const day = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
      new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
    if ((research.nextLookDate !== null && !day(research.nextLookDate)) ||
        (research.state === "REGISTERED" && (research.lastVerdictCode !== null || research.nextLookDate === null)) ||
        (research.state === "OPEN_WITH_VERDICTS" && research.lastVerdictCode === null) ||
        (["RETIRED", "CLAIMED_PASS", "CLAIMED_FAIL", "CLAIMED_FAIL_EARLY"].includes(research.state) && research.nextLookDate !== null) ||
        (research.state.startsWith("CLAIMED_") && research.lastVerdictCode !== research.state)) {
      throw new Error("ALPHA_LAB_RESEARCH_INVALID");
    }
    if ((recording.status === "INTERRUPTED") !== (recording.interruption !== null) ||
        !["NOT_STARTED", "RECORDING", "STALE", "INTERRUPTED", "UNKNOWN"].includes(recording.status) ||
        (recording.lastGoodObservationDay !== null && !day(recording.lastGoodObservationDay)) ||
        !Number.isSafeInteger(recording.okDays) || recording.okDays < 0 ||
        !Number.isSafeInteger(recording.noDataDays) || recording.noDataDays < 0 ||
        (recording.interruption !== null && (!["INTERRUPTED", "STALE"].includes(recording.status) ||
          !exact(recording.interruption, ["sinceDay", "reasonCode", "runId"]) ||
          !day(recording.interruption.sinceDay) || !Number.isSafeInteger(recording.interruption.runId) ||
          recording.interruption.runId < 1 || !["RUN_FAILED", "PREDECESSOR_MISSING", "ANCHOR_MISMATCH",
            "ARTIFACT_EXPIRED", "GENESIS_BLOCKED", "OTHER"].includes(recording.interruption.reasonCode)))) {
      throw new Error("ALPHA_LAB_RECORDING_INVALID");
    }
    const review = hypothesis.review;
    if (review !== null && (!exact(review, ["reviewedThroughDay", "recordTipSha256", "observationCount",
          "verdictCode", "coversThroughDay", "observationsSinceReview", "currentTipMatches"]) ||
        !day(review.reviewedThroughDay) || !/^[a-f0-9]{64}$/.test(review.recordTipSha256 || "") ||
        !Number.isSafeInteger(review.observationCount) || review.observationCount < 1 ||
        !Number.isSafeInteger(review.observationsSinceReview) || review.observationsSinceReview < 0 ||
        !["CONFIRMED", "REJECTED", "NEEDS_MORE_DATA"].includes(review.verdictCode) ||
        typeof review.currentTipMatches !== "boolean" ||
        review.coversThroughDay !== (review.currentTipMatches ? review.reviewedThroughDay : null))) {
      throw new Error("ALPHA_LAB_REVIEW_INVALID");
    }
    const points = hypothesis.evaluation.points;
    if (!Array.isArray(points) || (scheduledEvaluation && (points.length < 1 || points.length > 4))) {
      throw new Error("ALPHA_LAB_POINTS_INVALID");
    }
    let previousDay = "";
    let earlierNotDue = false;
    for (const [index, point] of points.entries()) {
      const base = ["pointIndex", "evaluationDay", "minimumOkDays", "windowFromDay", "lowSample", "status"];
      const conditional = point.status === "PUBLISHED" ? ["result"]
        : point.status === "WITHHELD" ? ["reasonCode"]
          : point.status === "NOT_DUE" ? [] : null;
      if (!conditional || Object.keys(point).sort().join("|") !== [...base, ...conditional].sort().join("|")
          || point.pointIndex !== index + 1 || typeof point.evaluationDay !== "string"
          || !day(point.evaluationDay) || !day(point.windowFromDay) || point.windowFromDay > point.evaluationDay ||
          point.evaluationDay <= previousDay
          || !Number.isSafeInteger(point.minimumOkDays) || point.minimumOkDays < 1
          || typeof point.lowSample !== "boolean") {
        throw new Error("ALPHA_LAB_POINT_INVALID");
      }
      if (point.status === "PUBLISHED") {
        const result = point.result;
        const keys = ["fromDay", "toDay", "okDays", "strategyNetReturn", "benchmarkReturn", "excessReturn"];
        if (!result || typeof result !== "object" || Object.keys(result).sort().join("|") !== keys.sort().join("|") ||
            result.fromDay !== point.windowFromDay || result.toDay !== point.evaluationDay ||
            result.okDays !== point.minimumOkDays ||
            [result.strategyNetReturn, result.benchmarkReturn, result.excessReturn].some(
              (value) => typeof value !== "number" || !Number.isFinite(value) || value < -1 || value > 100
            ) || Math.abs(result.strategyNetReturn - result.benchmarkReturn - result.excessReturn) > 1e-9) {
          throw new Error("ALPHA_LAB_RESULT_INVALID");
        }
      }
      if (point.status === "WITHHELD" && !["DATE_UNKNOWN", "CLOCK_INVALID", "SCHEDULE_UNVERIFIED", "CHAIN_UNVERIFIED", "TOO_FEW_DAYS", "NO_DATA_DAYS", "GAP_MARKETS", "RECORDING_STALE", "SUMMARY_INVALID"].includes(point.reasonCode)) {
        throw new Error("ALPHA_LAB_REASON_INVALID");
      }
      if (point.status === "PUBLISHED" && earlierNotDue) throw new Error("ALPHA_LAB_POINT_ORDER_INVALID");
      if (point.status === "NOT_DUE") earlierNotDue = true;
      previousDay = point.evaluationDay;
    }
  }
  assertNoReturnsOutsidePublished(snapshot);
  return JSON.stringify(snapshot, null, 2) + "\n";
}

function runCli(argv = process.argv.slice(2), io = process) {
  if (argv.length !== 1) {
    io.stderr.write("Usage: node scripts/alpha-lab/status-export-v2.js <input-json>\n");
    return 2;
  }
  try {
    const fs = require("node:fs");
    const inputs = JSON.parse(fs.readFileSync(argv[0], "utf8"));
    if (typeof inputs.registryPath !== "string" || typeof inputs.cohortUniversePath !== "string") {
      throw new Error("STATUS_V2_INPUT_PATH_REQUIRED");
    }
    const { readRegistry } = require("./registry.js");
    const { registryPath, checkpointPath, cohortUniversePath, schedulePath, ...builderInputs } = inputs;
    let scheduleBytes = null;
    if (typeof schedulePath === "string") {
      try { scheduleBytes = fs.readFileSync(schedulePath); } catch { /* The builder emits SCHEDULE_UNVERIFIED. */ }
    }
    const normalizedInputs = {
      ...builderInputs,
      registryState: readRegistry(registryPath, checkpointPath),
      cohortUniverseBytes: fs.readFileSync(cohortUniversePath),
      scheduleBytes,
    };
    io.stdout.write(serializeStatusV2(buildStatusV2(normalizedInputs)));
    return 0;
  } catch (error) {
    io.stderr.write((error.message || "STATUS_V2_ERROR") + "\n");
    return 1;
  }
}

if (require.main === module) process.exitCode = runCli();

module.exports = { BUILDER_INPUT_KEYS, COHORT_UNIVERSE_SHA256, runCli, assertNoReturnsOutsidePublished, canonical, parseCohortUniverse,
  parseSchedule, verifyScheduleEvidence, verifyObservation, evaluatePoint, findReview, buildStatusV2, serializeStatusV2 };
