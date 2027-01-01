#!/usr/bin/env node
"use strict";

// Registered forward breadth study. The market set and every decision rule are
// frozen to the pre-registration and its staged-looks amendment. This tool has
// no order path and never reads the historical discovery snapshot at runtime.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST_SIGNAL_DAY = "2026-12-05";
const FIRST_HELD_DAY = "2026-12-06";
const UPBIT_DAILY_CANDLES = "https://api.upbit.com/v1/candles/days";
const PAGE_SIZE = 200;
const MIN_HISTORY_CANDLES = 90;
const MIN_ELIGIBLE_MARKETS = 10;
const SEED = 20261206;
const PLACEBO_SCHEDULES = 10000;
const COST_RATE = 0.0015;
const STRESS_COST_RATE = 0.003;
// The registration counts an equal drawdown against the filter. Two drawdowns over the same fall are the same number, but the
// last digits of their floating point values differ (about 1e-16), so a closer pair than this is equal.
const SAME_DRAWDOWN = 1e-12;
const LOOK_ORDER = Object.freeze(["L30", "L60", "L90", "L183"]);
const LEDGER_MARKER_START = "<!-- NUSA_BREADTH_LOOK_LEDGER_V1";
const LEDGER_MARKER_END = "NUSA_BREADTH_LOOK_LEDGER_V1 -->";
const LEDGER_REPOSITORY = "cinamoncandy/NUSA";
const BREADTH_WORKFLOW_PATH = ".github/workflows/research-breadth-look.yml";
const BREADTH_WORKFLOW_NAME = "Registered breadth staged look";
const BREADTH_JOB_PREFIX = "Breadth look ";
const BREADTH_COMPUTE_STEP = "Compute the registered look once";
const RESULT_RETENTION_MS = 90 * DAY_MS;
// Upbit answers 404 for every candle of a market once it is delisted, also for the days before. The registered rule keeps the
// loss of a delisted market in the result, so its candles are kept here on its last trading day (amendment of 2026-12-28).
const DELISTED_ARCHIVE_DIRECTORY = path.join(__dirname, "breadth-delisted");
const DELISTED_ARCHIVE_KIND = "BREADTH_DELISTED_MARKET_CANDLES";
// The announced end of trading per market. A look accepts an archive only for a market listed here and only if it was kept on that
// day before trading ended; another market or date is a reviewed change of this list.
const DELISTED_TRADING_END = Object.freeze({
  "KRW-WAVES": "2027-01-11T06:00:00.000Z",
  "KRW-AHT": "2027-01-18T06:00:00.000Z",
});

// Static membership copied from the registered discovery/forward pool union,
// with KRW-BTC added as required by the pre-registration.
const MARKETS = Object.freeze([
  "KRW-1INCH", "KRW-A", "KRW-AAVE", "KRW-ADA", "KRW-AHT", "KRW-APT", "KRW-ARB", "KRW-ARK", "KRW-ATOM", "KRW-AVAX",
  "KRW-AWE", "KRW-AXS", "KRW-BCH", "KRW-BSV", "KRW-BTC", "KRW-CBK", "KRW-CELO", "KRW-DKA", "KRW-DOT", "KRW-EGLD",
  "KRW-ETC", "KRW-ETH", "KRW-FCT2", "KRW-GAME2", "KRW-GAS", "KRW-GMT", "KRW-HIVE", "KRW-HUNT", "KRW-IQ", "KRW-KAVA",
  "KRW-KNC", "KRW-LINK", "KRW-LSK", "KRW-MANA", "KRW-MASK", "KRW-MTL", "KRW-MVL", "KRW-NEAR", "KRW-NEO", "KRW-ORBS",
  "KRW-POL", "KRW-PUNDIX", "KRW-QTUM", "KRW-SAND", "KRW-SC", "KRW-SHIB", "KRW-SOL", "KRW-STRAX", "KRW-STX", "KRW-TFUEL",
  "KRW-THETA", "KRW-TOKAMAK", "KRW-WAVES", "KRW-XEC", "KRW-XRP", "KRW-XTZ",
]);

const LOOKS = Object.freeze({
  L30: Object.freeze({ heldDays: 30, lastHeldDay: "2027-01-04", runAt: "2027-01-05T03:00:00.000Z", early: true }),
  L60: Object.freeze({ heldDays: 60, lastHeldDay: "2027-02-03", runAt: "2027-02-04T03:00:00.000Z", early: true }),
  L90: Object.freeze({ heldDays: 90, lastHeldDay: "2027-03-05", runAt: "2027-03-07T03:00:00.000Z", early: false }),
  L183: Object.freeze({ heldDays: 183, lastHeldDay: "2027-06-06", runAt: "2027-06-07T03:00:00.000Z", early: false }),
});

const TWO32 = 0x100000000n;

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function serializeJson(value) {
  return JSON.stringify(value, (_key, item) => {
    if (item === Infinity) return "Infinity";
    if (item === -Infinity) return "-Infinity";
    if (typeof item === "number" && !Number.isFinite(item)) return null;
    return item;
  }, 2) + "\n";
}

function hashedEnvelope(payload) {
  return { sha256: sha256(serializeJson(payload)), payload };
}

function verifyEnvelope(envelope, label) {
  if (!envelope || typeof envelope !== "object" || !envelope.payload || typeof envelope.payload !== "object") {
    throw new Error(`${label}_INVALID_ENVELOPE`);
  }
  const actual = sha256(serializeJson(envelope.payload));
  if (typeof envelope.sha256 !== "string" || actual !== envelope.sha256) throw new Error(`${label}_HASH_MISMATCH`);
  return envelope.payload;
}

function isSha256(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function validateSourceRun(run, repository = LEDGER_REPOSITORY) {
  if (!run || typeof run !== "object") throw new Error("BREADTH_SOURCE_RUN_INVALID");
  if (run.event !== "workflow_dispatch"
    || run.path !== BREADTH_WORKFLOW_PATH
    || run.name !== BREADTH_WORKFLOW_NAME
    || run.head_branch !== "main"
    || run.head_repository?.full_name !== repository
    || run.status !== "completed"
    || !Number.isSafeInteger(run.id)
    || run.id <= 0
    || typeof run.head_sha !== "string"
    || !/^[0-9a-f]{40}$/i.test(run.head_sha)
    || typeof run.conclusion !== "string") {
    throw new Error("BREADTH_SOURCE_RUN_PROVENANCE_INVALID");
  }
  return run;
}

function validatedMainSha(sourceRun) {
  const sha = sourceRun?.validatedMainSha;
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/i.test(sha)) {
    throw new Error("BREADTH_SOURCE_MAIN_SHA_INVALID");
  }
  return sha;
}

function validOutcomeForLook(lookName, outcome) {
  if (lookName === "L30" || lookName === "L60") {
    return ["NO_INFORMATION_YET", "CONTINUE", "FAIL_EARLY"].includes(outcome);
  }
  return ["PASS", "DEFENSIVE_ONLY_PASS", "NOT_INFORMATIVE", "FAIL"].includes(outcome);
}

function createResultLedgerRecord({ lookName, manifestEnvelope, resultEnvelope, sourceRun, recordedAt = new Date().toISOString() }) {
  assertLookName(lookName);
  validateSourceRun(sourceRun);
  const validatedDefaultBranchSha = validatedMainSha(sourceRun);
  const manifest = verifyEnvelope(manifestEnvelope, "LEDGER_MANIFEST");
  const result = verifyEnvelope(resultEnvelope, "LEDGER_RESULT");
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.files)) throw new Error("BREADTH_LEDGER_MANIFEST_INVALID");
  if (result.schemaVersion !== 1
    || result.study !== "RESEARCH_PREREG_BREADTH_FILTER_2026-11-25"
    || result.look !== lookName
    || result.runAt !== LOOKS[lookName].runAt
    || result.manifestSha256 !== manifestEnvelope.sha256
    || !validOutcomeForLook(lookName, result.outcome)) {
    throw new Error("BREADTH_LEDGER_RESULT_CONTRACT_INVALID");
  }
  const record = {
    schemaVersion: 1,
    state: "RESULT",
    study: "RESEARCH_PREREG_BREADTH_FILTER_2026-11-25",
    look: lookName,
    outcome: result.outcome,
    sourceRunId: String(sourceRun.id),
    sourceRunConclusion: sourceRun.conclusion,
    sourceHeadSha: sourceRun.head_sha,
    validatedMainSha: validatedDefaultBranchSha,
    sourceHeadBranch: sourceRun.head_branch,
    sourceRepository: sourceRun.head_repository.full_name,
    sourceWorkflowPath: sourceRun.path,
    sourceWorkflowName: sourceRun.name,
    recordedAt,
    manifestSha256: manifestEnvelope.sha256,
    resultSha256: sha256(serializeJson(result)),
    result,
  };
  validateLedgerRecord(record);
  return record;
}

function createIndeterminateLedgerRecord({ lookName, sourceRun, reason, recordedAt = new Date().toISOString() }) {
  assertLookName(lookName);
  validateSourceRun(sourceRun);
  const validatedDefaultBranchSha = validatedMainSha(sourceRun);
  if (!["RESULT_ARTIFACT_MISSING", "RESULT_ARTIFACT_INVALID"].includes(reason)) {
    throw new Error("BREADTH_LEDGER_INDETERMINATE_REASON_INVALID");
  }
  const record = {
    schemaVersion: 1,
    state: "INDETERMINATE",
    study: "RESEARCH_PREREG_BREADTH_FILTER_2026-11-25",
    look: lookName,
    outcome: "UNKNOWN",
    reason,
    sourceRunId: String(sourceRun.id),
    sourceRunConclusion: sourceRun.conclusion,
    sourceHeadSha: sourceRun.head_sha,
    validatedMainSha: validatedDefaultBranchSha,
    sourceHeadBranch: sourceRun.head_branch,
    sourceRepository: sourceRun.head_repository.full_name,
    sourceWorkflowPath: sourceRun.path,
    sourceWorkflowName: sourceRun.name,
    recordedAt,
  };
  validateLedgerRecord(record);
  return record;
}

function validateLedgerRecord(record) {
  if (!record || typeof record !== "object" || record.schemaVersion !== 1
    || record.study !== "RESEARCH_PREREG_BREADTH_FILTER_2026-11-25"
    || !Object.prototype.hasOwnProperty.call(LOOKS, record.look)
    || typeof record.sourceRunId !== "string"
    || !/^[1-9][0-9]*$/.test(record.sourceRunId)
    || !Number.isSafeInteger(Number(record.sourceRunId))
    || typeof record.sourceRunConclusion !== "string"
    || !/^[0-9a-f]{40}$/i.test(record.sourceHeadSha ?? "")
    || !/^[0-9a-f]{40}$/i.test(record.validatedMainSha ?? "")
    || record.sourceHeadBranch !== "main"
    || record.sourceRepository !== LEDGER_REPOSITORY
    || record.sourceWorkflowPath !== BREADTH_WORKFLOW_PATH
    || record.sourceWorkflowName !== BREADTH_WORKFLOW_NAME
    || !Number.isFinite(Date.parse(record.recordedAt))) {
    throw new Error("BREADTH_LEDGER_RECORD_INVALID");
  }
  if (record.state === "INDETERMINATE") {
    if (record.outcome !== "UNKNOWN"
      || !["RESULT_ARTIFACT_MISSING", "RESULT_ARTIFACT_INVALID"].includes(record.reason)) {
      throw new Error("BREADTH_LEDGER_INDETERMINATE_INVALID");
    }
    return record;
  }
  if (record.state !== "RESULT"
    || !validOutcomeForLook(record.look, record.outcome)
    || !record.result || typeof record.result !== "object"
    || record.result.look !== record.look
    || record.result.outcome !== record.outcome
    || record.result.runAt !== LOOKS[record.look].runAt
    || record.result.manifestSha256 !== record.manifestSha256
    || !isSha256(record.manifestSha256)
    || !isSha256(record.resultSha256)
    || sha256(serializeJson(record.result)) !== record.resultSha256) {
    throw new Error("BREADTH_LEDGER_RESULT_INVALID");
  }
  return record;
}

function parseLedgerComments(comments) {
  if (!Array.isArray(comments)) throw new Error("BREADTH_LEDGER_COMMENTS_INVALID");
  const records = [];
  for (const comment of comments) {
    if (comment?.user?.login !== "github-actions[bot]" || typeof comment.body !== "string") continue;
    const start = comment.body.indexOf(LEDGER_MARKER_START);
    if (start < 0) continue;
    if (comment.body.indexOf(LEDGER_MARKER_START, start + LEDGER_MARKER_START.length) >= 0) {
      throw new Error("BREADTH_LEDGER_COMMENT_DUPLICATE_MARKER");
    }
    const jsonStart = comment.body.indexOf("\n", start + LEDGER_MARKER_START.length);
    const end = comment.body.indexOf(`\n${LEDGER_MARKER_END}`, jsonStart + 1);
    if (jsonStart < 0 || end < 0) throw new Error("BREADTH_LEDGER_COMMENT_MARKER_INVALID");
    let record;
    try {
      record = JSON.parse(comment.body.slice(jsonStart + 1, end));
    } catch {
      throw new Error("BREADTH_LEDGER_COMMENT_JSON_INVALID");
    }
    records.push(validateLedgerRecord(record));
  }
  return records;
}

function validateLookProgress(lookName, records, now = Date.now()) {
  assertLookName(lookName);
  if (!Array.isArray(records)) throw new Error("BREADTH_LEDGER_RECORDS_INVALID");
  const byLook = new Map();
  const bySourceRun = new Set();
  for (const rawRecord of records) {
    const record = validateLedgerRecord(rawRecord);
    if (byLook.has(record.look) || bySourceRun.has(record.sourceRunId)) {
      throw new Error("BREADTH_LEDGER_DUPLICATE_LOOK_OR_RUN");
    }
    byLook.set(record.look, record);
    bySourceRun.add(record.sourceRunId);
  }

  for (let index = 0; index < LOOK_ORDER.length; index += 1) {
    const priorLook = LOOK_ORDER[index];
    const prior = byLook.get(priorLook);
    if (!prior) {
      if (LOOK_ORDER.slice(index + 1).some((laterLook) => byLook.has(laterLook))) {
        throw new Error("BREADTH_LEDGER_STAGE_GAP");
      }
      break;
    }
    if (prior.state === "INDETERMINATE") throw new Error("BREADTH_LEDGER_INDETERMINATE_BLOCKS_STUDY");
    const allowedToContinue = index < 2
      ? ["NO_INFORMATION_YET", "CONTINUE"].includes(prior.outcome)
      : index === 2
        ? ["PASS", "DEFENSIVE_ONLY_PASS", "NOT_INFORMATIVE"].includes(prior.outcome)
        : false;
    if (!allowedToContinue && index < LOOK_ORDER.length - 1) throw new Error("BREADTH_LEDGER_PRIOR_LOOK_TERMINATED_STUDY");
  }

  if (byLook.has(lookName)) throw new Error("BREADTH_LOOK_RESULT_ALREADY_EXISTS");
  const nextLook = LOOK_ORDER.find((candidate) => !byLook.has(candidate));
  if (nextLook !== lookName) throw new Error("BREADTH_LOOK_PREVIOUS_STAGE_REQUIRED");
  if (Number(now) >= Date.parse(LOOKS[lookName].runAt) + RESULT_RETENTION_MS) {
    throw new Error("BREADTH_LOOK_LEDGER_ARCHIVE_WINDOW_CLOSED");
  }
  return { look: lookName, allowed: true, priorResults: [...byLook.keys()] };
}

function validatePriorComputations(lookName, runs, currentRunId) {
  assertLookName(lookName);
  if (!Array.isArray(runs)) throw new Error("BREADTH_WORKFLOW_RUNS_INVALID");
  for (const entry of runs) {
    const run = entry?.run;
    if (!run || String(run.id) === String(currentRunId)) continue;
    const matchingJobs = (Array.isArray(entry.jobs) ? entry.jobs : [])
      .filter((job) => job.name === `${BREADTH_JOB_PREFIX}${lookName}`);
    if (matchingJobs.length === 0) continue;
    validateSourceRun(run);
    if (matchingJobs.length > 1) throw new Error("BREADTH_PRIOR_COMPUTATION_JOB_DUPLICATE");
    const job = matchingJobs[0];
    if (job.status === "queued" || job.status === "in_progress") throw new Error("BREADTH_PRIOR_COMPUTATION_STILL_ACTIVE");
    if (!Array.isArray(job.steps)) throw new Error("BREADTH_PRIOR_COMPUTATION_STEPS_UNKNOWN");
    const compute = job.steps.find((step) => step.name === BREADTH_COMPUTE_STEP);
    // A job canceled before GitHub reports any step can have no compute step.
    // Treat only that explicit pre-compute cancellation as non-participating;
    // unknown successful/failed job shapes remain fail-closed.
    if (!compute) {
      if (job.conclusion === "cancelled") continue;
      throw new Error("BREADTH_PRIOR_COMPUTATION_STEP_UNKNOWN");
    }
    // Once the compute step was entered, its outcome may be uncertain unless
    // the writer has archived a result or an INDETERMINATE record. A failed or
    // cancelled compute step must not be treated like a pre-compute fetch
    // failure; the ledger writer will record UNKNOWN if no valid artifact exists.
    if (compute.conclusion !== "skipped") {
      throw new Error("BREADTH_PRIOR_COMPUTATION_NEEDS_LEDGER");
    }
  }
  return true;
}

function formatLedgerComment(record) {
  validateLedgerRecord(record);
  const statusText = record.state === "RESULT"
    ? `**Outcome:** \`${record.outcome}\`\n\n**Result SHA-256:** \`${record.resultSha256}\``
    : `**Outcome:** \`UNKNOWN\` (fail closed)\n\n**Reason:** \`${record.reason}\``;
  return [
    `Breadth staged-look record for \`${record.look}\`. This append-only record gates later looks and survives run-artifact expiry. Repository administrators can edit or delete PR comments; guards fail closed on detectable corruption, gaps or duplicates, and refuse an unarchived look after the 90-day recovery window.`,
    "",
    statusText,
    "",
    `**Source run:** https://github.com/${record.sourceRepository}/actions/runs/${record.sourceRunId} (head \`${record.sourceHeadSha}\`, conclusion \`${record.sourceRunConclusion}\`)`,
    `**Validated default-branch head:** \`${record.validatedMainSha}\` (source head must be its ancestor)`,
    `**Manifest SHA-256:** \`${record.manifestSha256 ?? "unavailable"}\``,
    "",
    `${LEDGER_MARKER_START}\n${JSON.stringify(record)}\n${LEDGER_MARKER_END}`,
  ].join("\n");
}

function readJsonFile(filePath, label) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    throw new Error(`${label}_JSON_INVALID`);
  }
}

function dateMs(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("INVALID_UTC_DAY");
  const result = Date.parse(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(result) || new Date(result).toISOString().slice(0, 10) !== date) throw new Error("INVALID_UTC_DAY");
  return result;
}

function addDays(date, amount) {
  return new Date(dateMs(date) + amount * DAY_MS).toISOString().slice(0, 10);
}

function assertLookName(lookName) {
  if (!Object.prototype.hasOwnProperty.call(LOOKS, lookName)) throw new Error("UNKNOWN_LOOK");
  return LOOKS[lookName];
}

function assertLookTime(lookName) {
  const look = assertLookName(lookName);
  if (Date.now() < Date.parse(look.runAt)) throw new Error("LOOK_NOT_YET_OPEN");
  return look;
}

function isClosedDay(date, fetchedAtMs) {
  return dateMs(date) + DAY_MS <= fetchedAtMs;
}

function normalizeCandle(candle) {
  if (!candle || typeof candle !== "object") return null;
  const rawDate = candle.candle_date_time_utc;
  const date = typeof rawDate === "string" ? rawDate.slice(0, 10) : candle.date;
  const close = typeof candle.trade_price === "number" ? candle.trade_price : candle.close;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  if (typeof close !== "number" || !Number.isFinite(close) || close <= 0) return null;
  dateMs(date);
  return { date, close };
}

function mulberry32(seed) {
  let state = seed | 0;
  return function nextUint32() {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return (value ^ (value >>> 14)) >>> 0;
  };
}

function eligibleMarketsForSignal(marketCandles, signalDay, excludedMarkets = new Set()) {
  const signalMs = dateMs(signalDay);
  const startDay = addDays(signalDay, -49);
  const eligible = [];
  for (const market of MARKETS) {
    if (excludedMarkets.has(market)) continue;
    const candles = marketCandles.get(market);
    if (!candles) continue;
    const close = candles.get(signalDay);
    if (!Number.isFinite(close)) continue;
    let historyCount = 0;
    for (const day of candles.keys()) if (dateMs(day) <= signalMs) historyCount += 1;
    if (historyCount < MIN_HISTORY_CANDLES) continue;
    let sum = 0;
    let complete = true;
    for (let offset = 0; offset < 50; offset += 1) {
      const day = addDays(startDay, offset);
      const value = candles.get(day);
      if (!Number.isFinite(value)) {
        complete = false;
        break;
      }
      sum += value;
    }
    if (!complete) continue;
    eligible.push({ market, close, aboveAverage: close > sum / 50 });
  }
  return eligible;
}

function buildSeries(marketCandles, lookName, { excludedMarkets = new Set() } = {}) {
  assertLookTime(lookName);
  const look = assertLookName(lookName);
  const permanentlyExcluded = new Set(excludedMarkets);
  const days = [];
  for (let index = 0; index < look.heldDays; index += 1) {
    const signalDay = addDays(FIRST_SIGNAL_DAY, index);
    const heldDay = addDays(FIRST_HELD_DAY, index);
    const eligible = eligibleMarketsForSignal(marketCandles, signalDay, permanentlyExcluded);
    if (eligible.length < MIN_ELIGIBLE_MARKETS) {
      for (const item of eligible) {
        if (!Number.isFinite(marketCandles.get(item.market).get(heldDay))) permanentlyExcluded.add(item.market);
      }
      days.push({ signalDay, heldDay, eligibleCount: eligible.length, available: false, invested: false, dailyReturn: 0 });
      continue;
    }
    const breadth = eligible.filter((market) => market.aboveAverage).length / eligible.length;
    let sumReturn = 0;
    for (const item of eligible) {
      const nextClose = marketCandles.get(item.market).get(heldDay);
      if (!Number.isFinite(nextClose)) {
        // A missing D+1 candle is held flat for that day and removed thereafter.
        permanentlyExcluded.add(item.market);
      } else {
        sumReturn += nextClose / item.close - 1;
      }
    }
    days.push({
      signalDay,
      heldDay,
      eligibleCount: eligible.length,
      available: true,
      breadth,
      invested: breadth >= 0.5,
      dailyReturn: sumReturn / eligible.length,
    });
  }
  return days;
}

function equityCurve(days, mask, costRate, { benchmark = false } = {}) {
  if (!Array.isArray(days) || !Array.isArray(mask) || days.length !== mask.length) throw new Error("CURVE_INPUT_MISMATCH");
  let equity = 1;
  let previousPosition = 0;
  const values = [];
  for (let index = 0; index < days.length; index += 1) {
    const day = days[index];
    const wantsPosition = benchmark ? day.available : Boolean(mask[index] && day.available);
    if (benchmark && index === 0) equity *= 1 - costRate;
    if (!benchmark) equity *= 1 - costRate * Math.abs(Number(wantsPosition) - previousPosition);
    previousPosition = Number(wantsPosition);
    if (wantsPosition) equity *= 1 + day.dailyReturn;
    values.push(equity);
  }
  return values;
}

function curveStatistics(curve) {
  let peak = 1;
  let maxDrawdown = 0;
  for (const equity of curve) {
    if (equity > peak) peak = equity;
    if (peak > 0) maxDrawdown = Math.max(maxDrawdown, 1 - equity / peak);
  }
  const netReturn = (curve.length ? curve[curve.length - 1] : 1) - 1;
  const returnPerDrawdown = maxDrawdown > 0 ? netReturn / maxDrawdown : netReturn > 0 ? Infinity : -Infinity;
  return { netReturn, maxDrawdown, returnPerDrawdown };
}

function isSmallerDrawdown(drawdown, other) {
  return drawdown < other - SAME_DRAWDOWN;
}

function countValidSchedules(availability, index, investedRemaining, switchesRemaining, previousState, memo) {
  const key = `${index}|${investedRemaining}|${switchesRemaining}|${previousState}`;
  if (memo.has(key)) return memo.get(key);
  if (index === availability.length) {
    const result = investedRemaining === 0 && switchesRemaining === 0 ? 1n : 0n;
    memo.set(key, result);
    return result;
  }
  let total = 0n;
  for (const state of [0, 1]) {
    if (state === 1 && !availability[index]) continue;
    const nextInvested = investedRemaining - state;
    const nextSwitches = switchesRemaining - Number(state !== previousState);
    if (nextInvested < 0 || nextSwitches < 0) continue;
    total += countValidSchedules(availability, index + 1, nextInvested, nextSwitches, state, memo);
  }
  memo.set(key, total);
  return total;
}

function drawSchedule(availability, investedDays, switches, randomUint32, memo) {
  const total = countValidSchedules(availability, 0, investedDays, switches, 0, memo);
  if (total === 0n) throw new Error("NO_PLACEBO_SCHEDULES_MATCH_REGISTERED_COUNTS");
  const mask = [];
  let previousState = 0;
  let investedRemaining = investedDays;
  let switchesRemaining = switches;
  for (let index = 0; index < availability.length; index += 1) {
    // One raw 32-bit Mulberry32 draw is consumed per held-day step.
    const draw = BigInt(randomUint32());
    const choices = [];
    for (const state of [0, 1]) {
      if (state === 1 && !availability[index]) continue;
      const nextInvested = investedRemaining - state;
      const nextSwitches = switchesRemaining - Number(state !== previousState);
      if (nextInvested < 0 || nextSwitches < 0) continue;
      const ways = countValidSchedules(availability, index + 1, nextInvested, nextSwitches, state, memo);
      if (ways > 0n) choices.push({ state, ways, nextInvested, nextSwitches });
    }
    if (choices.length === 0) throw new Error("NO_PLACEBO_SCHEDULES_MATCH_REGISTERED_COUNTS");
    let stateChoice = choices[0];
    if (choices.length > 1) {
      const choiceTotal = choices.reduce((sum, choice) => sum + choice.ways, 0n);
      const ticket = draw * choiceTotal / TWO32;
      stateChoice = ticket < choices[0].ways ? choices[0] : choices[1];
    }
    mask.push(Boolean(stateChoice.state));
    previousState = stateChoice.state;
    investedRemaining = stateChoice.nextInvested;
    switchesRemaining = stateChoice.nextSwitches;
  }
  return mask;
}

function countSwitches(mask) {
  let count = 0;
  let previousState = false; // The registered strategy and every placebo start in cash.
  for (const rawState of mask) {
    const state = Boolean(rawState);
    if (state !== previousState) count += 1;
    previousState = state;
  }
  return count;
}

function evaluateConditions(days, filteredCurve, benchmarkCurve, filteredStressCurve, benchmarkStressCurve) {
  const filter = curveStatistics(filteredCurve);
  const benchmark = curveStatistics(benchmarkCurve);
  const filteredStress = curveStatistics(filteredStressCurve);
  const benchmarkStress = curveStatistics(benchmarkStressCurve);
  const investedDays = days.reduce((count, day) => count + Number(day.invested), 0);
  const activity = days.length ? investedDays / days.length : 0;
  const switches = countSwitches(days.map((day) => day.invested));
  const availability = days.map((day) => day.available);
  const random = mulberry32(SEED);
  const memo = new Map();
  const filterMdd = curveStatistics(filteredCurve).maxDrawdown;
  let placeboWins = 0;
  for (let index = 0; index < PLACEBO_SCHEDULES; index += 1) {
    const schedule = drawSchedule(availability, investedDays, switches, random, memo);
    const placeboMdd = curveStatistics(equityCurve(days, schedule, COST_RATE)).maxDrawdown;
    if (isSmallerDrawdown(filterMdd, placeboMdd)) placeboWins += 1;
  }
  const conditions = {
    condition1: filter.maxDrawdown <= 0.7 * benchmark.maxDrawdown,
    condition2: benchmark.netReturn > 0 ? filter.netReturn >= 0.5 * benchmark.netReturn : filter.netReturn >= benchmark.netReturn,
    condition3: benchmark.netReturn > 0 && filter.netReturn > 0
      ? filter.returnPerDrawdown > benchmark.returnPerDrawdown
      : filter.netReturn >= benchmark.netReturn,
    condition4: filteredStress.netReturn >= benchmarkStress.netReturn,
    condition5: placeboWins >= 9500,
    condition6: activity >= 0.2 && activity <= 0.9,
    condition7: benchmark.netReturn >= 0 || filter.netReturn > -0.5 * Math.abs(benchmark.netReturn),
  };
  return {
    metrics: {
      filter,
      benchmark,
      stress: { filterNetReturn: filteredStress.netReturn, benchmarkNetReturn: benchmarkStress.netReturn },
      activity,
      investedDays,
      switches,
      placeboWins,
      placeboSchedules: PLACEBO_SCHEDULES,
      placeboSeed: SEED,
      placeboDrawsPerScheduleStep: days.length,
      eligibleSignalDays: days.reduce((count, day) => count + Number(day.available), 0),
    },
    conditions,
    allConditionsPass: Object.values(conditions).every(Boolean),
  };
}

function evaluateLook(days, lookName) {
  assertLookTime(lookName);
  const look = assertLookName(lookName);
  if (!Array.isArray(days) || days.length !== look.heldDays) throw new Error("LOOK_WINDOW_LENGTH_MISMATCH");
  const filteredMask = days.map((day) => Boolean(day.invested && day.available));
  const filteredCurve = equityCurve(days, filteredMask, COST_RATE);
  const benchmarkCurve = equityCurve(days, days.map(() => true), COST_RATE, { benchmark: true });
  const filteredStressCurve = equityCurve(days, filteredMask, STRESS_COST_RATE);
  const benchmarkStressCurve = equityCurve(days, days.map(() => true), STRESS_COST_RATE, { benchmark: true });
  const filter = curveStatistics(filteredCurve);
  const benchmark = curveStatistics(benchmarkCurve);
  const eligibleSignalDays = days.reduce((count, day) => count + Number(day.available), 0);

  if (look.early) {
    let outcome;
    let reason;
    if (benchmark.maxDrawdown < 0.1) {
      outcome = "NO_INFORMATION_YET";
      reason = "BENCHMARK_DRAWDOWN_BELOW_EARLY_THRESHOLD";
    } else if (!isSmallerDrawdown(filter.maxDrawdown, benchmark.maxDrawdown)) {
      outcome = "FAIL_EARLY";
      reason = "FILTER_DRAWDOWN_NOT_SMALLER_THAN_BENCHMARK";
    } else if (lookName === "L60" && days.filter((day) => day.invested).length / days.length < 0.1) {
      outcome = "FAIL_EARLY";
      reason = "FILTER_ACTIVITY_BELOW_EARLY_THRESHOLD";
    } else {
      outcome = "CONTINUE";
      reason = "EARLY_LOOK_DID_NOT_REJECT";
    }
    return { look: lookName, outcome, reason, stage: "EARLY_REJECT_ONLY", decisive: outcome === "FAIL_EARLY" };
  }

  const evaluated = evaluateConditions(days, filteredCurve, benchmarkCurve, filteredStressCurve, benchmarkStressCurve);
  const minimumEligibleDays = lookName === "L90" ? 75 : 150;
  const notInformative = benchmark.maxDrawdown < 0.2 || eligibleSignalDays < minimumEligibleDays;
  let outcome;
  if (notInformative) outcome = "NOT_INFORMATIVE";
  else if (evaluated.allConditionsPass && benchmark.netReturn < 0) outcome = "DEFENSIVE_ONLY_PASS";
  else if (evaluated.allConditionsPass) outcome = "PASS";
  else outcome = "FAIL";
  const l90Pass = outcome === "PASS" || outcome === "DEFENSIVE_ONLY_PASS";
  const stage = lookName === "L90"
    ? l90Pass ? "PROVISIONAL_REQUIRES_L183_CONFIRMATION"
      : outcome === "NOT_INFORMATIVE" ? "CONTINUES_TO_L183"
        : "STUDY_ENDS_AT_L90"
    : outcome === "NOT_INFORMATIVE" ? "L183_FINAL_LOOK_NOT_INFORMATIVE" : "L183_FINAL_CONFIRMATION_OR_DECISION";
  return {
    look: lookName,
    outcome,
    stage,
    provisional: lookName === "L90" && l90Pass,
    confirmationRequired: lookName === "L90" && l90Pass ? "L183" : null,
    decisive: !notInformative,
    conditionsDecisive: !notInformative,
    metrics: evaluated.metrics,
    conditions: evaluated.conditions,
  };
}

function parseCandleFile(buffer, fetchedAtMs, lastHeldDay) {
  const raw = JSON.parse(buffer.toString("utf8"));
  if (!Array.isArray(raw)) throw new Error("CANDLE_FILE_INVALID");
  const map = new Map();
  for (const row of raw) {
    const candle = normalizeCandle(row);
    if (!candle) throw new Error("CANDLE_FILE_ROW_INVALID");
    if (candle.date > lastHeldDay) throw new Error("CANDLE_AFTER_LOOK_WINDOW");
    if (!isClosedDay(candle.date, fetchedAtMs)) continue;
    if (map.has(candle.date) && map.get(candle.date) !== candle.close) throw new Error("DUPLICATE_CANDLE_CONFLICT");
    map.set(candle.date, candle.close);
  }
  return map;
}

function loadMarketData(directory, now, { minimumFetchAt = null, lastHeldDay } = {}) {
  const manifestBuffer = fs.readFileSync(path.join(directory, "manifest.json"));
  const manifestEnvelope = JSON.parse(manifestBuffer.toString("utf8"));
  const manifest = verifyEnvelope(manifestEnvelope, "MANIFEST");
  if (!manifest || typeof manifest.fetchedAt !== "string" || !Array.isArray(manifest.files)) throw new Error("MANIFEST_INVALID");
  if (manifest.schemaVersion !== 1) throw new Error("MANIFEST_SCHEMA_UNSUPPORTED");
  const fetchedAtMs = Date.parse(manifest.fetchedAt);
  if (!Number.isFinite(fetchedAtMs) || fetchedAtMs > Number(now)) throw new Error("MANIFEST_FETCH_TIME_INVALID");
  if (minimumFetchAt !== null && fetchedAtMs < Number(minimumFetchAt)) throw new Error("LOOK_REQUIRES_POST_RUN_FETCH");
  if (manifest.files.length !== MARKETS.length) throw new Error("MANIFEST_MARKET_SET_MISMATCH");
  const marketFiles = new Map(manifest.files.map((file) => [file.market, file]));
  if (marketFiles.size !== MARKETS.length || MARKETS.some((market) => !marketFiles.has(market))) throw new Error("MANIFEST_MARKET_SET_MISMATCH");
  const marketCandles = new Map();
  for (const market of MARKETS) {
    const file = marketFiles.get(market);
    if (file.file !== `candles/${market}.json` || typeof file.sha256 !== "string") throw new Error("MANIFEST_FILE_ENTRY_INVALID");
    const buffer = fs.readFileSync(path.join(directory, file.file));
    if (sha256(buffer) !== file.sha256) throw new Error("CANDLE_FILE_HASH_MISMATCH");
    marketCandles.set(market, parseCandleFile(buffer, fetchedAtMs, lastHeldDay));
  }
  return { manifest, manifestSha256: manifestEnvelope.sha256, marketCandles, fetchedAtMs };
}

async function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function requestPage(market, to, fetchImpl = globalThis.fetch) {
  const url = new URL(UPBIT_DAILY_CANDLES);
  url.searchParams.set("market", market);
  url.searchParams.set("to", to);
  url.searchParams.set("count", String(PAGE_SIZE));
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
    } catch (error) {
      if (attempt === 2) throw new Error("UPBIT_REQUEST_FAILED");
      await delay(500 * (attempt + 1));
      continue;
    }
    // A fixed registered market returning 404 is an incomplete dataset, not an
    // empty history. Fail the fetch so a partial universe cannot produce a look.
    if (response.status === 404) throw new Error("UPBIT_HTTP_404");
    if (response.status === 429 || response.status >= 500) {
      if (attempt === 2) throw new Error(`UPBIT_HTTP_${response.status}`);
      await delay(500 * (attempt + 1));
      continue;
    }
    if (!response.ok) throw new Error(`UPBIT_HTTP_${response.status}`);
    const body = await response.json();
    if (!Array.isArray(body)) throw new Error("UPBIT_RESPONSE_INVALID");
    return body;
  }
  throw new Error("UPBIT_REQUEST_FAILED");
}

async function fetchMarketCandles(market, fetchedAt, fetchImpl = globalThis.fetch, lookName) {
  const look = assertLookTime(lookName);
  const fetchedAtMs = Date.parse(fetchedAt);
  if (!Number.isFinite(fetchedAtMs) || fetchedAtMs < Date.parse(look.runAt)) throw new Error("LOOK_REQUIRES_POST_RUN_FETCH");
  if (fetchedAtMs > Date.now()) throw new Error("FETCH_TIME_IN_FUTURE");
  return collectClosedCandles(market, fetchedAtMs, look.lastHeldDay, fetchImpl);
}

async function collectClosedCandles(market, fetchedAtMs, lastDay, fetchImpl) {
  let cursor = `${addDays(lastDay, 1)}T00:00:00.000Z`;
  const candles = new Map();
  let previousOldest = null;
  while (true) {
    await delay(120);
    const page = await requestPage(market, cursor, fetchImpl);
    if (page.length === 0) break;
    if (page.length > PAGE_SIZE) throw new Error("UPBIT_PAGE_TOO_LARGE");
    const normalized = page.map(normalizeCandle).filter(Boolean);
    if (normalized.length !== page.length) throw new Error("UPBIT_PAGE_INVALID");
    if (page.some((row) => row.market !== undefined && row.market !== market)) throw new Error("UPBIT_MARKET_MISMATCH");
    if (normalized.some((candle) => candle.date > lastDay)) throw new Error("CANDLE_AFTER_LOOK_WINDOW");
    for (const candle of normalized) {
      if (!isClosedDay(candle.date, fetchedAtMs)) continue;
      if (candles.has(candle.date) && candles.get(candle.date) !== candle.close) throw new Error("UPBIT_DUPLICATE_CANDLE_CONFLICT");
      candles.set(candle.date, candle.close);
    }
    const oldestDate = normalized.reduce((oldest, candle) => candle.date < oldest ? candle.date : oldest, normalized[0].date);
    const historicalCount = [...candles.keys()].reduce((count, date) => count + Number(date <= FIRST_SIGNAL_DAY), 0);
    if (historicalCount >= MIN_HISTORY_CANDLES) break;
    if (oldestDate === previousOldest) throw new Error("UPBIT_PAGINATION_DID_NOT_ADVANCE");
    previousOldest = oldestDate;
    cursor = `${oldestDate}T00:00:00.000Z`;
  }
  if (candles.size === 0) throw new Error("UPBIT_EMPTY_MARKET_HISTORY");
  return [...candles.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([date, close]) => ({ date, close }));
}

/**
 * Keeps the closed daily candles of one registered market on its last trading day. Prints and returns no price.
 * The candle of that last day never closes under the registered rule, so the last kept day is the one before it.
 */
async function archiveDelistedMarket(market, lastTradingDay, filePath, { fetchImpl = globalThis.fetch } = {}) {
  if (!MARKETS.includes(market)) throw new Error("ARCHIVE_MARKET_NOT_REGISTERED");
  const fetchedAt = new Date().toISOString();
  if (fetchedAt.slice(0, 10) !== lastTradingDay) throw new Error("ARCHIVE_REQUIRES_LAST_TRADING_DAY");
  const candles = await collectClosedCandles(market, Date.parse(fetchedAt), addDays(lastTradingDay, -1), fetchImpl);
  const missingDays = missingCandleDays(candles);
  const envelope = hashedEnvelope({ schemaVersion: 1, kind: DELISTED_ARCHIVE_KIND, market, lastTradingDay, fetchedAt, source: UPBIT_DAILY_CANDLES, missingDays, candles });
  verifyDelistedArchive(envelope, market);
  fs.writeFileSync(filePath, serializeJson(envelope), { flag: "wx" });
  return { market, candles: candles.length, firstDay: candles[0].date, lastDay: candles.at(-1).date, missingDays, sha256: envelope.sha256 };
}

/** Days between the first and the last candle without one. Upbit writes no candle for a day without a trade, so a gap is named, not hidden. */
function missingCandleDays(candles) {
  const present = new Set(candles.map((candle) => candle.date));
  const missing = [];
  for (let day = candles[0].date; day < candles.at(-1).date; day = addDays(day, 1)) if (!present.has(day)) missing.push(day);
  return missing;
}

function verifyDelistedArchive(envelope, market) {
  const archive = verifyEnvelope(envelope, "DELISTED_ARCHIVE");
  const fetchedAtMs = Date.parse(archive.fetchedAt);
  if (archive.schemaVersion !== 1 || archive.kind !== DELISTED_ARCHIVE_KIND || archive.market !== market || archive.source !== UPBIT_DAILY_CANDLES
    || !Array.isArray(archive.candles) || !Array.isArray(archive.missingDays) || !Number.isFinite(fetchedAtMs) || fetchedAtMs > Date.now()
    || new Date(fetchedAtMs).toISOString().slice(0, 10) !== archive.lastTradingDay) throw new Error("DELISTED_ARCHIVE_INVALID");
  archive.candles.forEach((row, index) => {
    const candle = normalizeCandle(row);
    if (!candle || candle.date !== row.date || candle.close !== row.close || (index > 0 && row.date <= archive.candles[index - 1].date)) throw new Error("DELISTED_ARCHIVE_CANDLE_INVALID");
  });
  // An archive that stops earlier or starts later would drop held days or eligibility, possibly the loss itself, without a trace.
  if (archive.candles.at(-1)?.date !== addDays(archive.lastTradingDay, -1)
    || archive.candles.filter((candle) => candle.date <= FIRST_SIGNAL_DAY).length < MIN_HISTORY_CANDLES) throw new Error("DELISTED_ARCHIVE_INCOMPLETE");
  if (serializeJson(archive.missingDays) !== serializeJson(missingCandleDays(archive.candles))) throw new Error("DELISTED_ARCHIVE_GAP_NOT_NAMED");
  return archive;
}

function readDelistedArchive(directory, market, lastHeldDay) {
  const filePath = path.join(directory, `${market}.json`);
  if (!fs.existsSync(filePath)) return null;
  // Before the announced end of trading a 404 has another cause: the caller then fails with it instead of using the archive.
  const tradingEnd = DELISTED_TRADING_END[market];
  if (tradingEnd === undefined) throw new Error("DELISTED_ARCHIVE_NOT_REGISTERED");
  if (Date.now() < Date.parse(tradingEnd)) return null;
  const envelope = readJsonFile(filePath, "DELISTED_ARCHIVE");
  const archive = verifyDelistedArchive(envelope, market);
  if (archive.lastTradingDay !== tradingEnd.slice(0, 10) || Date.parse(archive.fetchedAt) >= Date.parse(tradingEnd)) throw new Error("DELISTED_ARCHIVE_NOT_REGISTERED");
  return {
    candles: archive.candles.filter((candle) => candle.date <= lastHeldDay),
    archive: { sha256: envelope.sha256, fetchedAt: archive.fetchedAt, lastTradingDay: archive.lastTradingDay, missingDays: archive.missingDays },
  };
}

async function fetchDataset(directory, { fetchImpl = globalThis.fetch, lookName = process.env.LOOK, archiveDirectory = DELISTED_ARCHIVE_DIRECTORY } = {}) {
  const look = assertLookTime(lookName);
  if (typeof fetchImpl !== "function") throw new Error("FETCH_UNAVAILABLE");
  const fetchedAt = new Date().toISOString();
  fs.mkdirSync(directory, { recursive: true });
  const manifestPath = path.join(directory, "manifest.json");
  if (fs.existsSync(manifestPath)) throw new Error("FETCH_MANIFEST_ALREADY_EXISTS");
  const candlesDirectory = path.join(directory, "candles");
  fs.mkdirSync(candlesDirectory, { recursive: true });
  const files = [];
  for (const market of MARKETS) {
    let candles;
    let archive;
    try {
      candles = await fetchMarketCandles(market, fetchedAt, fetchImpl, lookName);
    } catch (error) {
      // Only a market Upbit no longer knows may come from its archive; without one the look still fails.
      const kept = error.message === "UPBIT_HTTP_404" ? readDelistedArchive(archiveDirectory, market, look.lastHeldDay) : null;
      if (kept === null) throw error;
      ({ candles, archive } = kept);
    }
    const file = `candles/${market}.json`;
    const buffer = Buffer.from(serializeJson(candles));
    fs.writeFileSync(path.join(directory, file), buffer, { flag: "wx" });
    files.push({ market, file, sha256: sha256(buffer), ...(archive === undefined ? {} : { archive }) });
  }
  const envelope = hashedEnvelope({
    schemaVersion: 1,
    fetchedAt,
    source: UPBIT_DAILY_CANDLES,
    files,
  });
  fs.writeFileSync(manifestPath, serializeJson(envelope), { flag: "wx" });
  return { manifestPath, manifestSha256: envelope.sha256, fetchedAt };
}

function runLook(directory, lookName) {
  const now = Date.now();
  const look = assertLookTime(lookName);
  const resultDirectory = path.join(directory, "results");
  const resultPath = path.join(resultDirectory, `${lookName}.json`);
  if (fs.existsSync(resultPath)) throw new Error("LOOK_RESULT_ALREADY_EXISTS");
  const loaded = loadMarketData(directory, now, { minimumFetchAt: Date.parse(look.runAt), lastHeldDay: look.lastHeldDay });
  const days = buildSeries(loaded.marketCandles, lookName);
  const result = evaluateLook(days, lookName);
  const payload = {
    look: lookName,
    outcome: result.outcome,
    ...result,
    schemaVersion: 1,
    study: "RESEARCH_PREREG_BREADTH_FILTER_2026-11-25",
    runAt: look.runAt,
    computedAt: new Date(now).toISOString(),
    manifestSha256: loaded.manifestSha256,
  };
  const envelope = hashedEnvelope(payload);
  fs.mkdirSync(resultDirectory, { recursive: true });
  fs.writeFileSync(resultPath, serializeJson(envelope), { flag: "wx" });
  return { resultPath, envelope };
}

async function main(argv = process.argv.slice(2)) {
  if (argv[0] === "guard" && argv.length === 4) {
    const lookName = argv[1];
    const input = readJsonFile(argv[2], "BREADTH_GUARD_INPUT");
    if (!input || typeof input !== "object") throw new Error("BREADTH_GUARD_INPUT_INVALID");
    const records = parseLedgerComments(input.comments);
    const progress = validateLookProgress(lookName, records);
    validatePriorComputations(lookName, input.runs, argv[3]);
    process.stdout.write(`BREADTH_LOOK_ALLOWED ${progress.look}\n`);
    return;
  }
  if (argv[0] === "ledger-result" && argv.length === 6) {
    const record = createResultLedgerRecord({
      lookName: argv[1],
      manifestEnvelope: readJsonFile(argv[2], "BREADTH_LEDGER_MANIFEST"),
      resultEnvelope: readJsonFile(argv[3], "BREADTH_LEDGER_RESULT"),
      sourceRun: readJsonFile(argv[4], "BREADTH_LEDGER_SOURCE_RUN"),
    });
    fs.writeFileSync(argv[5], formatLedgerComment(record), { flag: "wx" });
    process.stdout.write(`BREADTH_LEDGER_RECORD_READY ${record.look} run=${record.sourceRunId}\n`);
    return;
  }
  if (argv[0] === "ledger-indeterminate" && argv.length === 5) {
    const record = createIndeterminateLedgerRecord({
      lookName: argv[1],
      sourceRun: readJsonFile(argv[2], "BREADTH_LEDGER_SOURCE_RUN"),
      reason: argv[3],
    });
    fs.writeFileSync(argv[4], formatLedgerComment(record), { flag: "wx" });
    process.stdout.write(`BREADTH_LEDGER_INDETERMINATE ${record.look} run=${record.sourceRunId}\n`);
    return;
  }
  if (argv[0] === "ledger-run-status" && argv.length === 3) {
    const comments = readJsonFile(argv[2], "BREADTH_LEDGER_COMMENTS");
    const records = parseLedgerComments(comments);
    const found = records.some((record) => record.sourceRunId === argv[1]);
    process.stdout.write(`${found ? "RECORDED" : "NOT_RECORDED"}\n`);
    return;
  }
  if (argv[0] === "fetch" && argv.length === 2) {
    const result = await fetchDataset(path.resolve(argv[1]));
    process.stdout.write(`BREADTH_FETCH_WRITTEN ${result.manifestPath} sha256=${result.manifestSha256} fetchedAt=${result.fetchedAt}\n`);
    return;
  }
  if (argv[0] === "archive" && argv.length === 4) {
    const kept = await archiveDelistedMarket(argv[1], argv[2], path.resolve(argv[3]));
    process.stdout.write(`BREADTH_ARCHIVE_WRITTEN ${kept.market} candles=${kept.candles} first=${kept.firstDay} last=${kept.lastDay} missing=${kept.missingDays.join(",") || "none"} sha256=${kept.sha256}\n`);
    return;
  }
  if (argv[0] === "look" && argv.length === 3) {
    const result = runLook(path.resolve(argv[2]), argv[1]);
    process.stdout.write(serializeJson(result.envelope));
    return;
  }
  throw new Error("USAGE: LOOK=<look> fetch <dir> | archive <market> <last-trading-day> <file> | look <L30|L60|L90|L183> <dir> | guard <look> <guard-input.json> <run-id> | ledger-result <look> <manifest.json> <result.json> <source-run.json> <comment.md> | ledger-indeterminate <look> <source-run.json> <reason> <comment.md> | ledger-run-status <run-id> <comments.json>");
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  FIRST_HELD_DAY,
  FIRST_SIGNAL_DAY,
  LOOKS,
  MARKETS,
  addDays,
  archiveDelistedMarket,
  assertLookTime,
  buildSeries,
  countSwitches,
  createIndeterminateLedgerRecord,
  createResultLedgerRecord,
  drawSchedule,
  evaluateLook,
  fetchDataset,
  formatLedgerComment,
  hashedEnvelope,
  parseLedgerComments,
  runLook,
  fetchMarketCandles,
  serializeJson,
  sha256,
  validateLedgerRecord,
  validateLookProgress,
  validatePriorComputations,
  validateSourceRun,
};
