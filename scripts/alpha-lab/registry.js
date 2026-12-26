#!/usr/bin/env node
"use strict";

// Prospective Alpha Lab hypothesis registry. This file is intentionally offline:
// it never fetches market data and never crosses a trading or runtime boundary.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { validateAiResearchRecord } = require("./ai-research-record.js");

const ROOT = path.resolve(__dirname, "../..");
const DEFAULT_REGISTRY = path.join(ROOT, "research/alpha-lab/registry/events.jsonl");
const DEFAULT_CHECKPOINT = path.join(ROOT, "research/alpha-lab/registry/anchor.json");
const DEFAULT_PROGRAMME = path.join(ROOT, "research/alpha-lab/programme.json");
const ZERO_HASH = "0".repeat(64);
const HASH_RE = /^[a-f0-9]{64}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const LOOK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const MARKET_RE = /^KRW-[A-Z0-9]{1,12}$/;
const ROW_TYPES = new Set(["REGISTERED", "VERDICT", "RETIRED", "AI_JUDGMENT"]);
const RESULT_CODES = new Set(["PASS", "FAIL", "FAIL_EARLY", "NOT_INFORMATIVE", "NO_INFORMATION_YET"]);
const TERMINAL_RESULTS = new Set(["PASS", "FAIL", "FAIL_EARLY"]);
const FIXED_SIGNAL_LOOKBACKS = Object.freeze({
  long_term_reversal: 28,
  short_term_reversal: 1,
  low_volatility: 20,
});
const MAX_REGISTRY_BYTES = 16 * 1024 * 1024;
const EVENT_KEYS = ["schemaVersion", "sequence", "rowType", "id", "recordedAtUtc", "previousRowSha256", "payload", "rowSha256"];
const CHECKPOINT_KEYS = ["schemaVersion", "registrySha256", "registrySequence", "tailRowSha256"];

function fail(code) {
  throw new Error(code);
}

function readBoundedDescriptor(fd, initialSize, tooLargeCode, changedCode) {
  const buffer = Buffer.allocUnsafe(initialSize + 1);
  let total = 0;
  while (total < buffer.length) {
    const count = fs.readSync(fd, buffer, total, buffer.length - total, total);
    if (count === 0) break;
    total += count;
  }
  if (total > MAX_REGISTRY_BYTES) fail(tooLargeCode);
  const finalStat = fs.fstatSync(fd);
  if (total !== initialSize || finalStat.size !== initialSize) fail(changedCode);
  return buffer.subarray(0, total);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function sortJson(value) {
  if (Array.isArray(value)) return value.map(sortJson);
  if (isRecord(value)) {
    const result = Object.create(null);
    for (const key of Object.keys(value).sort()) result[key] = sortJson(value[key]);
    return result;
  }
  return value;
}

function canonicalJson(value) {
  return JSON.stringify(sortJson(value));
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function requireText(value, code, maximum = 512) {
  if (typeof value !== "string" || value.length === 0 || value.length > maximum || value.trim() !== value) fail(code);
  return value;
}

function requireId(value, code = "HYPOTHESIS_ID_INVALID") {
  if (typeof value !== "string" || !ID_RE.test(value)) fail(code);
  return value;
}

function requireDate(value, code = "LOOK_DATE_INVALID") {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(code);
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) fail(code);
  return value;
}

function requireUtcTimestamp(value, code) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) fail(code);
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) fail(code);
  return value;
}

function validateSignal(signal) {
  if (!isRecord(signal) || typeof signal.kind !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(signal.kind)) {
    fail("HYPOTHESIS_SIGNAL_INVALID");
  }
  if (signal.kind === "momentum") {
    if (canonicalJson(Object.keys(signal).sort()) !== canonicalJson(["kind", "lookbackDays"]) ||
        !Number.isSafeInteger(signal.lookbackDays) || signal.lookbackDays < 1 || signal.lookbackDays > 3650) {
      fail("HYPOTHESIS_MOMENTUM_SIGNAL_INVALID");
    }
    return signal;
  }
  if (!Object.hasOwn(FIXED_SIGNAL_LOOKBACKS, signal.kind)) fail("HYPOTHESIS_SIGNAL_UNSUPPORTED");
  const expectedLookback = FIXED_SIGNAL_LOOKBACKS[signal.kind];
  if (canonicalJson(Object.keys(signal).sort()) !== canonicalJson(["kind", "lookbackDays"]) ||
      signal.lookbackDays !== expectedLookback) {
    fail("HYPOTHESIS_SIGNAL_GRAMMAR_INVALID");
  }
  return signal;
}

function utcDate(now) {
  const date = now();
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) fail("REGISTRY_CLOCK_INVALID");
  return date.toISOString().slice(0, 10);
}

function addUtcDays(dateText, days) {
  const date = new Date(`${dateText}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function noFollowFlag(errorPrefix) {
  const flag = fs.constants.O_NOFOLLOW;
  // Platforms whose Node fs binding cannot open without following reparse points
  // (notably Windows) are unsupported for authoritative registry I/O. Fail closed;
  // never replace this with a path-based lstat/stat precheck followed by open.
  if (!Number.isSafeInteger(flag) || flag === 0) fail(`${errorPrefix}_NOFOLLOW_UNAVAILABLE`);
  return flag;
}

function readRegularFile(filePath, missingCode) {
  let fd;
  try {
    // O_NONBLOCK prevents a malicious or mistaken FIFO path from hanging before
    // fstat can reject it. It is ignored for ordinary regular files.
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) |
      noFollowFlag(missingCode?.replace(/_FILE_MISSING$/, "") || "REGISTRY"));
  } catch (error) {
    if (error.code === "ENOENT" && missingCode) fail(missingCode);
    if (error.code === "ELOOP") {
      const prefix = missingCode?.replace(/_FILE_MISSING$/, "") || "REGISTRY";
      fail(`${prefix}_FILE_NOT_REGULAR`);
    }
    throw error;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) fail("REGISTRY_FILE_NOT_REGULAR");
    if (stat.size > MAX_REGISTRY_BYTES) fail("REGISTRY_FILE_TOO_LARGE");
    return readBoundedDescriptor(fd, stat.size, "REGISTRY_FILE_TOO_LARGE", "REGISTRY_FILE_CHANGED_DURING_READ");
  } finally {
    fs.closeSync(fd);
  }
}

function readRegularDescriptor(fd, errorPrefix) {
  const stat = fs.fstatSync(fd);
  if (!stat.isFile()) fail(`${errorPrefix}_FILE_NOT_REGULAR`);
  if (stat.size > MAX_REGISTRY_BYTES) fail(`${errorPrefix}_FILE_TOO_LARGE`);
  return readBoundedDescriptor(fd, stat.size, `${errorPrefix}_FILE_TOO_LARGE`, `${errorPrefix}_FILE_CHANGED_DURING_READ`);
}

function resolveCheckpointPath(registryPath, checkpointPath) {
  const resolvedRegistry = path.resolve(registryPath);
  if (checkpointPath === undefined || checkpointPath === null || checkpointPath === "") {
    if (resolvedRegistry === DEFAULT_REGISTRY) return DEFAULT_CHECKPOINT;
    fail("REGISTRY_CHECKPOINT_PATH_REQUIRED");
  }
  return path.resolve(checkpointPath);
}

function readCanonicalJsonFile(filePath, errorPrefix) {
  const bytes = readRegularFile(filePath, `${errorPrefix}_FILE_MISSING`);
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail(`${errorPrefix}_UTF8_INVALID`);
  }
  if (text.includes("\r")) fail(`${errorPrefix}_MUST_USE_LF`);
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    fail(`${errorPrefix}_JSON_INVALID`);
  }
  if (text !== `${canonicalJson(value)}\n`) fail(`${errorPrefix}_NOT_CANONICAL`);
  return { value, bytes };
}

function validateHypothesis(value) {
  if (!isRecord(value) || value.schemaVersion !== 1) fail("HYPOTHESIS_SCHEMA_INVALID");
  const expectedKeys = ["alphaSpent", "hold", "id", "kContribution", "looks", "schemaVersion", "shortNameKo", "signal", "universe"];
  if (canonicalJson(Object.keys(value).sort()) !== canonicalJson(expectedKeys)) fail("HYPOTHESIS_KEYS_INVALID");
  requireId(value.id);
  requireText(value.shortNameKo, "HYPOTHESIS_SHORT_NAME_INVALID", 80);
  if (!Number.isSafeInteger(value.kContribution) || value.kContribution < 1) fail("HYPOTHESIS_K_INVALID");
  if (typeof value.alphaSpent !== "number" || !Number.isFinite(value.alphaSpent) || value.alphaSpent <= 0 || value.alphaSpent >= 1) {
    fail("HYPOTHESIS_ALPHA_INVALID");
  }
  if (!Number.isSafeInteger(value.hold) || value.hold < 1 || value.hold > 3650) fail("HYPOTHESIS_HOLD_INVALID");
  if (!Array.isArray(value.universe) || value.universe.length === 0 || value.universe.length > 1000) fail("HYPOTHESIS_UNIVERSE_INVALID");
  const markets = value.universe;
  if (markets.some((market) => typeof market !== "string" || !MARKET_RE.test(market))) fail("HYPOTHESIS_MARKET_INVALID");
  if (new Set(markets).size !== markets.length) fail("HYPOTHESIS_MARKET_DUPLICATE");
  if (markets.some((market, index) => index > 0 && markets[index - 1] >= market)) fail("HYPOTHESIS_UNIVERSE_NOT_SORTED");
  validateSignal(value.signal);
  if (!Array.isArray(value.looks) || value.looks.length === 0 || value.looks.length > 64) fail("HYPOTHESIS_LOOKS_INVALID");
  const lookIds = new Set();
  const lookDates = new Set();
  for (const look of value.looks) {
    if (!isRecord(look) || typeof look.id !== "string" || !LOOK_ID_RE.test(look.id)) fail("HYPOTHESIS_LOOK_ID_INVALID");
    requireDate(look.date, "HYPOTHESIS_LOOK_DATE_INVALID");
    if (lookIds.has(look.id)) fail("HYPOTHESIS_LOOK_ID_DUPLICATE");
    if (lookDates.has(look.date)) fail("HYPOTHESIS_LOOK_DATE_DUPLICATE");
    lookIds.add(look.id);
    lookDates.add(look.date);
  }
  for (let i = 1; i < value.looks.length; i++) {
    if (value.looks[i - 1].date >= value.looks[i].date) fail("HYPOTHESIS_LOOKS_NOT_SORTED");
  }
  return value;
}

function emptyState() {
  return { rows: [], hypotheses: new Map(), hashes: new Map(), semanticHashes: new Map(), aiJudgmentIdentities: new Map() };
}

function semanticHypothesisSha256(spec) {
  // IDs, display names, alpha allocation, K, and the inspection schedule are
  // registry metadata. They must not make the same underlying rule look new.
  // A changed signal, universe, or hold is a distinct scientific candidate.
  const semanticSpec = {
    schemaVersion: spec.schemaVersion,
    hold: spec.hold,
    universe: spec.universe,
    signal: spec.signal,
  };
  return sha256(Buffer.from(canonicalJson(semanticSpec), "utf8"));
}

function validateRowEnvelope(row, expectedSequence, previousHash) {
  if (!isRecord(row) || canonicalJson(Object.keys(row).sort()) !== canonicalJson([...EVENT_KEYS].sort())) fail("REGISTRY_ROW_KEYS_INVALID");
  if (row.schemaVersion !== 1 || row.sequence !== expectedSequence) fail("REGISTRY_SEQUENCE_INVALID");
  if (!ROW_TYPES.has(row.rowType)) fail("REGISTRY_ROW_TYPE_INVALID");
  requireId(row.id, "REGISTRY_ID_INVALID");
  if (typeof row.recordedAtUtc !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(row.recordedAtUtc)) {
    fail("REGISTRY_TIMESTAMP_INVALID");
  }
  const parsed = Date.parse(row.recordedAtUtc);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== row.recordedAtUtc) fail("REGISTRY_TIMESTAMP_INVALID");
  if (row.previousRowSha256 !== previousHash) fail("REGISTRY_CHAIN_LINK_INVALID");
  if (typeof row.rowSha256 !== "string" || !HASH_RE.test(row.rowSha256)) fail("REGISTRY_ROW_HASH_INVALID");
  const { rowSha256, ...body } = row;
  if (sha256(Buffer.from(canonicalJson(body), "utf8")) !== rowSha256) fail("REGISTRY_ROW_HASH_MISMATCH");
}

function applyRow(state, row) {
  const previousRow = state.rows.at(-1);
  if (previousRow && row.recordedAtUtc < previousRow.recordedAtUtc) fail("REGISTRY_TIMESTAMP_REGRESSED");
  const payload = row.payload;
  if (!isRecord(payload)) fail("REGISTRY_PAYLOAD_INVALID");
  if (row.rowType === "AI_JUDGMENT") {
    const validation = validateAiResearchRecord(payload);
    if (validation.status !== "VALID") fail(`AI_JUDGMENT_${validation.reasonCodes[0]}`);
    const record = validation.record;
    const hypothesis = state.hypotheses.get(record.hypothesisId);
    if (!hypothesis) fail("AI_JUDGMENT_HYPOTHESIS_NOT_REGISTERED");
    if (hypothesis.retired) fail("AI_JUDGMENT_HYPOTHESIS_RETIRED");
    if (hypothesis.verdicts.length > 0) fail("AI_JUDGMENT_AFTER_OUTCOME");
    if (record.observedAt !== row.recordedAtUtc) fail("AI_JUDGMENT_NOT_RECORDED_AT_OBSERVATION");
    if (row.recordedAtUtc.slice(0, 10) >= hypothesis.firstEvaluableDate) fail("AI_JUDGMENT_AFTER_EVALUATION_START");

    const identity = canonicalJson({
      hypothesisId: record.hypothesisId,
      modelId: record.modelId,
      modelVersion: record.modelVersion,
      promptVersion: record.promptVersion,
      inputHash: record.inputHash,
    });
    const judgmentContent = { ...record };
    delete judgmentContent.observedAt;
    const recordHash = sha256(Buffer.from(canonicalJson(judgmentContent), "utf8"));
    const priorHash = state.aiJudgmentIdentities.get(identity);
    if (priorHash !== undefined) fail(priorHash === recordHash ? "AI_JUDGMENT_DUPLICATE" : "AI_JUDGMENT_IDENTITY_CONFLICT");
    const expectedId = `ai-${sha256(Buffer.from(identity, "utf8"))}`;
    if (row.id !== expectedId) fail("AI_JUDGMENT_ID_INVALID");
    state.aiJudgmentIdentities.set(identity, recordHash);
    return;
  }

  const hypothesis = state.hypotheses.get(row.id);
  if (row.rowType === "REGISTERED") {
    if (hypothesis) fail("HYPOTHESIS_ID_DUPLICATE");
    const expectedKeys = ["alphaSpent", "firstEvaluableDate", "hold", "hypothesisSha256", "kContribution", "looks", "shortNameKo", "signal", "universe"];
    if (canonicalJson(Object.keys(payload).sort()) !== canonicalJson(expectedKeys)) fail("REGISTERED_PAYLOAD_KEYS_INVALID");
    if (typeof payload.hypothesisSha256 !== "string" || !HASH_RE.test(payload.hypothesisSha256)) fail("HYPOTHESIS_HASH_INVALID");
    if (state.hashes.has(payload.hypothesisSha256)) fail("HYPOTHESIS_HASH_DUPLICATE");
    const spec = validateHypothesis({
      schemaVersion: 1,
      id: row.id,
      shortNameKo: payload.shortNameKo,
      kContribution: payload.kContribution,
      alphaSpent: payload.alphaSpent,
      hold: payload.hold,
      universe: payload.universe,
      signal: payload.signal,
      looks: payload.looks,
    });
    const canonicalHypothesisBytes = Buffer.from(`${canonicalJson(spec)}\n`, "utf8");
    if (sha256(canonicalHypothesisBytes) !== payload.hypothesisSha256) fail("HYPOTHESIS_HASH_MISMATCH");
    const semanticSha256 = semanticHypothesisSha256(spec);
    if (state.semanticHashes.has(semanticSha256)) fail("HYPOTHESIS_SEMANTIC_DUPLICATE");
    const registeredDate = row.recordedAtUtc.slice(0, 10);
    const earliestAllowed = addUtcDays(registeredDate, 1);
    requireDate(payload.firstEvaluableDate, "FIRST_EVALUABLE_DATE_INVALID");
    if (payload.firstEvaluableDate < earliestAllowed) fail("FIRST_EVALUABLE_DATE_TOO_EARLY");
    if (spec.looks.some((look) => look.date < payload.firstEvaluableDate)) fail("HYPOTHESIS_LOOK_BEFORE_FIRST_EVALUABLE");
    state.hashes.set(payload.hypothesisSha256, row.id);
    state.semanticHashes.set(semanticSha256, row.id);
    state.hypotheses.set(row.id, {
      id: row.id,
      hypothesisSha256: payload.hypothesisSha256,
      kContribution: payload.kContribution,
      alphaSpent: payload.alphaSpent,
      hold: payload.hold,
      universe: payload.universe,
      firstEvaluableDate: payload.firstEvaluableDate,
      shortNameKo: payload.shortNameKo,
      signal: payload.signal,
      looks: payload.looks,
      registeredAtUtc: row.recordedAtUtc,
      verdicts: [],
      retired: null,
    });
    return;
  }
  if (!hypothesis) fail("HYPOTHESIS_NOT_REGISTERED");
  if (hypothesis.retired) fail("HYPOTHESIS_ALREADY_RETIRED");
  if (row.rowType === "VERDICT") {
    if (canonicalJson(Object.keys(payload).sort()) !== canonicalJson(["evidenceEvaluatedAtUtc", "evidenceSha256", "look", "lookDate", "resultCode"].sort())) fail("VERDICT_PAYLOAD_KEYS_INVALID");
    const look = hypothesis.looks.find((candidate) => candidate.id === payload.look);
    if (!look || look.date !== payload.lookDate) fail("VERDICT_LOOK_INVALID");
    requireDate(payload.lookDate, "VERDICT_LOOK_DATE_INVALID");
    if (row.recordedAtUtc.slice(0, 10) < payload.lookDate) fail("VERDICT_RECORDED_BEFORE_LOOK_DATE");
    requireUtcTimestamp(payload.evidenceEvaluatedAtUtc, "VERDICT_EVIDENCE_TIMESTAMP_INVALID");
    if (payload.evidenceEvaluatedAtUtc.slice(0, 10) < payload.lookDate || payload.evidenceEvaluatedAtUtc > row.recordedAtUtc) {
      fail("VERDICT_EVIDENCE_TIME_INVALID");
    }
    if (!RESULT_CODES.has(payload.resultCode)) fail("VERDICT_RESULT_INVALID");
    if (typeof payload.evidenceSha256 !== "string" || !HASH_RE.test(payload.evidenceSha256)) fail("VERDICT_EVIDENCE_HASH_INVALID");
    if (payload.lookDate < hypothesis.firstEvaluableDate) fail("VERDICT_BEFORE_FIRST_EVALUABLE");
    if (hypothesis.verdicts.some((verdict) => verdict.look === payload.look)) fail("VERDICT_LOOK_DUPLICATE");
    if (hypothesis.verdicts.some((verdict) => TERMINAL_RESULTS.has(verdict.resultCode))) fail("VERDICT_AFTER_TERMINAL_RESULT");
    const nextLook = hypothesis.looks.find((candidate) => !hypothesis.verdicts.some((verdict) => verdict.look === candidate.id));
    if (!nextLook || nextLook.id !== payload.look) fail("VERDICT_LOOK_OUT_OF_ORDER");
    hypothesis.verdicts.push({ look: payload.look, lookDate: payload.lookDate, resultCode: payload.resultCode, evidenceSha256: payload.evidenceSha256 });
    return;
  }
  if (row.rowType === "RETIRED") {
    if (canonicalJson(Object.keys(payload).sort()) !== canonicalJson(["reason"].sort())) fail("RETIRED_PAYLOAD_KEYS_INVALID");
    requireText(payload.reason, "RETIRE_REASON_INVALID", 1000);
    hypothesis.retired = { reason: payload.reason, recordedAtUtc: row.recordedAtUtc };
    return;
  }
  fail("REGISTRY_ROW_TYPE_INVALID");
}

function parseRegistryBytes(bytes) {
  if (!Buffer.isBuffer(bytes)) fail("REGISTRY_BYTES_INVALID");
  if (bytes.length === 0) return emptyState();
  if (bytes[bytes.length - 1] !== 0x0a || bytes.includes(0x0d)) fail("REGISTRY_NEWLINE_INVALID");
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail("REGISTRY_UTF8_INVALID");
  }
  const lines = text.slice(0, -1).split("\n");
  const state = emptyState();
  let previousHash = ZERO_HASH;
  for (let index = 0; index < lines.length; index++) {
    if (lines[index].length === 0) fail("REGISTRY_EMPTY_ROW");
    let row;
    try {
      row = JSON.parse(lines[index]);
    } catch {
      fail("REGISTRY_ROW_JSON_INVALID");
    }
    if (lines[index] !== canonicalJson(row)) fail("REGISTRY_ROW_NOT_CANONICAL");
    validateRowEnvelope(row, index + 1, previousHash);
    applyRow(state, row);
    state.rows.push(row);
    previousHash = row.rowSha256;
  }
  return state;
}

function parseCheckpointBytes(bytes) {
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail("REGISTRY_CHECKPOINT_UTF8_INVALID");
  }
  if (text.includes("\r")) fail("REGISTRY_CHECKPOINT_MUST_USE_LF");
  let checkpoint;
  try {
    checkpoint = JSON.parse(text);
  } catch {
    fail("REGISTRY_CHECKPOINT_JSON_INVALID");
  }
  if (text !== `${canonicalJson(checkpoint)}\n`) fail("REGISTRY_CHECKPOINT_NOT_CANONICAL");
  if (!isRecord(checkpoint) || canonicalJson(Object.keys(checkpoint).sort()) !== canonicalJson([...CHECKPOINT_KEYS].sort())) {
    fail("REGISTRY_CHECKPOINT_KEYS_INVALID");
  }
  if (checkpoint.schemaVersion !== 1) fail("REGISTRY_CHECKPOINT_VERSION_INVALID");
  if (typeof checkpoint.registrySha256 !== "string" || !HASH_RE.test(checkpoint.registrySha256)) {
    fail("REGISTRY_CHECKPOINT_DIGEST_INVALID");
  }
  if (!Number.isSafeInteger(checkpoint.registrySequence) || checkpoint.registrySequence < 0) {
    fail("REGISTRY_CHECKPOINT_SEQUENCE_INVALID");
  }
  if (typeof checkpoint.tailRowSha256 !== "string" || !HASH_RE.test(checkpoint.tailRowSha256)) {
    fail("REGISTRY_CHECKPOINT_TAIL_INVALID");
  }
  return checkpoint;
}

function checkpointFor(registryBytes, state) {
  return {
    schemaVersion: 1,
    registrySha256: sha256(registryBytes),
    registrySequence: state.rows.length,
    tailRowSha256: state.rows.length ? state.rows.at(-1).rowSha256 : ZERO_HASH,
  };
}

function verifyCheckpoint(registryBytes, state, checkpointBytes) {
  const checkpoint = parseCheckpointBytes(checkpointBytes);
  const expected = checkpointFor(registryBytes, state);
  if (checkpoint.registrySequence !== expected.registrySequence) fail("REGISTRY_CHECKPOINT_SEQUENCE_MISMATCH");
  if (checkpoint.tailRowSha256 !== expected.tailRowSha256) fail("REGISTRY_CHECKPOINT_TAIL_MISMATCH");
  if (checkpoint.registrySha256 !== expected.registrySha256) fail("REGISTRY_CHECKPOINT_DIGEST_MISMATCH");
  return state;
}

function readCheckpoint(checkpointPath) {
  return readRegularFile(checkpointPath, "REGISTRY_CHECKPOINT_FILE_MISSING");
}

function readRegistry(registryPath = DEFAULT_REGISTRY, checkpointPath) {
  const resolved = path.resolve(registryPath);
  const resolvedCheckpoint = resolveCheckpointPath(resolved, checkpointPath);
  const registryBytes = readRegularFile(resolved, "REGISTRY_FILE_MISSING");
  const state = parseRegistryBytes(registryBytes);
  const checkpointBytes = readCheckpoint(resolvedCheckpoint);
  return verifyCheckpoint(registryBytes, state, checkpointBytes);
}

function buildRow(state, rowType, id, payload, now) {
  const date = now();
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) fail("REGISTRY_CLOCK_INVALID");
  const body = {
    schemaVersion: 1,
    sequence: state.rows.length + 1,
    rowType,
    id,
    recordedAtUtc: date.toISOString(),
    previousRowSha256: state.rows.length ? state.rows[state.rows.length - 1].rowSha256 : ZERO_HASH,
    payload,
  };
  return { ...body, rowSha256: sha256(Buffer.from(canonicalJson(body), "utf8")) };
}

function decimalUnits(value) {
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value));
  if (!match) fail("PROGRAMME_ALPHA_INVALID");
  const fraction = match[2] || "";
  const scale = fraction.length - Number(match[3] || 0);
  return { units: BigInt(match[1] + fraction), scale };
}

function assertRegistrationBudget(state, row, programmePath) {
  let programme;
  try {
    programme = readCanonicalJsonFile(programmePath, "PROGRAMME").value;
  } catch (error) {
    if (error.code === "ENOENT") fail("PROGRAMME_FILE_MISSING");
    throw error;
  }
  if (!isRecord(programme) || canonicalJson(Object.keys(programme).sort()) !== canonicalJson(["annualAlpha", "schemaVersion"]) ||
      programme.schemaVersion !== 1 || typeof programme.annualAlpha !== "number" ||
      !Number.isFinite(programme.annualAlpha) || programme.annualAlpha <= 0 || programme.annualAlpha >= 1) fail("PROGRAMME_ALPHA_INVALID");
  const year = row.recordedAtUtc.slice(0, 4);
  const amounts = state.rows.filter((event) => event.rowType === "REGISTERED" && event.recordedAtUtc.slice(0, 4) === year)
    .map((event) => decimalUnits(event.payload.alphaSpent));
  amounts.push(decimalUnits(row.payload.alphaSpent));
  const limit = decimalUnits(programme.annualAlpha);
  const scale = Math.max(0, limit.scale, ...amounts.map((amount) => amount.scale));
  const scaled = (amount) => amount.units * 10n ** BigInt(scale - amount.scale);
  if (amounts.reduce((sum, amount) => sum + scaled(amount), 0n) > scaled(limit)) fail("PROGRAMME_ALPHA_EXCEEDED");
}

function openRegistryForAppend(registryPath) {
  try {
    return fs.openSync(registryPath, fs.constants.O_RDWR | fs.constants.O_APPEND | noFollowFlag("REGISTRY"));
  } catch (error) {
    if (error.code === "ENOENT") fail("REGISTRY_FILE_MISSING");
    if (error.code === "ELOOP") fail("REGISTRY_FILE_NOT_REGULAR");
    throw error;
  }
}

function writeCheckpointAtomic(checkpointPath, checkpoint) {
  const bytes = Buffer.from(`${canonicalJson(checkpoint)}\n`, "utf8");
  const directory = path.dirname(checkpointPath);
  const tempPath = `${checkpointPath}.tmp-${process.pid}-${crypto.randomBytes(8).toString("hex")}`;
  let fd;
  try {
    fd = fs.openSync(tempPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL |
      noFollowFlag("REGISTRY_CHECKPOINT"), 0o600);
    let offset = 0;
    while (offset < bytes.length) offset += fs.writeSync(fd, bytes, offset, bytes.length - offset);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tempPath, checkpointPath);
    const directoryFd = fs.openSync(directory, fs.constants.O_RDONLY);
    try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
  } catch {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* preserve the fixed failure below */ }
    }
    try { fs.unlinkSync(tempPath); } catch (error) { if (error.code !== "ENOENT") { /* best-effort temp cleanup */ } }
    fail("REGISTRY_CHECKPOINT_UPDATE_FAILED");
  }
}

function appendRow(registryPath, rowType, id, payload, options = {}) {
  const resolved = path.resolve(registryPath);
  const resolvedCheckpoint = resolveCheckpointPath(resolved, options.checkpointPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const lockPath = `${resolved}.lock`;
  let lockFd;
  try {
    lockFd = fs.openSync(lockPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL |
      noFollowFlag("REGISTRY_LOCK"), 0o600);
  } catch (error) {
    if (error.code === "EEXIST") fail("REGISTRY_LOCKED");
    throw error;
  }
  try {
    fs.writeSync(lockFd, `${process.pid}\n`);
    fs.fsyncSync(lockFd);
    fs.closeSync(lockFd);
    lockFd = null;
    const registryFd = openRegistryForAppend(resolved);
    let registryBytes;
    try {
      registryBytes = readRegularDescriptor(registryFd, "REGISTRY");
      const checkpointBytes = readCheckpoint(resolvedCheckpoint);
      const state = verifyCheckpoint(registryBytes, parseRegistryBytes(registryBytes), checkpointBytes);
      const row = buildRow(state, rowType, id, payload, options.now || (() => new Date()));
      applyRow(state, row);
      if (rowType === "REGISTERED") assertRegistrationBudget(state, row, options.programmePath || DEFAULT_PROGRAMME);
      const canonicalBuffer = Buffer.from(`${canonicalJson(row)}\n`, "utf8");
      if (registryBytes.length > MAX_REGISTRY_BYTES - canonicalBuffer.length) fail("REGISTRY_FILE_TOO_LARGE");
      let offset = 0;
      while (offset < canonicalBuffer.length) offset += fs.writeSync(registryFd, canonicalBuffer, offset, canonicalBuffer.length - offset);
      fs.fsyncSync(registryFd);
      state.rows.push(row);
      const nextBytes = Buffer.concat([registryBytes, canonicalBuffer]);
      writeCheckpointAtomic(resolvedCheckpoint, checkpointFor(nextBytes, state));
      return row;
    } finally {
      fs.closeSync(registryFd);
    }
  } finally {
    if (lockFd !== null && lockFd !== undefined) fs.closeSync(lockFd);
    try { fs.unlinkSync(lockPath); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}

function registerHypothesis(registryPath, hypothesisFile, options = {}) {
  const { value, bytes } = readCanonicalJsonFile(path.resolve(hypothesisFile), "HYPOTHESIS");
  const spec = validateHypothesis(value);
  const now = options.now || (() => new Date());
  const recordedAt = now();
  if (!(recordedAt instanceof Date) || !Number.isFinite(recordedAt.getTime())) fail("REGISTRY_CLOCK_INVALID");
  const registrationOptions = { ...options, now: () => new Date(recordedAt.getTime()) };
  const registeredDate = utcDate(() => recordedAt);
  const firstEvaluableDate = addUtcDays(registeredDate, 1);
  if (spec.looks.some((look) => look.date < firstEvaluableDate)) fail("HYPOTHESIS_LOOK_BEFORE_FIRST_EVALUABLE");
  const payload = {
    hypothesisSha256: sha256(bytes),
    kContribution: spec.kContribution,
    alphaSpent: spec.alphaSpent,
    hold: spec.hold,
    universe: spec.universe,
    firstEvaluableDate,
    shortNameKo: spec.shortNameKo,
    signal: spec.signal,
    looks: spec.looks,
  };
  return appendRow(registryPath, "REGISTERED", spec.id, payload, registrationOptions);
}

function readResultFile(resultFile, id, look, lookDate, asOf) {
  const { value, bytes } = readCanonicalJsonFile(path.resolve(resultFile), "RESULT");
  if (!isRecord(value) || value.schemaVersion !== 1 || value.id !== id || value.look !== look || !RESULT_CODES.has(value.resultCode)) {
    fail("RESULT_FILE_BINDING_INVALID");
  }
  requireUtcTimestamp(value.evaluatedAtUtc, "RESULT_EVALUATION_TIMESTAMP_INVALID");
  if (value.evaluatedAtUtc.slice(0, 10) < lookDate) fail("RESULT_EVALUATED_BEFORE_LOOK_DATE");
  if (value.evaluatedAtUtc > asOf.toISOString()) fail("RESULT_EVALUATED_IN_FUTURE");
  return { resultCode: value.resultCode, evidenceSha256: sha256(bytes), evaluatedAtUtc: value.evaluatedAtUtc };
}

function recordVerdict(registryPath, id, lookId, resultFile, options = {}) {
  requireId(id);
  if (typeof lookId !== "string" || !LOOK_ID_RE.test(lookId)) fail("VERDICT_LOOK_INVALID");
  const state = readRegistry(registryPath, options.checkpointPath);
  const hypothesis = state.hypotheses.get(id);
  if (!hypothesis) fail("HYPOTHESIS_NOT_REGISTERED");
  if (hypothesis.retired) fail("HYPOTHESIS_ALREADY_RETIRED");
  if (hypothesis.verdicts.some((verdict) => TERMINAL_RESULTS.has(verdict.resultCode))) fail("VERDICT_AFTER_TERMINAL_RESULT");
  const look = hypothesis.looks.find((candidate) => candidate.id === lookId);
  if (!look) fail("VERDICT_LOOK_UNKNOWN");
  const now = (options.now || (() => new Date()))();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) fail("REGISTRY_CLOCK_INVALID");
  const today = utcDate(() => now);
  if (look.date > today) fail("VERDICT_BEFORE_LOOK_DATE");
  if (look.date < hypothesis.firstEvaluableDate) fail("VERDICT_BEFORE_FIRST_EVALUABLE");
  if (hypothesis.verdicts.some((verdict) => verdict.look === lookId)) fail("VERDICT_LOOK_DUPLICATE");
  const nextLook = hypothesis.looks.find((candidate) =>
    !hypothesis.verdicts.some((verdict) => verdict.look === candidate.id));
  if (!nextLook || nextLook.id !== lookId) fail("VERDICT_LOOK_OUT_OF_ORDER");
  const result = readResultFile(resultFile, id, lookId, look.date, now);
  return appendRow(registryPath, "VERDICT", id, {
    look: lookId,
    lookDate: look.date,
    resultCode: result.resultCode,
    evidenceSha256: result.evidenceSha256,
    evidenceEvaluatedAtUtc: result.evaluatedAtUtc,
  }, { ...options, now: () => new Date(now.getTime()) });
}

function retireHypothesis(registryPath, id, reason, options = {}) {
  requireId(id);
  requireText(reason, "RETIRE_REASON_INVALID", 1000);
  return appendRow(registryPath, "RETIRED", id, { reason }, options);
}

function recordAiResearchJudgment(registryPath, input, options = {}) {
  const validation = validateAiResearchRecord(input);
  if (validation.status !== "VALID") return validation;

  const inputRecord = validation.record;
  const state = readRegistry(registryPath, options.checkpointPath);
  const hypothesis = state.hypotheses.get(inputRecord.hypothesisId);
  if (!hypothesis) return Object.freeze({ status: "INVALID", reasonCodes: Object.freeze(["HYPOTHESIS_NOT_REGISTERED"]) });
  if (hypothesis.retired) return Object.freeze({ status: "INVALID", reasonCodes: Object.freeze(["HYPOTHESIS_RETIRED"]) });
  if (hypothesis.verdicts.length > 0) return Object.freeze({ status: "INVALID", reasonCodes: Object.freeze(["OUTCOME_ALREADY_RECORDED"]) });

  // AI judgment timestamps are assigned from the process clock, never from caller options.
  const now = new Date();
  if (!Number.isFinite(now.getTime())) fail("REGISTRY_CLOCK_INVALID");
  const recordedAtUtc = now.toISOString();
  if (recordedAtUtc.slice(0, 10) >= hypothesis.firstEvaluableDate) {
    return Object.freeze({ status: "INVALID", reasonCodes: Object.freeze(["EVALUATION_ALREADY_STARTED"]) });
  }
  const record = Object.freeze({ ...inputRecord, observedAt: recordedAtUtc });

  const identity = canonicalJson({
    hypothesisId: record.hypothesisId,
    modelId: record.modelId,
    modelVersion: record.modelVersion,
    promptVersion: record.promptVersion,
    inputHash: record.inputHash,
  });
  const id = `ai-${sha256(Buffer.from(identity, "utf8"))}`;
  const row = appendRow(registryPath, "AI_JUDGMENT", id, record, {
    ...options,
    now: () => new Date(recordedAtUtc),
  });
  return Object.freeze({ status: "RECORDED", row });
}

function projectRegistry(state) {
  return [...state.hypotheses.values()].map((hypothesis) => ({
    id: hypothesis.id,
    shortNameKo: hypothesis.shortNameKo,
    hypothesisSha256: hypothesis.hypothesisSha256,
    kContribution: hypothesis.kContribution,
    alphaSpent: hypothesis.alphaSpent,
    hold: hypothesis.hold,
    universe: hypothesis.universe,
    firstEvaluableDate: hypothesis.firstEvaluableDate,
    looks: hypothesis.looks,
    lastVerdictCode: hypothesis.verdicts.length ? "CLAIMED_" + hypothesis.verdicts[hypothesis.verdicts.length - 1].resultCode : null,
    verdictVerification: hypothesis.verdicts.length ? "NOT_VERIFIED_BY_REGISTRY" : null,
    nextLookDate: hypothesis.retired || hypothesis.verdicts.some((verdict) => TERMINAL_RESULTS.has(verdict.resultCode))
      ? null
      : (hypothesis.looks.find((look) => !hypothesis.verdicts.some((verdict) => verdict.look === look.id)) || {}).date || null,
    state: hypothesis.retired ? "RETIRED" : hypothesis.verdicts.some((verdict) => TERMINAL_RESULTS.has(verdict.resultCode))
      ? "CLAIMED_" + hypothesis.verdicts[hypothesis.verdicts.length - 1].resultCode
      : hypothesis.verdicts.length ? "OPEN_WITH_VERDICTS" : "REGISTERED",
  }));
}

function verifyRegistry(registryPath = DEFAULT_REGISTRY, checkpointPath) {
  const state = readRegistry(registryPath, checkpointPath);
  return { valid: true, rows: state.rows.length, hypotheses: state.hypotheses.size };
}

function usage() {
  return [
    "Usage:",
    "  node scripts/alpha-lab/registry.js register <hypothesisFile>",
    "  node scripts/alpha-lab/registry.js verdict <id> <look> <resultFile>",
    "  node scripts/alpha-lab/registry.js retire <id> <reason>",
    "  node scripts/alpha-lab/registry.js list",
    "  node scripts/alpha-lab/registry.js verify",
  ].join("\n");
}

function runCli(argv = process.argv.slice(2), io = process, options = {}) {
  const [command, ...args] = argv;
  const registryPath = options.registryPath || DEFAULT_REGISTRY;
  const checkpointPath = options.checkpointPath;
  try {
    if (command === "register" && args.length === 1) {
      io.stdout.write(`${JSON.stringify(registerHypothesis(registryPath, args[0], options))}\n`);
      return 0;
    }
    if (command === "verdict" && args.length === 3) {
      io.stdout.write(`${JSON.stringify(recordVerdict(registryPath, args[0], args[1], args[2], options))}\n`);
      return 0;
    }
    if (command === "retire" && args.length === 2) {
      io.stdout.write(`${JSON.stringify(retireHypothesis(registryPath, args[0], args[1], options))}\n`);
      return 0;
    }
    if (command === "list" && args.length === 0) {
      io.stdout.write(`${JSON.stringify(projectRegistry(readRegistry(registryPath, checkpointPath)), null, 2)}\n`);
      return 0;
    }
    if (command === "verify" && args.length === 0) {
      io.stdout.write(`${JSON.stringify(verifyRegistry(registryPath, checkpointPath))}\n`);
      return 0;
    }
    io.stderr.write(`${usage()}\n`);
    return 2;
  } catch (error) {
    io.stderr.write(`${error.message}\n`);
    return 1;
  }
}

if (require.main === module) process.exitCode = runCli();

module.exports = {
  DEFAULT_CHECKPOINT,
  DEFAULT_REGISTRY,
  RESULT_CODES,
  addUtcDays,
  canonicalJson,
  projectRegistry,
  readRegistry,
  recordAiResearchJudgment,
  registerHypothesis,
  retireHypothesis,
  recordVerdict,
  runCli,
  validateHypothesis,
  verifyRegistry,
};
