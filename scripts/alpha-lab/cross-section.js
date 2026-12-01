#!/usr/bin/env node
"use strict";

// Forward-only Alpha Lab cross-section recorder. Public daily candles are read
// only for a frozen hypothesis already present in the registry. This module
// has no trading, account, host, secret, or release integration.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "../..");
const DEFAULT_REGISTRY = path.join(ROOT, "research/alpha-lab/registry/events.jsonl");
const DEFAULT_PROGRAMME = path.join(ROOT, "research/alpha-lab/programme.json");
const RECORD_FILE = "observations.jsonl";
const STATUS_FILE = "status.json";
const ZERO_SHA256 = "0".repeat(64);
const HASH_RE = /^[a-f0-9]{64}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const LOOK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const MARKET_RE = /^KRW-[A-Z0-9]{1,12}$/;
const MAX_REGISTRY_BYTES = 16 * 1024 * 1024;
const MIN_FETCH_AT = Date.parse("2026-12-10T00:00:00.000Z");
const MIN_ALLOWED_LOOKBACK_DATE = "2026-12-06";
const DAILY_CLOSE_SETTLE_MS = 15 * 60 * 1000;
const BASE_LAMBDAS = Object.freeze([0.1, 0.25, 0.5, 0.75, 1]);
const ADAPTIVE_MAX_LAMBDA = 1;
const BET_BURN_IN_DAYS = 20;
const LOSS_BOUND = 0.1;
const ONE_WAY_TURNOVER_COST = 0.0015;
const RANDOM_CONTROL_VERSION = "sha256-hypothesis-date-market-rank-v1";
const UPBIT_CANDLES_URL = "https://api.upbit.com/v1/candles/days";
const HYPOTHESIS_KEYS = [
  "schemaVersion", "id", "shortNameKo", "kContribution", "alphaSpent",
  "hold", "universe", "signal", "looks",
];
const REGISTRY_ROW_KEYS = ["schemaVersion", "sequence", "rowType", "id", "recordedAtUtc", "previousRowSha256", "payload", "rowSha256"];
const REGISTRATION_PAYLOAD_KEYS = [
  "hypothesisSha256", "kContribution", "alphaSpent", "hold", "universe",
  "firstEvaluableDate", "shortNameKo", "signal", "looks",
];
const REGISTRATION_ROW_TYPES = new Set(["REGISTERED", "VERDICT", "RETIRED"]);
const REGISTRY_RESULT_CODES = new Set(["PASS", "FAIL", "FAIL_EARLY", "NOT_INFORMATIVE", "NO_INFORMATION_YET"]);
const TERMINAL_RESULTS = new Set(["PASS", "FAIL", "FAIL_EARLY"]);
const OBSERVATION_KEYS = [
  "schemaVersion", "sequence", "rowType", "id", "signalDate", "recordedAtUtc",
  "hypothesisSha256", "firstEvaluableDate", "previousRowSha256", "payload", "rowSha256",
];
const OBSERVATION_PAYLOAD_KEYS = [
  "rebalance", "ranks", "weights", "closingWeights", "lookbackCloseDate", "signalCloseDate",
  "outcomeCloseDate", "lookbackCloses", "signalCloses", "outcomeCloses",
  "dailyReturns", "portfolioReturn", "equalWeightReturn", "turnover",
  "transactionCost", "grossExcess", "netExcess", "randomControl", "pairedNetExcess",
];
const OBSERVATION_V4_PAYLOAD_KEYS = [
  ...OBSERVATION_PAYLOAD_KEYS,
  "eligibleMarkets", "daysSinceRebalance", "basketWeights", "basketClosingWeights",
  "basketPortfolioReturn", "marketState", "gapMarketDays", "droppedMarkets",
];
const NO_DATA_PAYLOAD_KEYS = [
  "lookbackCloseDate", "signalCloseDate", "outcomeCloseDate", "lookbackCloses",
  "signalCloses", "outcomeCloses", "eligibleMarkets", "marketState", "gapMarketDays",
  "droppedMarkets", "reason",
];
const RANDOM_CONTROL_KEYS = [
  "version", "seed", "ranks", "weights", "closingWeights", "portfolioReturn",
  "turnover", "transactionCost", "grossExcess", "netExcess",
];

function fail(code) {
  throw new Error(code);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function sortedKeys(value) {
  return Object.keys(value).sort();
}

function sameKeys(value, expected) {
  return isRecord(value) && JSON.stringify(sortedKeys(value)) === JSON.stringify([...expected].sort());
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

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function requireId(value, code = "HYPOTHESIS_ID_INVALID") {
  if (typeof value !== "string" || !ID_RE.test(value)) fail(code);
  return value;
}

function requireDate(value, code) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(code);
  const date = new Date(value + "T00:00:00.000Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) fail(code);
  return value;
}

function requireUtcTimestamp(value, code) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) fail(code);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value) fail(code);
  return value;
}

function addUtcDays(dateString, amount) {
  const date = new Date(requireDate(dateString, "UTC_DATE_INVALID") + "T00:00:00.000Z");
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function firstRecordableSignalDate(registration) {
  const earliestBlindSafeDate = addUtcDays(MIN_ALLOWED_LOOKBACK_DATE, registration.spec.signal.lookbackDays);
  const earliestFetchableSignalDate = candidateSignalDate(new Date(MIN_FETCH_AT + DAILY_CLOSE_SETTLE_MS));
  return [registration.firstEvaluableDate, earliestBlindSafeDate, earliestFetchableSignalDate].sort().at(-1);
}

function utcDate(now) {
  const value = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(value.getTime())) fail("CLOCK_INVALID");
  return value.toISOString().slice(0, 10);
}

function requireFinite(value, code) {
  if (typeof value !== "number" || !Number.isFinite(value)) fail(code);
  return value;
}

function nearlyEqual(left, right, tolerance = 1e-12) {
  return Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}

function supportsCrossSection(spec) {
  return Array.isArray(spec.universe) && spec.universe.length >= 20 && spec.universe.length <= 56 &&
    sameKeys(spec.signal, ["kind", "lookbackDays"]) && spec.signal.kind === "momentum" &&
    Number.isSafeInteger(spec.signal.lookbackDays) && spec.signal.lookbackDays >= 1 && spec.signal.lookbackDays <= 3650;
}

function validateHypothesis(spec, options = {}) {
  if (!sameKeys(spec, HYPOTHESIS_KEYS) || spec.schemaVersion !== 1) fail("HYPOTHESIS_SCHEMA_INVALID");
  requireId(spec.id);
  if (typeof spec.shortNameKo !== "string" || spec.shortNameKo.trim() !== spec.shortNameKo || spec.shortNameKo.length < 1 || spec.shortNameKo.length > 80) {
    fail("HYPOTHESIS_SHORT_NAME_INVALID");
  }
  if (!Number.isSafeInteger(spec.kContribution) || spec.kContribution < 1) fail("HYPOTHESIS_K_CONTRIBUTION_INVALID");
  if (typeof spec.alphaSpent !== "number" || !Number.isFinite(spec.alphaSpent) || spec.alphaSpent <= 0 || spec.alphaSpent >= 1) {
    fail("HYPOTHESIS_ALPHA_INVALID");
  }
  if (!Number.isSafeInteger(spec.hold) || spec.hold < 1 || spec.hold > 3650) fail("HYPOTHESIS_HOLD_INVALID");
  if (!Array.isArray(spec.universe) || spec.universe.length < 1 || spec.universe.length > 1000) fail("HYPOTHESIS_UNIVERSE_INVALID");
  for (let index = 0; index < spec.universe.length; index += 1) {
    const market = spec.universe[index];
    if (typeof market !== "string" || !MARKET_RE.test(market)) fail("HYPOTHESIS_MARKET_INVALID");
    if (index > 0 && spec.universe[index - 1] >= market) fail("HYPOTHESIS_UNIVERSE_MUST_BE_SORTED_UNIQUE");
  }
  if (!isRecord(spec.signal) || typeof spec.signal.kind !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(spec.signal.kind)) fail("HYPOTHESIS_SIGNAL_INVALID");
  if (spec.signal.kind === "momentum" &&
      (!sameKeys(spec.signal, ["kind", "lookbackDays"]) || !Number.isSafeInteger(spec.signal.lookbackDays) ||
       spec.signal.lookbackDays < 1 || spec.signal.lookbackDays > 3650)) fail("HYPOTHESIS_MOMENTUM_SIGNAL_INVALID");
  if (!Array.isArray(spec.looks) || spec.looks.length === 0 || spec.looks.length > 64) fail("HYPOTHESIS_LOOKS_INVALID");
  const lookIds = new Set();
  let previousDate = null;
  for (const look of spec.looks) {
    if (!sameKeys(look, ["id", "date"])) fail("HYPOTHESIS_LOOK_INVALID");
    if (typeof look.id !== "string" || !LOOK_ID_RE.test(look.id)) fail("HYPOTHESIS_LOOK_ID_INVALID");
    requireDate(look.date, "HYPOTHESIS_LOOK_DATE_INVALID");
    if (lookIds.has(look.id) || (previousDate !== null && look.date <= previousDate)) fail("HYPOTHESIS_LOOK_ORDER_INVALID");
    lookIds.add(look.id);
    previousDate = look.date;
  }
  if (!supportsCrossSection(spec) && options.allowUnsupported !== true) fail("HYPOTHESIS_SIGNAL_OR_UNIVERSE_UNSUPPORTED");
  return spec;
}

function registrationPayloadToSpec(id, payload, recordedAtUtc, rowSha256) {
  if (!sameKeys(payload, REGISTRATION_PAYLOAD_KEYS)) fail("REGISTRY_REGISTRATION_PAYLOAD_INVALID");
  const spec = {
    schemaVersion: 1,
    id,
    shortNameKo: payload.shortNameKo,
    kContribution: payload.kContribution,
    alphaSpent: payload.alphaSpent,
    hold: payload.hold,
    universe: payload.universe,
    signal: payload.signal,
    looks: payload.looks,
  };
  validateHypothesis(spec, { allowUnsupported: true });
  requireDate(payload.firstEvaluableDate, "REGISTRY_FIRST_EVALUABLE_DATE_INVALID");
  if (typeof payload.hypothesisSha256 !== "string" || !HASH_RE.test(payload.hypothesisSha256)) fail("REGISTRY_HYPOTHESIS_HASH_INVALID");
  const expectedHash = sha256(Buffer.from(canonicalJson(spec) + "\n", "utf8"));
  if (payload.hypothesisSha256 !== expectedHash) fail("REGISTRY_HYPOTHESIS_HASH_MISMATCH");
  const earliestFirstDate = addUtcDays(recordedAtUtc.slice(0, 10), 1);
  if (payload.firstEvaluableDate < earliestFirstDate) fail("REGISTRY_FIRST_EVALUABLE_DATE_TOO_EARLY");
  if (spec.looks.some((look) => look.date < payload.firstEvaluableDate)) fail("REGISTRY_LOOK_BEFORE_FIRST_EVALUABLE_DATE");
  return {
    spec,
    firstEvaluableDate: payload.firstEvaluableDate,
    hypothesisSha256: expectedHash,
    registeredAtUtc: recordedAtUtc,
    registrationRowSha256: rowSha256,
    verdicts: [],
    retired: false,
    active: true,
    supported: supportsCrossSection(spec),
  };
}

function normalizeDecimal(value) {
  let { coefficient, scale } = value;
  while (scale > 0 && coefficient % 10n === 0n) {
    coefficient /= 10n;
    scale -= 1;
  }
  return { coefficient, scale };
}

function decimalParts(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) fail("ANNUAL_ALPHA_VALUE_INVALID");
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value));
  if (!match) fail("ANNUAL_ALPHA_VALUE_INVALID");
  const fraction = match[3] || "";
  const exponent = Number(match[4] || 0);
  let coefficient = BigInt(`${match[1]}${match[2]}${fraction}`);
  let scale = fraction.length - exponent;
  if (scale < 0) {
    coefficient *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return normalizeDecimal({ coefficient, scale });
}

function addDecimals(left, right) {
  const scale = Math.max(left.scale, right.scale);
  return normalizeDecimal({
    coefficient: left.coefficient * 10n ** BigInt(scale - left.scale) +
      right.coefficient * 10n ** BigInt(scale - right.scale),
    scale,
  });
}

function compareDecimals(left, right) {
  const scale = Math.max(left.scale, right.scale);
  const alignedLeft = left.coefficient * 10n ** BigInt(scale - left.scale);
  const alignedRight = right.coefficient * 10n ** BigInt(scale - right.scale);
  return alignedLeft < alignedRight ? -1 : alignedLeft > alignedRight ? 1 : 0;
}

function annualAlphaFromFile(programmePath) {
  const bytes = readRegularBytes(programmePath, "PROGRAMME", 64 * 1024);
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail("PROGRAMME_UTF8_INVALID");
  }
  if (text.includes("\r")) fail("PROGRAMME_NEWLINES_INVALID");
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    fail("PROGRAMME_JSON_INVALID");
  }
  if (!sameKeys(config, ["annualAlpha", "schemaVersion"]) ||
      config.schemaVersion !== 1 || typeof config.annualAlpha !== "number" ||
      !Number.isFinite(config.annualAlpha) || config.annualAlpha <= 0 || config.annualAlpha >= 1 ||
      text !== canonicalJson(config) + "\n") {
    fail("PROGRAMME_CONFIG_INVALID");
  }
  return decimalParts(config.annualAlpha);
}

function programmePathFor(registryPath, programmePath) {
  if (programmePath) return path.resolve(programmePath);
  const resolvedRegistry = path.resolve(registryPath);
  if (resolvedRegistry !== path.resolve(DEFAULT_REGISTRY)) {
    return path.join(path.dirname(resolvedRegistry), "programme.json");
  }
  return DEFAULT_PROGRAMME;
}

function assertAnnualAlphaBudget(registrations, registryPath, programmePath) {
  if (registrations.length === 0) return;
  const annualAlpha = annualAlphaFromFile(programmePathFor(registryPath, programmePath));
  const spentByYear = new Map();
  for (const registration of registrations) {
    requireUtcTimestamp(registration.registeredAtUtc, "REGISTRY_TIMESTAMP_INVALID");
    const year = registration.registeredAtUtc.slice(0, 4);
    const spent = addDecimals(spentByYear.get(year) || decimalParts(0), decimalParts(registration.spec.alphaSpent));
    if (compareDecimals(spent, annualAlpha) > 0) fail("ANNUAL_ALPHA_BUDGET_EXCEEDED:" + year);
    spentByYear.set(year, spent);
  }
}

function validateRegistryRow(row, expectedSequence, expectedPreviousHash) {
  if (!sameKeys(row, REGISTRY_ROW_KEYS)) fail("REGISTRY_ROW_KEYS_INVALID");
  if (row.schemaVersion !== 1 || row.sequence !== expectedSequence || !REGISTRATION_ROW_TYPES.has(row.rowType)) fail("REGISTRY_ROW_TYPE_OR_SEQUENCE_INVALID");
  requireId(row.id, "REGISTRY_ID_INVALID");
  requireUtcTimestamp(row.recordedAtUtc, "REGISTRY_TIMESTAMP_INVALID");
  if (!isRecord(row.payload)) fail("REGISTRY_PAYLOAD_INVALID");
  if (row.previousRowSha256 !== expectedPreviousHash) fail("REGISTRY_CHAIN_LINK_INVALID");
  if (typeof row.rowSha256 !== "string" || !HASH_RE.test(row.rowSha256)) fail("REGISTRY_ROW_HASH_INVALID");
  const { rowSha256, ...body } = row;
  if (sha256(Buffer.from(canonicalJson(body), "utf8")) !== rowSha256) fail("REGISTRY_ROW_HASH_MISMATCH");
}

function applyRegistryRow(state, row) {
  const previousRow = state.rows.at(-1);
  if (previousRow && row.recordedAtUtc < previousRow.recordedAtUtc) fail("REGISTRY_TIMESTAMP_REGRESSED");
  const registration = state.hypotheses.get(row.id);
  if (!isRecord(row.payload)) fail("REGISTRY_PAYLOAD_INVALID");
  if (row.rowType === "REGISTERED") {
    if (registration) fail("REGISTRY_DUPLICATE_HYPOTHESIS_ID:" + row.id);
    const item = registrationPayloadToSpec(row.id, row.payload, row.recordedAtUtc, row.rowSha256);
    if (state.hashes.has(item.hypothesisSha256)) fail("REGISTRY_DUPLICATE_HYPOTHESIS_HASH");
    const semanticHash = sha256(Buffer.from(canonicalJson({
      schemaVersion: item.spec.schemaVersion,
      hold: item.spec.hold,
      universe: item.spec.universe,
      signal: item.spec.signal,
    }), "utf8"));
    if (state.semanticHashes.has(semanticHash)) fail("REGISTRY_HYPOTHESIS_SEMANTIC_DUPLICATE");
    state.hashes.set(item.hypothesisSha256, row.id);
    state.semanticHashes.set(semanticHash, row.id);
    state.hypotheses.set(row.id, item);
    return;
  }
  if (!registration) fail("REGISTRY_EVENT_BEFORE_REGISTRATION:" + row.id);
  if (row.rowType === "VERDICT") {
    if (registration.retired || registration.verdicts.some((verdict) => TERMINAL_RESULTS.has(verdict.resultCode))) fail("REGISTRY_VERDICT_AFTER_TERMINAL_STATE");
    if (!sameKeys(row.payload, ["evidenceEvaluatedAtUtc", "evidenceSha256", "look", "lookDate", "resultCode"])) fail("REGISTRY_VERDICT_PAYLOAD_INVALID");
    const look = registration.spec.looks.find((candidate) => candidate.id === row.payload.look);
    if (!look || look.date !== row.payload.lookDate) fail("REGISTRY_VERDICT_LOOK_INVALID");
    requireDate(row.payload.lookDate, "REGISTRY_VERDICT_LOOK_DATE_INVALID");
    if (row.recordedAtUtc.slice(0, 10) < row.payload.lookDate) fail("REGISTRY_VERDICT_RECORDED_BEFORE_LOOK");
    requireUtcTimestamp(row.payload.evidenceEvaluatedAtUtc, "REGISTRY_VERDICT_EVIDENCE_TIME_INVALID");
    if (row.payload.evidenceEvaluatedAtUtc.slice(0, 10) < row.payload.lookDate || row.payload.evidenceEvaluatedAtUtc > row.recordedAtUtc) fail("REGISTRY_VERDICT_EVIDENCE_TIME_INVALID");
    if (!REGISTRY_RESULT_CODES.has(row.payload.resultCode)) fail("REGISTRY_VERDICT_RESULT_INVALID");
    if (typeof row.payload.evidenceSha256 !== "string" || !HASH_RE.test(row.payload.evidenceSha256)) fail("REGISTRY_VERDICT_EVIDENCE_HASH_INVALID");
    if (row.payload.lookDate < registration.firstEvaluableDate) fail("REGISTRY_VERDICT_BEFORE_FIRST_EVALUABLE");
    if (registration.verdicts.some((verdict) => verdict.look === row.payload.look)) fail("REGISTRY_DUPLICATE_LOOK_VERDICT");
    const nextLook = registration.spec.looks.find((candidate) => !registration.verdicts.some((verdict) => verdict.look === candidate.id));
    if (!nextLook || nextLook.id !== row.payload.look) fail("REGISTRY_VERDICT_LOOK_OUT_OF_ORDER");
    registration.verdicts.push({
      look: row.payload.look,
      lookDate: row.payload.lookDate,
      resultCode: row.payload.resultCode,
      evidenceSha256: row.payload.evidenceSha256,
    });
    if (TERMINAL_RESULTS.has(row.payload.resultCode) || registration.verdicts.length >= registration.spec.looks.length) registration.active = false;
    return;
  }
  if (row.rowType === "RETIRED") {
    if (!sameKeys(row.payload, ["reason"]) || typeof row.payload.reason !== "string" || row.payload.reason.trim() !== row.payload.reason || row.payload.reason.length < 1 || row.payload.reason.length > 1000) {
      fail("REGISTRY_RETIRED_PAYLOAD_INVALID");
    }
    if (registration.retired) fail("REGISTRY_DUPLICATE_RETIREMENT");
    registration.retired = true;
    registration.active = false;
    return;
  }
  fail("REGISTRY_ROW_TYPE_INVALID");
}

function assertRegularFileOrMissing(filePath, codePrefix) {
  try {
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) fail(codePrefix + "_PATH_NOT_REGULAR_FILE");
  } catch (error) {
    if (error && error.code === "ENOENT") return false;
    throw error;
  }
  return true;
}

function readRegularBytes(filePath, codePrefix, maximumBytes, missingAllowed = false) {
  let fd;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  } catch (error) {
    if (error && error.code === "ENOENT" && missingAllowed) return null;
    if (error && error.code === "ELOOP") fail(codePrefix + "_PATH_NOT_REGULAR_FILE");
    if (error && error.code === "ENOENT") fail(codePrefix + "_FILE_NOT_FOUND");
    throw error;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) fail(codePrefix + "_PATH_NOT_REGULAR_FILE");
    if (stat.size > maximumBytes) fail(codePrefix + "_FILE_TOO_LARGE");
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function readRegistry(filePath = DEFAULT_REGISTRY) {
  let registryModule;
  try {
    registryModule = require("./registry.js");
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND" || !String(error.message).includes("./registry.js")) throw error;
  }
  if (registryModule && typeof registryModule.readRegistry === "function") {
    const state = registryModule.readRegistry(path.resolve(filePath));
    if (!state || !(state.hypotheses instanceof Map) || !Array.isArray(state.rows)) fail("E1_REGISTRY_PROJECTION_INVALID");
    const registrations = [];
    for (const item of state.hypotheses.values()) {
      const spec = validateHypothesis({
        schemaVersion: 1,
        id: item.id,
        shortNameKo: item.shortNameKo,
        kContribution: item.kContribution,
        alphaSpent: item.alphaSpent,
        hold: item.hold,
        universe: item.universe,
        signal: item.signal,
        looks: item.looks,
      }, { allowUnsupported: true });
      const hypothesisSha256 = sha256(Buffer.from(canonicalJson(spec) + "\n", "utf8"));
      if (hypothesisSha256 !== item.hypothesisSha256) fail("E1_REGISTRY_HYPOTHESIS_HASH_MISMATCH");
      const registrationRow = state.rows.find((row) => row.rowType === "REGISTERED" && row.id === item.id);
      if (!registrationRow) fail("E1_REGISTRY_REGISTERED_ROW_MISSING");
      const active = !item.retired &&
        !item.verdicts.some((verdict) => TERMINAL_RESULTS.has(verdict.resultCode)) &&
        item.verdicts.length < item.looks.length;
      registrations.push({
        spec,
        firstEvaluableDate: item.firstEvaluableDate,
        hypothesisSha256,
        registeredAtUtc: item.registeredAtUtc,
        registrationRowSha256: registrationRow.rowSha256,
        verdicts: item.verdicts,
        retired: Boolean(item.retired),
        active,
        supported: supportsCrossSection(spec),
      });
    }
    return registrations;
  }
  const registryPath = path.resolve(filePath);
  const bytes = readRegularBytes(registryPath, "REGISTRY", MAX_REGISTRY_BYTES, true);
  if (bytes === null) return [];
  if (bytes.length === 0) return [];
  if (bytes[bytes.length - 1] !== 0x0a || bytes.includes(0x0d)) fail("REGISTRY_JSONL_INVALID");
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail("REGISTRY_UTF8_INVALID");
  }
  const lines = text.slice(0, -1).split("\n");
  if (lines.some((line) => line.length === 0)) fail("REGISTRY_BLANK_ROW_INVALID");
  const state = { rows: [], hypotheses: new Map(), hashes: new Map(), semanticHashes: new Map() };
  let previousHash = ZERO_SHA256;
  for (let index = 0; index < lines.length; index += 1) {
    let row;
    try {
      row = JSON.parse(lines[index]);
    } catch {
      fail("REGISTRY_JSON_INVALID_AT_LINE:" + (index + 1));
    }
    if (canonicalJson(row) !== lines[index]) fail("REGISTRY_ROW_NOT_CANONICAL_AT_LINE:" + (index + 1));
    validateRegistryRow(row, index + 1, previousHash);
    applyRegistryRow(state, row);
    state.rows.push(row);
    previousHash = row.rowSha256;
  }
  return [...state.hypotheses.values()];
}

function verifyRegistryAnchor(filePath, sequence, expectedHash, approvedAtUtc) {
  if (!Number.isSafeInteger(sequence) || sequence < 0 || typeof expectedHash !== "string" || !HASH_RE.test(expectedHash)) {
    fail("REGISTRY_ANCHOR_INVALID");
  }
  // Validate every row and chain link before comparing the approved historical tip.
  readRegistry(filePath);
  const bytes = readRegularBytes(path.resolve(filePath), "REGISTRY", MAX_REGISTRY_BYTES, true);
  const lines = bytes === null || bytes.length === 0 ? [] : bytes.toString("utf8").trimEnd().split("\n");
  if (sequence > lines.length) fail("REGISTRY_ANCHOR_MISMATCH");
  const actualHash = sequence === 0 ? ZERO_SHA256 : JSON.parse(lines[sequence - 1]).rowSha256;
  if (actualHash !== expectedHash) fail("REGISTRY_ANCHOR_MISMATCH");
  if (typeof approvedAtUtc !== "string" || !Number.isFinite(Date.parse(approvedAtUtc))) fail("REGISTRY_ANCHOR_INVALID");
  for (const line of lines.slice(sequence)) {
    const row = JSON.parse(line);
    if (row.rowType === "REGISTERED" && Date.parse(row.recordedAtUtc) < Date.parse(approvedAtUtc)) {
      fail("REGISTRY_ANCHOR_OLD_REGISTRATION");
    }
  }
  return true;
}

function readHypothesisFile(filePath) {
  const bytes = readRegularBytes(filePath, "HYPOTHESIS", 1024 * 1024);
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    fail("HYPOTHESIS_FILE_UTF8_INVALID");
  }
  if (text.includes("\r")) fail("HYPOTHESIS_FILE_MUST_USE_LF");
  let spec;
  try {
    spec = JSON.parse(text);
  } catch {
    fail("HYPOTHESIS_FILE_JSON_INVALID");
  }
  validateHypothesis(spec);
  const canonicalText = canonicalJson(spec) + "\n";
  if (text !== canonicalText) fail("HYPOTHESIS_FILE_NOT_CANONICAL");
  const hypothesisSha256 = sha256(bytes);
  return { spec, hypothesisSha256 };
}

function findRegistration(spec, hypothesisSha256, registryPath = DEFAULT_REGISTRY) {
  const registration = readRegistry(registryPath).find((item) => item.spec.id === spec.id);
  if (!registration) fail("HYPOTHESIS_NOT_REGISTERED:" + spec.id);
  if (registration.hypothesisSha256 !== hypothesisSha256 || canonicalJson(registration.spec) !== canonicalJson(spec)) {
    fail("HYPOTHESIS_REGISTRATION_HASH_OR_CONTENT_MISMATCH");
  }
  return registration;
}

function readDateFromUpbit(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value)) fail("UPBIT_CANDLE_TIMESTAMP_INVALID");
  return requireDate(value.slice(0, 10), "UPBIT_CANDLE_DATE_INVALID");
}

function normalizeCandleRows(rows, todayUtc, target = new Map()) {
  if (!Array.isArray(rows)) fail("UPBIT_CANDLE_PAGE_INVALID");
  for (const row of rows) {
    if (!isRecord(row)) fail("UPBIT_CANDLE_INVALID");
    const date = readDateFromUpbit(row.candle_date_time_utc);
    const close = requireFinite(row.trade_price, "UPBIT_CLOSE_INVALID");
    if (close <= 0) fail("UPBIT_CLOSE_INVALID");
    if (date >= todayUtc) continue; // The current UTC day is incomplete.
    if (target.has(date)) {
      if (target.get(date) !== close) fail("UPBIT_CANDLE_CONFLICTING_DUPLICATE_DATE");
      continue;
    }
    target.set(date, close);
  }
  return target;
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function createRateLimitedFetcher(fetchImpl = globalThis.fetch, clock = () => Date.now()) {
  if (typeof fetchImpl !== "function") fail("FETCH_UNAVAILABLE");
  let nextStartAt = 0;
  return async function fetchMarketCandles(market, count, to) {
    const waitMs = Math.max(0, nextStartAt - clock());
    nextStartAt = Math.max(nextStartAt, clock()) + 125;
    if (waitMs > 0) await delay(waitMs);
    const url = new URL(UPBIT_CANDLES_URL);
    url.searchParams.set("market", market);
    url.searchParams.set("count", String(count));
    if (to) url.searchParams.set("to", to);
    const response = await fetchImpl(url, { method: "GET", headers: { accept: "application/json" }, signal: AbortSignal.timeout(15000) });
    if (!response || response.ok !== true) fail("UPBIT_HTTP_ERROR:" + (response ? response.status : "NO_RESPONSE"));
    let body;
    try {
      body = await response.json();
    } catch {
      fail("UPBIT_JSON_INVALID");
    }
    return body;
  };
}

async function fetchUniverseCandles(spec, now, fetcher = createRateLimitedFetcher(), firstSignalDate = candidateSignalDate(now)) {
  const todayUtc = utcDate(now);
  const signalDate = candidateSignalDate(now);
  const outcomeDate = addUtcDays(signalDate, 1);
  requireDate(firstSignalDate, "RECOVERY_SIGNAL_DATE_INVALID");
  if (firstSignalDate > signalDate) fail("RECOVERY_SIGNAL_DATE_INVALID");
  const earliestRequiredDate = addUtcDays(firstSignalDate, -spec.signal.lookbackDays);
  if (earliestRequiredDate < MIN_ALLOWED_LOOKBACK_DATE) fail("BLIND_LOOKBACK_WINDOW_NOT_CLEARED");
  const requiredDates = [];
  for (let date = earliestRequiredDate; date <= outcomeDate; date = addUtcDays(date, 1)) requiredDates.push(date);
  const result = new Map();
  let cursor = 0;
  const workers = Array.from({ length: Math.min(4, spec.universe.length) }, async () => {
    while (cursor < spec.universe.length) {
      const market = spec.universe[cursor];
      cursor += 1;
      const byDate = new Map();
      let remaining = requiredDates.length;
      while (remaining > 0) {
        const pageCount = Math.min(200, remaining);
        const pageStart = remaining - pageCount;
        const expectedDates = requiredDates.slice(pageStart, remaining);
        const to = addUtcDays(expectedDates[expectedDates.length - 1], 1) + "T00:00:00Z";
        const rows = await fetcher(market, pageCount, to);
        if (!Array.isArray(rows) || rows.length > pageCount) fail("UPBIT_CANDLE_PAGE_INVALID:" + market);
        const responseDates = rows.map((row) => readDateFromUpbit(row && row.candle_date_time_utc));
        if (new Set(responseDates).size !== responseDates.length || responseDates.some((date) => date > expectedDates[expectedDates.length - 1])) {
          fail("UPBIT_CANDLE_RANGE_INVALID:" + market);
        }
        if (responseDates.some((date) => date < MIN_ALLOWED_LOOKBACK_DATE)) fail("UPBIT_CANDLE_BEFORE_BLIND_WINDOW:" + market);
        normalizeCandleRows(rows, todayUtc, byDate);
        remaining = pageStart;
      }
      result.set(market, byDate);
    }
  });
  await Promise.all(workers);
  const commonDates = requiredDates.filter((date) => [...result.values()].every((byDate) => byDate.has(date)));
  return { candlesByMarket: result, commonDates };
}

// Stored closes are append-only. A changed upstream value is recorded separately;
// the original value remains the input used to compute existing observations.
function persistCloses(directory, fetched, recordedAtUtc) {
  const target = path.resolve(directory);
  fs.mkdirSync(target, { recursive: true });
  const lockPath = path.join(target, "closes.lock");
  let lock;
  try {
    try { lock = fs.openSync(lockPath, "wx", 0o600); }
    catch (error) { if (error.code === "EEXIST") fail("CLOSES_WRITER_LOCKED"); throw error; }
    const file = path.join(target, "closes.jsonl");
    const revisionsFile = path.join(target, "revisions.jsonl");
    const store = new Map();
    if (assertRegularFileOrMissing(file, "CLOSES")) {
      const contents = fs.readFileSync(file, "utf8");
      if (contents && !contents.endsWith("\n")) fail("CLOSES_STORE_TRUNCATED");
      for (const line of contents.split("\n").filter(Boolean)) {
        let row;
        try { row = JSON.parse(line); } catch { fail("CLOSES_STORE_INVALID"); }
        if (!sameKeys(row, ["market", "date", "close"]) || !MARKET_RE.test(row.market) ||
            canonicalJson(row) !== line || typeof row.close !== "number" || !Number.isFinite(row.close) || row.close <= 0) fail("CLOSES_STORE_INVALID");
        requireDate(row.date, "CLOSES_STORE_DATE_INVALID");
        if (row.date < MIN_ALLOWED_LOOKBACK_DATE) fail("CLOSES_STORE_BEFORE_BLIND_WINDOW");
        if (!store.has(row.market)) store.set(row.market, new Map());
        if (store.get(row.market).has(row.date)) fail("CLOSES_STORE_DUPLICATE");
        store.get(row.market).set(row.date, row.close);
      }
    }
    const additions = [], revisions = [];
    for (const [market, values] of fetched) {
      if (!store.has(market)) store.set(market, new Map());
      const saved = store.get(market);
      for (const [date, close] of values) {
        if (!saved.has(date)) {
          saved.set(date, close);
          additions.push({ market, date, close });
        } else if (saved.get(date) !== close) {
          revisions.push({ market, date, storedClose: saved.get(date), observedClose: close, recordedAtUtc });
        }
      }
    }
    if (additions.length) fs.appendFileSync(file, additions.map(canonicalJson).join("\n") + "\n", { mode: 0o600 });
    if (revisions.length) fs.appendFileSync(revisionsFile, revisions.map(canonicalJson).join("\n") + "\n", { mode: 0o600 });
    return store;
  } finally {
    if (lock !== undefined) {
      fs.closeSync(lock);
      fs.unlinkSync(lockPath);
    }
  }
}

function candidateSignalDate(now) {
  const value = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(value.getTime())) fail("CLOCK_INVALID");
  const midnight = new Date(value.toISOString().slice(0, 10) + "T00:00:00.000Z");
  // A candle labelled D closes at the start of D+1. The observation for D-1
  // becomes available only after the completed D candle is published.
  midnight.setUTCDate(midnight.getUTCDate() - 2);
  return midnight.toISOString().slice(0, 10);
}

function assertFetchWindow(now) {
  const time = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (!Number.isFinite(time)) fail("CLOCK_INVALID");
  if (time < MIN_FETCH_AT) return { allowed: false, reason: "FETCH_DATE_NOT_REACHED" };
  const value = new Date(time);
  const midnight = Date.parse(value.toISOString().slice(0, 10) + "T00:00:00.000Z");
  if (time < midnight + DAILY_CLOSE_SETTLE_MS) return { allowed: false, reason: "DAILY_CLOSE_SETTLING" };
  return { allowed: true, reason: null };
}

function topWeightsFromRanks(ranks, universe) {
  const weights = new Map(universe.map((market) => [market, 0]));
  const topCount = Math.round(ranks.length / 3);
  for (const row of ranks.slice(0, topCount)) weights.set(row.market, 1 / topCount);
  return weights;
}

function exactNumericRows(universe, rows, code) {
  if (!Array.isArray(rows) || rows.length !== universe.length) fail(code);
  const result = new Map();
  for (let index = 0; index < universe.length; index += 1) {
    const row = rows[index];
    if (!sameKeys(row, ["market", "value"]) || row.market !== universe[index]) fail(code);
    const value = requireFinite(row.value, code);
    result.set(row.market, value);
  }
  return result;
}

function exactNullableNumericRows(universe, rows, code) {
  if (!Array.isArray(rows) || rows.length !== universe.length) fail(code);
  const result = new Map();
  for (let index = 0; index < universe.length; index += 1) {
    const row = rows[index];
    if (!sameKeys(row, ["market", "value"]) || row.market !== universe[index]) fail(code);
    if (row.value !== null && (typeof row.value !== "number" || !Number.isFinite(row.value) || row.value <= 0)) fail(code);
    result.set(row.market, row.value);
  }
  return result;
}

function mapToWeightRows(universe, weights) {
  return universe.map((market) => ({ market, weight: weights.get(market) }));
}

function rankMomentum(spec, lookbackCloses, signalCloses, eligibleUniverse = spec.universe) {
  const ranks = eligibleUniverse.map((market) => ({
    market,
    score: signalCloses.get(market) / lookbackCloses.get(market) - 1,
  })).sort((left, right) => right.score - left.score || left.market.localeCompare(right.market));
  for (let index = 0; index < ranks.length; index += 1) ranks[index].rank = index + 1;
  return ranks;
}

function rankRandomControl(spec, hypothesisSha256, signalDate, eligibleUniverse = spec.universe) {
  const seed = sha256(Buffer.from(`${hypothesisSha256}\n${signalDate}\n${RANDOM_CONTROL_VERSION}`, "utf8"));
  const ranks = eligibleUniverse.map((market) => ({
    market,
    randomKey: sha256(Buffer.from(`${seed}\n${market}`, "utf8")),
  })).sort((left, right) => left.randomKey < right.randomKey ? -1 : left.randomKey > right.randomKey ? 1 : left.market < right.market ? -1 : left.market > right.market ? 1 : 0)
    .map((row, index) => ({ market: row.market, rank: index + 1 }));
  return { version: RANDOM_CONTROL_VERSION, seed, ranks };
}

function randomRankRowsEqual(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length && actual.every((row, index) =>
    sameKeys(row, ["market", "rank"]) && row.market === expected[index].market && row.rank === expected[index].rank);
}

function rankRowsEqual(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length && actual.every((row, index) =>
    sameKeys(row, ["market", "score", "rank"]) && row.market === expected[index].market &&
    row.rank === expected[index].rank && nearlyEqual(row.score, expected[index].score));
}

function mapFromWeightRows(universe, rows, code) {
  if (!Array.isArray(rows) || rows.length !== universe.length) fail(code);
  const result = new Map();
  for (let index = 0; index < universe.length; index += 1) {
    const row = rows[index];
    if (!sameKeys(row, ["market", "weight"]) || row.market !== universe[index]) fail(code);
    const weight = requireFinite(row.weight, code);
    if (weight < 0 || weight > 1) fail(code);
    result.set(row.market, weight);
  }
  return result;
}

function driftWeightsAfterReturns(universe, weights, dailyReturns, portfolioReturn, code) {
  const portfolioGrowth = 1 + portfolioReturn;
  if (!Number.isFinite(portfolioGrowth) || portfolioGrowth <= 0) fail(code);
  const closingWeights = new Map();
  let total = 0;
  for (const market of universe) {
    const assetGrowth = 1 + dailyReturns.get(market);
    if (!Number.isFinite(assetGrowth) || assetGrowth < 0) fail(code);
    const weight = weights.get(market) * assetGrowth / portfolioGrowth;
    if (!Number.isFinite(weight) || weight < 0 || weight > 1) fail(code);
    closingWeights.set(market, weight);
    total += weight;
  }
  if (!nearlyEqual(total, 1)) fail(code);
  return closingWeights;
}

// The last observed close stays fixed while a market is missing. A recovered
// close realizes the entire move; a fourth missing day removes the position.
function valueMarketClose(lastClose, nextClose, missingDays) {
  if (!Number.isSafeInteger(missingDays) || missingDays < 0) fail("MARKET_CLOSE_STATE_INVALID");
  if (missingDays > 3) fail("MARKET_ALREADY_DROPPED");
  if (!Number.isFinite(lastClose) || lastClose <= 0) fail("MARKET_CLOSE_STATE_INVALID");
  if (nextClose !== null && (!Number.isFinite(nextClose) || nextClose <= 0)) fail("MARKET_CLOSE_INVALID");
  if (nextClose !== null) return { dailyReturn: nextClose / lastClose - 1, lastClose: nextClose, missingDays: 0, dropped: false };
  const nextMissingDays = missingDays + 1;
  return nextMissingDays > 3
    ? { dailyReturn: -1, lastClose: 0, missingDays: 4, dropped: true }
    : { dailyReturn: 0, lastClose, missingDays: nextMissingDays, dropped: false };
}

function calculatePortfolioMetrics(universe, weights, previousWeights, dailyReturns, equalWeightReturn, rebalance, code) {
  const portfolioReturn = universe.reduce((sum, market) => sum + weights.get(market) * dailyReturns.get(market), 0);
  const closingWeights = driftWeightsAfterReturns(universe, weights, dailyReturns, portfolioReturn, code);
  const turnover = rebalance
    ? universe.reduce((sum, market) => sum + Math.abs(weights.get(market) - previousWeights.get(market)), 0)
    : 0;
  const transactionCost = ONE_WAY_TURNOVER_COST * turnover;
  const grossExcess = portfolioReturn - equalWeightReturn;
  const netExcess = grossExcess - transactionCost;
  return { portfolioReturn, closingWeights, equalWeightReturn, turnover, transactionCost, grossExcess, netExcess };
}

function mapClosesToRows(universe, values) {
  return universe.map((market) => ({ market, value: values.get(market) }));
}

function closeMapForDate(candlesByMarket, universe, date) {
  const result = new Map();
  for (const market of universe) {
    const byDate = candlesByMarket.get(market);
    result.set(market, byDate && byDate.has(date) ? byDate.get(date) : null);
  }
  return result;
}

function nullableClosesToRows(universe, values) {
  return universe.map((market) => ({ market, value: values.get(market) ?? null }));
}

function marketStateRows(universe, states) {
  return universe.map((market) => ({ market, ...states.get(market) }));
}

function readMarketStateRows(universe, rows, code) {
  if (!Array.isArray(rows) || rows.length !== universe.length) fail(code);
  const states = new Map();
  for (let index = 0; index < universe.length; index += 1) {
    const row = rows[index];
    if (!sameKeys(row, ["market", "lastClose", "missingDays", "dropped"]) || row.market !== universe[index] ||
        (row.lastClose !== null && (typeof row.lastClose !== "number" || !Number.isFinite(row.lastClose) || row.lastClose < 0)) ||
        !Number.isSafeInteger(row.missingDays) || row.missingDays < 0 || row.missingDays > 4 || typeof row.dropped !== "boolean" ||
        row.dropped !== (row.missingDays === 4) || (row.dropped ? row.lastClose !== 0 : row.lastClose === 0)) fail(code);
    states.set(row.market, { lastClose: row.lastClose, missingDays: row.missingDays, dropped: row.dropped });
  }
  return states;
}

function previousMarketStates(registration, previousObservation, signalCloses) {
  const universe = registration.spec.universe;
  if (previousObservation && previousObservation.schemaVersion === 4) {
    const states = readMarketStateRows(universe, previousObservation.payload.marketState, "OBSERVATION_MARKET_STATE_INVALID");
    const previousOutcome = exactNullableNumericRows(universe, previousObservation.payload.outcomeCloses, "OBSERVATION_CLOSES_INVALID");
    for (const market of universe) {
      if (signalCloses.get(market) !== previousOutcome.get(market)) fail("OBSERVATION_CLOSE_CONTINUITY_INVALID:" + market);
    }
    return states;
  }
  if (previousObservation && previousObservation.schemaVersion === 3) {
    const previousOutcome = exactNumericRows(universe, previousObservation.payload.outcomeCloses, "OBSERVATION_CLOSES_INVALID");
    for (const market of universe) if (signalCloses.get(market) !== previousOutcome.get(market)) fail("OBSERVATION_CLOSE_CONTINUITY_INVALID:" + market);
    return new Map(universe.map((market) => [market, { lastClose: previousOutcome.get(market), missingDays: 0, dropped: false }]));
  }
  return new Map(universe.map((market) => {
    const close = signalCloses.get(market);
    return [market, close === null ? { lastClose: null, missingDays: 0, dropped: false } : { lastClose: close, missingDays: 0, dropped: false }];
  }));
}

function positiveWeightMarkets(universe, ...weightMaps) {
  const held = new Set();
  for (const weights of weightMaps) {
    if (!weights) continue;
    for (const market of universe) if ((weights.get(market) || 0) > 1e-12) held.add(market);
  }
  return held;
}

function previousHeldMarkets(registration, previousObservation) {
  const universe = registration.spec.universe;
  if (!previousObservation || previousObservation.rowType === "NO_DATA") return new Set();
  const candidate = priorWeights(registration, previousObservation, "closingWeights", "OBSERVATION_WEIGHTS_INVALID");
  const random = priorWeights(registration, previousObservation, "randomControl.closingWeights", "OBSERVATION_RANDOM_CONTROL_WEIGHTS_INVALID");
  if (previousObservation.schemaVersion === 3) return new Set(universe);
  const basket = mapFromWeightRows(universe, previousObservation.payload.basketClosingWeights, "OBSERVATION_BASKET_WEIGHTS_INVALID");
  return positiveWeightMarkets(universe, candidate, random, basket);
}

function advanceMarketStates(universe, signalCloses, outcomeCloses, openingStates, heldMarkets, previouslyHeldMarkets) {
  const dailyReturns = new Map();
  const nextStates = new Map();
  let gapMarketDays = 0;
  let newlyDroppedMarkets = 0;
  for (const market of universe) {
    const openingState = openingStates.get(market);
    const outcomeClose = outcomeCloses.get(market);
    if (!openingState) fail("OBSERVATION_MARKET_STATE_INVALID");
    if (!heldMarkets.has(market)) {
      dailyReturns.set(market, 0);
      nextStates.set(market, outcomeClose === null
        ? { lastClose: null, missingDays: 0, dropped: false }
        : { lastClose: outcomeClose, missingDays: 0, dropped: false });
      continue;
    }
    let opening = openingState;
    if (!previouslyHeldMarkets.has(market) || opening.lastClose === null || opening.dropped) {
      const signalClose = signalCloses.get(market);
      if (signalClose === null) fail("OBSERVATION_NEW_HOLDING_SIGNAL_CLOSE_MISSING:" + market);
      opening = { lastClose: signalClose, missingDays: 0, dropped: false };
    }
    if (opening.lastClose === null) {
      if (outcomeClose === null) {
        dailyReturns.set(market, 0);
        nextStates.set(market, opening);
      } else {
        dailyReturns.set(market, 0);
        nextStates.set(market, { lastClose: outcomeClose, missingDays: 0, dropped: false });
      }
      continue;
    }
    const valuation = valueMarketClose(opening.lastClose, outcomeClose, opening.missingDays);
    if (outcomeClose === null) gapMarketDays += 1;
    if (valuation.dropped) newlyDroppedMarkets += 1;
    dailyReturns.set(market, valuation.dailyReturn);
    nextStates.set(market, { lastClose: valuation.lastClose, missingDays: valuation.missingDays, dropped: valuation.dropped });
  }
  return { dailyReturns, marketState: nextStates, gapMarketDays, newlyDroppedMarkets };
}

function priorWeights(registration, previousObservation, field, code) {
  const universe = registration.spec.universe;
  if (!previousObservation || previousObservation.rowType === "NO_DATA") return new Map(universe.map((market) => [market, 0]));
  if (previousObservation.schemaVersion === 3) {
    const path = field === "closingWeights" ? previousObservation.payload.closingWeights :
      field === "randomControl.closingWeights" ? previousObservation.payload.randomControl.closingWeights : null;
    if (path) return mapFromWeightRows(universe, path, code);
  }
  const path = field.split(".").reduce((value, key) => value && value[key], previousObservation.payload);
  return mapFromWeightRows(universe, path, code);
}

function weightTotal(universe, weights) {
  return universe.reduce((sum, market) => sum + weights.get(market), 0);
}

function equalWeightsFor(universe, eligibleMarkets) {
  const weights = new Map(universe.map((market) => [market, 0]));
  for (const market of eligibleMarkets) weights.set(market, 1 / eligibleMarkets.length);
  return weights;
}

function makeObservationV4(registration, signalDate, recordedAtUtc, sequence, previousHash, candlesByMarket, previousObservation) {
  const { spec, firstEvaluableDate, hypothesisSha256 } = registration;
  requireDate(signalDate, "OBSERVATION_SIGNAL_DATE_INVALID");
  if (signalDate < firstRecordableSignalDate(registration)) fail("OBSERVATION_BEFORE_FIRST_EVALUABLE_DATE");
  const lookbackDate = addUtcDays(signalDate, -spec.signal.lookbackDays);
  const outcomeDate = addUtcDays(signalDate, 1);
  const lookbackCloses = closeMapForDate(candlesByMarket, spec.universe, lookbackDate);
  const signalCloses = closeMapForDate(candlesByMarket, spec.universe, signalDate);
  const outcomeCloses = closeMapForDate(candlesByMarket, spec.universe, outcomeDate);
  const openingStates = previousMarketStates(registration, previousObservation, signalCloses);
  const eligibleMarkets = spec.universe.filter((market) => lookbackCloses.get(market) !== null && signalCloses.get(market) !== null);
  const priorWeightsMap = priorWeights(registration, previousObservation, "closingWeights", "OBSERVATION_WEIGHTS_INVALID");
  const priorRandomWeights = priorWeights(registration, previousObservation, "randomControl.closingWeights", "OBSERVATION_RANDOM_CONTROL_WEIGHTS_INVALID");
  const previousBasketWeights = previousObservation?.schemaVersion === 4 && previousObservation.rowType === "OBSERVATION"
    ? mapFromWeightRows(spec.universe, previousObservation.payload.basketClosingWeights, "OBSERVATION_BASKET_WEIGHTS_INVALID")
    : previousObservation?.schemaVersion === 3 && previousObservation.rowType === "OBSERVATION"
      ? new Map(spec.universe.map((market) => [market, 1 / spec.universe.length]))
      : new Map(spec.universe.map((market) => [market, 0]));
  const hasPositions = weightTotal(spec.universe, priorWeightsMap) > 1e-12 || weightTotal(spec.universe, priorRandomWeights) > 1e-12 ||
    weightTotal(spec.universe, previousBasketWeights) > 1e-12;
  const v4PreviousDays = previousObservation?.schemaVersion === 4 && previousObservation.rowType === "OBSERVATION"
    ? previousObservation.payload.daysSinceRebalance
    : previousObservation?.schemaVersion === 3 && previousObservation.rowType === "OBSERVATION"
      ? ((previousObservation.sequence - 1) % spec.hold) + 1
      : 0;
  const scheduledRebalance = !hasPositions || v4PreviousDays >= spec.hold || previousObservation?.schemaVersion !== 4;
  const rebalance = scheduledRebalance && eligibleMarkets.length >= 20;
  const ranks = eligibleMarkets.length >= 20 ? rankMomentum(spec, lookbackCloses, signalCloses, eligibleMarkets) : [];
  const newWeights = rebalance ? topWeightsFromRanks(ranks, spec.universe) : priorWeightsMap;
  const randomControlRanks = rankRandomControl(spec, hypothesisSha256, signalDate, eligibleMarkets);
  const randomControlWeights = rebalance ? topWeightsFromRanks(randomControlRanks.ranks, spec.universe) : priorRandomWeights;
  const basketWeights = rebalance ? equalWeightsFor(spec.universe, eligibleMarkets) : previousBasketWeights;
  const currentHeldMarkets = positiveWeightMarkets(spec.universe, newWeights, randomControlWeights, basketWeights);
  const heldMarkets = !hasPositions && eligibleMarkets.length < 20 ? new Set() : currentHeldMarkets;
  const marketAdvance = advanceMarketStates(spec.universe, signalCloses, outcomeCloses, openingStates, heldMarkets,
    previousHeldMarkets(registration, previousObservation));
  const gapMarketDays = (previousObservation?.payload?.gapMarketDays || 0) + marketAdvance.gapMarketDays;
  const droppedMarkets = (previousObservation?.payload?.droppedMarkets || 0) + marketAdvance.newlyDroppedMarkets;

  const commonPayload = {
    lookbackCloseDate: lookbackDate,
    signalCloseDate: signalDate,
    outcomeCloseDate: outcomeDate,
    lookbackCloses: nullableClosesToRows(spec.universe, lookbackCloses),
    signalCloses: nullableClosesToRows(spec.universe, signalCloses),
    outcomeCloses: nullableClosesToRows(spec.universe, outcomeCloses),
    eligibleMarkets,
    marketState: marketStateRows(spec.universe, marketAdvance.marketState),
    gapMarketDays,
    droppedMarkets,
  };
  if (!hasPositions && eligibleMarkets.length < 20) {
    const payload = { ...commonPayload, reason: "FEWER_THAN_20_ELIGIBLE_MARKETS" };
    const body = {
      schemaVersion: 4, sequence, rowType: "NO_DATA", id: spec.id, signalDate, recordedAtUtc,
      hypothesisSha256, firstEvaluableDate, previousRowSha256: previousHash, payload,
    };
    return { ...body, rowSha256: sha256(Buffer.from(canonicalJson(body), "utf8")) };
  }
  if (!hasPositions && !rebalance) fail("OBSERVATION_INITIAL_REBALANCE_REQUIRED");

  const basketPortfolioReturn = spec.universe.reduce((sum, market) => sum + basketWeights.get(market) * marketAdvance.dailyReturns.get(market), 0);
  const basketClosingWeights = driftWeightsAfterReturns(spec.universe, basketWeights, marketAdvance.dailyReturns, basketPortfolioReturn,
    "OBSERVATION_BASKET_WEIGHTS_INVALID");
  const daysSinceRebalance = rebalance ? 1 : v4PreviousDays + 1;
  const metrics = calculatePortfolioMetrics(spec.universe, newWeights, priorWeightsMap, marketAdvance.dailyReturns, basketPortfolioReturn, rebalance, "OBSERVATION_WEIGHTS_INVALID");
  const randomMetrics = calculatePortfolioMetrics(spec.universe, randomControlWeights, priorRandomWeights, marketAdvance.dailyReturns, basketPortfolioReturn, rebalance,
    "OBSERVATION_RANDOM_CONTROL_WEIGHTS_INVALID");
  const payload = {
    ...commonPayload,
    rebalance,
    ranks,
    weights: mapToWeightRows(spec.universe, newWeights),
    closingWeights: mapToWeightRows(spec.universe, metrics.closingWeights),
    daysSinceRebalance,
    basketWeights: mapToWeightRows(spec.universe, basketWeights),
    basketClosingWeights: mapToWeightRows(spec.universe, basketClosingWeights),
    basketPortfolioReturn,
    dailyReturns: mapClosesToRows(spec.universe, marketAdvance.dailyReturns),
    portfolioReturn: metrics.portfolioReturn,
    equalWeightReturn: basketPortfolioReturn,
    turnover: metrics.turnover,
    transactionCost: metrics.transactionCost,
    grossExcess: metrics.grossExcess,
    netExcess: metrics.netExcess,
    randomControl: {
      ...randomControlRanks,
      weights: mapToWeightRows(spec.universe, randomControlWeights),
      closingWeights: mapToWeightRows(spec.universe, randomMetrics.closingWeights),
      portfolioReturn: randomMetrics.portfolioReturn,
      turnover: randomMetrics.turnover,
      transactionCost: randomMetrics.transactionCost,
      grossExcess: randomMetrics.grossExcess,
      netExcess: randomMetrics.netExcess,
    },
    pairedNetExcess: metrics.netExcess - randomMetrics.netExcess,
  };
  const body = {
    schemaVersion: 4, sequence, rowType: "OBSERVATION", id: spec.id, signalDate, recordedAtUtc,
    hypothesisSha256, firstEvaluableDate, previousRowSha256: previousHash, payload,
  };
  return { ...body, rowSha256: sha256(Buffer.from(canonicalJson(body), "utf8")) };
}

function validateObservationV4(row, registration, expectedSequence, expectedPreviousHash, previousObservation) {
  if (!sameKeys(row, OBSERVATION_KEYS) || row.schemaVersion !== 4 || row.sequence !== expectedSequence ||
      !["OBSERVATION", "NO_DATA"].includes(row.rowType)) fail("OBSERVATION_ROW_INVALID");
  if (row.id !== registration.spec.id || row.hypothesisSha256 !== registration.hypothesisSha256 ||
      row.firstEvaluableDate !== registration.firstEvaluableDate) fail("OBSERVATION_REGISTRATION_BINDING_INVALID");
  requireDate(row.signalDate, "OBSERVATION_SIGNAL_DATE_INVALID");
  requireUtcTimestamp(row.recordedAtUtc, "OBSERVATION_TIMESTAMP_INVALID");
  const earliestRecordedAt = addUtcDays(row.signalDate, 2) + "T00:15:00.000Z";
  if (row.recordedAtUtc < earliestRecordedAt) fail("OBSERVATION_RECORDED_BEFORE_SETTLEMENT");
  if (previousObservation && row.recordedAtUtc < previousObservation.recordedAtUtc) fail("OBSERVATION_TIMESTAMP_REGRESSED");
  const firstSignalDate = firstRecordableSignalDate(registration);
  if (row.signalDate < firstSignalDate) fail("OBSERVATION_BEFORE_FIRST_EVALUABLE_DATE");
  if (row.signalDate >= registration.spec.looks[registration.spec.looks.length - 1].date) fail("OBSERVATION_AFTER_DECLARED_LOOK_WINDOW");
  if (expectedSequence === 1 && row.signalDate !== firstSignalDate) fail("OBSERVATION_FIRST_DATE_MISMATCH");
  if (previousObservation && row.signalDate !== addUtcDays(previousObservation.signalDate, 1)) fail("OBSERVATION_DATE_GAP_OR_REORDER");
  if (row.previousRowSha256 !== expectedPreviousHash || typeof row.rowSha256 !== "string" || !HASH_RE.test(row.rowSha256)) fail("OBSERVATION_CHAIN_LINK_INVALID");
  const { rowSha256, ...body } = row;
  if (sha256(Buffer.from(canonicalJson(body), "utf8")) !== rowSha256) fail("OBSERVATION_ROW_HASH_MISMATCH");

  const spec = registration.spec;
  const payload = row.payload;
  const expectedKeys = row.rowType === "NO_DATA" ? NO_DATA_PAYLOAD_KEYS : OBSERVATION_V4_PAYLOAD_KEYS;
  if (!sameKeys(payload, expectedKeys)) fail("OBSERVATION_PAYLOAD_INVALID");
  const lookbackDate = addUtcDays(row.signalDate, -spec.signal.lookbackDays);
  const outcomeDate = addUtcDays(row.signalDate, 1);
  if (payload.lookbackCloseDate !== lookbackDate || payload.signalCloseDate !== row.signalDate || payload.outcomeCloseDate !== outcomeDate) {
    fail("OBSERVATION_CLOSE_DATE_INVALID");
  }
  const lookbackCloses = exactNullableNumericRows(spec.universe, payload.lookbackCloses, "OBSERVATION_CLOSES_INVALID");
  const signalCloses = exactNullableNumericRows(spec.universe, payload.signalCloses, "OBSERVATION_CLOSES_INVALID");
  const outcomeCloses = exactNullableNumericRows(spec.universe, payload.outcomeCloses, "OBSERVATION_CLOSES_INVALID");
  const openingStates = previousMarketStates(registration, previousObservation, signalCloses);
  const expectedEligible = spec.universe.filter((market) => lookbackCloses.get(market) !== null && signalCloses.get(market) !== null);
  if (!Array.isArray(payload.eligibleMarkets) || canonicalJson(payload.eligibleMarkets) !== canonicalJson(expectedEligible)) {
    fail("OBSERVATION_ELIGIBLE_MARKETS_INVALID");
  }
  const previousWeightsMap = priorWeights(registration, previousObservation, "closingWeights", "OBSERVATION_WEIGHTS_INVALID");
  const previousRandomWeights = priorWeights(registration, previousObservation, "randomControl.closingWeights", "OBSERVATION_RANDOM_CONTROL_WEIGHTS_INVALID");
  const previousBasketWeights = previousObservation?.schemaVersion === 4 && previousObservation.rowType === "OBSERVATION"
    ? mapFromWeightRows(spec.universe, previousObservation.payload.basketClosingWeights, "OBSERVATION_BASKET_WEIGHTS_INVALID")
    : previousObservation?.schemaVersion === 3 && previousObservation.rowType === "OBSERVATION"
      ? new Map(spec.universe.map((market) => [market, 1 / spec.universe.length]))
      : new Map(spec.universe.map((market) => [market, 0]));
  const hasPositions = weightTotal(spec.universe, previousWeightsMap) > 1e-12 ||
    weightTotal(spec.universe, previousRandomWeights) > 1e-12 || weightTotal(spec.universe, previousBasketWeights) > 1e-12;
  const previousDays = previousObservation?.schemaVersion === 4 && previousObservation.rowType === "OBSERVATION"
    ? previousObservation.payload.daysSinceRebalance
    : previousObservation?.schemaVersion === 3 && previousObservation.rowType === "OBSERVATION"
      ? ((previousObservation.sequence - 1) % spec.hold) + 1
      : 0;
  const scheduledRebalance = !hasPositions || previousDays >= spec.hold || previousObservation?.schemaVersion !== 4;
  if (row.rowType === "NO_DATA") {
    if (hasPositions || expectedEligible.length >= 20 || payload.reason !== "FEWER_THAN_20_ELIGIBLE_MARKETS") fail("OBSERVATION_NO_DATA_INVALID");
    const marketAdvance = advanceMarketStates(spec.universe, signalCloses, outcomeCloses, openingStates, new Set(),
      previousHeldMarkets(registration, previousObservation));
    const expectedGapMarketDays = (previousObservation?.payload?.gapMarketDays || 0) + marketAdvance.gapMarketDays;
    const expectedDroppedMarkets = (previousObservation?.payload?.droppedMarkets || 0) + marketAdvance.newlyDroppedMarkets;
    if (canonicalJson(payload.marketState) !== canonicalJson(marketStateRows(spec.universe, marketAdvance.marketState)) ||
        payload.gapMarketDays !== expectedGapMarketDays || payload.droppedMarkets !== expectedDroppedMarkets) fail("OBSERVATION_MARKET_STATE_INVALID");
    return;
  }
  if (expectedEligible.length < 20 && !hasPositions) fail("OBSERVATION_REQUIRES_NO_DATA_ROW");
  const expectedRebalance = scheduledRebalance && expectedEligible.length >= 20;
  if (payload.rebalance !== expectedRebalance || !Number.isSafeInteger(payload.daysSinceRebalance) ||
      payload.daysSinceRebalance !== (expectedRebalance ? 1 : previousDays + 1)) fail("OBSERVATION_REBALANCE_INVALID");
  const expectedRanks = rankMomentum(spec, lookbackCloses, signalCloses, expectedEligible);
  if (!rankRowsEqual(payload.ranks, expectedRanks)) fail("OBSERVATION_RANKS_INVALID");
  const expectedWeights = expectedRebalance ? topWeightsFromRanks(expectedRanks, spec.universe) : previousWeightsMap;
  const actualWeights = mapFromWeightRows(spec.universe, payload.weights, "OBSERVATION_WEIGHTS_INVALID");
  for (const market of spec.universe) if (!nearlyEqual(actualWeights.get(market), expectedWeights.get(market))) fail("OBSERVATION_WEIGHTS_INVALID");
  const expectedBasketWeights = expectedRebalance ? equalWeightsFor(spec.universe, expectedEligible) : previousBasketWeights;
  const actualBasketWeights = mapFromWeightRows(spec.universe, payload.basketWeights, "OBSERVATION_BASKET_WEIGHTS_INVALID");
  for (const market of spec.universe) if (!nearlyEqual(actualBasketWeights.get(market), expectedBasketWeights.get(market))) fail("OBSERVATION_BASKET_WEIGHTS_INVALID");
  const randomControl = payload.randomControl;
  if (!sameKeys(randomControl, RANDOM_CONTROL_KEYS)) fail("OBSERVATION_RANDOM_CONTROL_INVALID");
  const expectedRandomControl = rankRandomControl(spec, registration.hypothesisSha256, row.signalDate, expectedEligible);
  if (randomControl.version !== expectedRandomControl.version || randomControl.seed !== expectedRandomControl.seed ||
      !randomRankRowsEqual(randomControl.ranks, expectedRandomControl.ranks)) fail("OBSERVATION_RANDOM_CONTROL_RANKS_INVALID");
  const expectedRandomWeights = expectedRebalance ? topWeightsFromRanks(expectedRandomControl.ranks, spec.universe) : previousRandomWeights;
  const actualRandomWeights = mapFromWeightRows(spec.universe, randomControl.weights, "OBSERVATION_RANDOM_CONTROL_WEIGHTS_INVALID");
  for (const market of spec.universe) if (!nearlyEqual(actualRandomWeights.get(market), expectedRandomWeights.get(market))) fail("OBSERVATION_RANDOM_CONTROL_WEIGHTS_INVALID");
  const currentHeldMarkets = positiveWeightMarkets(spec.universe, expectedWeights, expectedRandomWeights, expectedBasketWeights);
  const marketAdvance = advanceMarketStates(spec.universe, signalCloses, outcomeCloses, openingStates, currentHeldMarkets,
    previousHeldMarkets(registration, previousObservation));
  const expectedGapMarketDays = (previousObservation?.payload?.gapMarketDays || 0) + marketAdvance.gapMarketDays;
  const expectedDroppedMarkets = (previousObservation?.payload?.droppedMarkets || 0) + marketAdvance.newlyDroppedMarkets;
  if (canonicalJson(payload.marketState) !== canonicalJson(marketStateRows(spec.universe, marketAdvance.marketState)) ||
      payload.gapMarketDays !== expectedGapMarketDays || payload.droppedMarkets !== expectedDroppedMarkets) fail("OBSERVATION_MARKET_STATE_INVALID");
  const actualDailyReturns = exactNumericRows(spec.universe, payload.dailyReturns, "OBSERVATION_RETURNS_INVALID");
  for (const market of spec.universe) if (!nearlyEqual(actualDailyReturns.get(market), marketAdvance.dailyReturns.get(market))) fail("OBSERVATION_RETURNS_INVALID");
  const expectedBasketReturn = spec.universe.reduce((sum, market) => sum + expectedBasketWeights.get(market) * marketAdvance.dailyReturns.get(market), 0);
  if (!nearlyEqual(requireFinite(payload.basketPortfolioReturn, "OBSERVATION_BASKET_RETURN_INVALID"), expectedBasketReturn) ||
      !nearlyEqual(requireFinite(payload.equalWeightReturn, "OBSERVATION_BASKET_RETURN_INVALID"), expectedBasketReturn)) fail("OBSERVATION_BASKET_RETURN_INVALID");
  const expectedBasketClosingWeights = driftWeightsAfterReturns(spec.universe, expectedBasketWeights, marketAdvance.dailyReturns,
    expectedBasketReturn, "OBSERVATION_BASKET_WEIGHTS_INVALID");
  const actualBasketClosingWeights = mapFromWeightRows(spec.universe, payload.basketClosingWeights, "OBSERVATION_BASKET_WEIGHTS_INVALID");
  for (const market of spec.universe) if (!nearlyEqual(actualBasketClosingWeights.get(market), expectedBasketClosingWeights.get(market))) fail("OBSERVATION_BASKET_CLOSING_WEIGHTS_INVALID");
  const expectedMetrics = calculatePortfolioMetrics(spec.universe, actualWeights, previousWeightsMap, actualDailyReturns,
    expectedBasketReturn, expectedRebalance, "OBSERVATION_WEIGHTS_INVALID");
  for (const [key, expected] of Object.entries(expectedMetrics)) {
    if (key === "closingWeights") continue;
    if (!nearlyEqual(requireFinite(payload[key], "OBSERVATION_METRIC_INVALID"), expected)) fail("OBSERVATION_METRIC_MISMATCH:" + key);
  }
  const actualClosingWeights = mapFromWeightRows(spec.universe, payload.closingWeights, "OBSERVATION_WEIGHTS_INVALID");
  for (const market of spec.universe) if (!nearlyEqual(actualClosingWeights.get(market), expectedMetrics.closingWeights.get(market))) fail("OBSERVATION_CLOSING_WEIGHTS_INVALID");
  const expectedRandomMetrics = calculatePortfolioMetrics(spec.universe, actualRandomWeights, previousRandomWeights, actualDailyReturns,
    expectedBasketReturn, expectedRebalance, "OBSERVATION_RANDOM_CONTROL_WEIGHTS_INVALID");
  for (const [key, expected] of Object.entries(expectedRandomMetrics)) {
    if (key === "closingWeights" || key === "equalWeightReturn") continue;
    if (!nearlyEqual(requireFinite(randomControl[key], "OBSERVATION_RANDOM_CONTROL_METRIC_INVALID"), expected)) {
      fail("OBSERVATION_RANDOM_CONTROL_METRIC_MISMATCH:" + key);
    }
  }
  const actualRandomClosingWeights = mapFromWeightRows(spec.universe, randomControl.closingWeights, "OBSERVATION_RANDOM_CONTROL_WEIGHTS_INVALID");
  for (const market of spec.universe) if (!nearlyEqual(actualRandomClosingWeights.get(market), expectedRandomMetrics.closingWeights.get(market))) {
    fail("OBSERVATION_RANDOM_CONTROL_CLOSING_WEIGHTS_INVALID");
  }
  const expectedPairedExcess = expectedMetrics.netExcess - expectedRandomMetrics.netExcess;
  if (!nearlyEqual(requireFinite(payload.pairedNetExcess, "OBSERVATION_PAIRED_EXCESS_INVALID"), expectedPairedExcess)) fail("OBSERVATION_PAIRED_EXCESS_MISMATCH");
}

function validateObservation(row, registration, expectedSequence, expectedPreviousHash, previousObservation) {
  if (row?.schemaVersion === 4) return validateObservationV4(row, registration, expectedSequence, expectedPreviousHash, previousObservation);
  if (!sameKeys(row, OBSERVATION_KEYS) || row.schemaVersion !== 3 || row.sequence !== expectedSequence || row.rowType !== "OBSERVATION") fail("OBSERVATION_ROW_INVALID");
  if (row.id !== registration.spec.id || row.hypothesisSha256 !== registration.hypothesisSha256 || row.firstEvaluableDate !== registration.firstEvaluableDate) fail("OBSERVATION_REGISTRATION_BINDING_INVALID");
  requireDate(row.signalDate, "OBSERVATION_SIGNAL_DATE_INVALID");
  requireUtcTimestamp(row.recordedAtUtc, "OBSERVATION_TIMESTAMP_INVALID");
  const earliestRecordedAt = addUtcDays(row.signalDate, 2) + "T00:15:00.000Z";
  if (row.recordedAtUtc < earliestRecordedAt) fail("OBSERVATION_RECORDED_BEFORE_SETTLEMENT");
  if (previousObservation && row.recordedAtUtc < previousObservation.recordedAtUtc) fail("OBSERVATION_TIMESTAMP_REGRESSED");
  const firstSignalDate = firstRecordableSignalDate(registration);
  if (row.signalDate < firstSignalDate) fail("OBSERVATION_BEFORE_FIRST_EVALUABLE_DATE");
  if (row.signalDate >= registration.spec.looks[registration.spec.looks.length - 1].date) fail("OBSERVATION_AFTER_DECLARED_LOOK_WINDOW");
  if (expectedSequence === 1 && row.signalDate !== firstSignalDate) fail("OBSERVATION_FIRST_DATE_MISMATCH");
  if (previousObservation && row.signalDate !== addUtcDays(previousObservation.signalDate, 1)) fail("OBSERVATION_DATE_GAP_OR_REORDER");
  if (row.previousRowSha256 !== expectedPreviousHash || typeof row.rowSha256 !== "string" || !HASH_RE.test(row.rowSha256)) fail("OBSERVATION_CHAIN_LINK_INVALID");
  const { rowSha256, ...body } = row;
  if (sha256(Buffer.from(canonicalJson(body), "utf8")) !== rowSha256) fail("OBSERVATION_ROW_HASH_MISMATCH");
  const payload = row.payload;
  if (!sameKeys(payload, OBSERVATION_PAYLOAD_KEYS)) fail("OBSERVATION_PAYLOAD_INVALID");
  const spec = registration.spec;
  const expectedLookbackDate = addUtcDays(row.signalDate, -spec.signal.lookbackDays);
  const expectedOutcomeDate = addUtcDays(row.signalDate, 1);
  if (payload.lookbackCloseDate !== expectedLookbackDate || payload.signalCloseDate !== row.signalDate || payload.outcomeCloseDate !== expectedOutcomeDate) fail("OBSERVATION_CLOSE_DATE_INVALID");
  const lookbackCloses = exactNumericRows(spec.universe, payload.lookbackCloses, "OBSERVATION_CLOSES_INVALID");
  const signalCloses = exactNumericRows(spec.universe, payload.signalCloses, "OBSERVATION_CLOSES_INVALID");
  const outcomeCloses = exactNumericRows(spec.universe, payload.outcomeCloses, "OBSERVATION_CLOSES_INVALID");
  if ([...lookbackCloses.values(), ...signalCloses.values(), ...outcomeCloses.values()].some((value) => value <= 0)) fail("OBSERVATION_CLOSES_INVALID");
  const expectedRanks = rankMomentum(spec, lookbackCloses, signalCloses);
  if (!rankRowsEqual(payload.ranks, expectedRanks)) fail("OBSERVATION_RANKS_INVALID");
  const expectedRebalance = (expectedSequence - 1) % spec.hold === 0;
  if (payload.rebalance !== expectedRebalance) fail("OBSERVATION_REBALANCE_INVALID");
  const previousWeights = previousObservation
    ? mapFromWeightRows(spec.universe, previousObservation.payload.closingWeights, "weight")
    : new Map(spec.universe.map((market) => [market, 0]));
  const expectedWeights = expectedRebalance ? topWeightsFromRanks(expectedRanks, spec.universe) : previousWeights;
  const actualWeights = mapFromWeightRows(spec.universe, payload.weights, "OBSERVATION_WEIGHTS_INVALID");
  for (const market of spec.universe) if (!nearlyEqual(actualWeights.get(market), expectedWeights.get(market))) fail("OBSERVATION_WEIGHTS_INVALID");
  const dailyReturns = exactNumericRows(spec.universe, payload.dailyReturns, "OBSERVATION_RETURNS_INVALID");
  for (const market of spec.universe) {
    if (!nearlyEqual(dailyReturns.get(market), valueMarketClose(signalCloses.get(market), outcomeCloses.get(market), 0).dailyReturn)) fail("OBSERVATION_RETURNS_INVALID");
  }
  const signalMetrics = calculatePortfolioMetrics(spec.universe, actualWeights, previousWeights, dailyReturns,
    spec.universe.reduce((sum, market) => sum + dailyReturns.get(market), 0) / spec.universe.length,
    expectedRebalance, "OBSERVATION_WEIGHTS_INVALID");
  const actualClosingWeights = mapFromWeightRows(spec.universe, payload.closingWeights, "OBSERVATION_WEIGHTS_INVALID");
  for (const market of spec.universe) if (!nearlyEqual(actualClosingWeights.get(market), signalMetrics.closingWeights.get(market))) fail("OBSERVATION_CLOSING_WEIGHTS_INVALID");
  for (const [key, expected] of Object.entries(signalMetrics)) {
    if (key === "closingWeights") continue;
    const actual = requireFinite(payload[key], "OBSERVATION_METRIC_INVALID");
    if (!nearlyEqual(actual, expected)) fail("OBSERVATION_METRIC_MISMATCH:" + key);
  }

  const randomControl = payload.randomControl;
  if (!sameKeys(randomControl, RANDOM_CONTROL_KEYS)) fail("OBSERVATION_RANDOM_CONTROL_INVALID");
  const expectedRandomControl = rankRandomControl(spec, registration.hypothesisSha256, row.signalDate);
  if (randomControl.version !== expectedRandomControl.version || randomControl.seed !== expectedRandomControl.seed ||
      !randomRankRowsEqual(randomControl.ranks, expectedRandomControl.ranks)) fail("OBSERVATION_RANDOM_CONTROL_RANKS_INVALID");
  const previousRandomWeights = previousObservation
    ? mapFromWeightRows(spec.universe, previousObservation.payload.randomControl.closingWeights, "OBSERVATION_RANDOM_CONTROL_WEIGHTS_INVALID")
    : new Map(spec.universe.map((market) => [market, 0]));
  const expectedRandomWeights = expectedRebalance
    ? topWeightsFromRanks(expectedRandomControl.ranks, spec.universe)
    : previousRandomWeights;
  const actualRandomWeights = mapFromWeightRows(spec.universe, randomControl.weights, "OBSERVATION_RANDOM_CONTROL_WEIGHTS_INVALID");
  for (const market of spec.universe) if (!nearlyEqual(actualRandomWeights.get(market), expectedRandomWeights.get(market))) fail("OBSERVATION_RANDOM_CONTROL_WEIGHTS_INVALID");
  const equalWeightReturn = spec.universe.reduce((sum, market) => sum + dailyReturns.get(market), 0) / spec.universe.length;
  const randomMetrics = calculatePortfolioMetrics(spec.universe, actualRandomWeights, previousRandomWeights, dailyReturns,
    equalWeightReturn, expectedRebalance, "OBSERVATION_RANDOM_CONTROL_WEIGHTS_INVALID");
  const actualRandomClosingWeights = mapFromWeightRows(spec.universe, randomControl.closingWeights, "OBSERVATION_RANDOM_CONTROL_WEIGHTS_INVALID");
  for (const market of spec.universe) if (!nearlyEqual(actualRandomClosingWeights.get(market), randomMetrics.closingWeights.get(market))) fail("OBSERVATION_RANDOM_CONTROL_CLOSING_WEIGHTS_INVALID");
  for (const [key, expected] of Object.entries(randomMetrics)) {
    if (key === "closingWeights" || key === "equalWeightReturn") continue;
    const actual = requireFinite(randomControl[key], "OBSERVATION_RANDOM_CONTROL_METRIC_INVALID");
    if (!nearlyEqual(actual, expected)) fail("OBSERVATION_RANDOM_CONTROL_METRIC_MISMATCH:" + key);
  }
  const pairedNetExcess = signalMetrics.netExcess - randomMetrics.netExcess;
  if (!nearlyEqual(requireFinite(payload.pairedNetExcess, "OBSERVATION_PAIRED_EXCESS_INVALID"), pairedNetExcess)) {
    fail("OBSERVATION_PAIRED_EXCESS_MISMATCH");
  }
}

function readObservationChain(directory, registration) {
  const filePath = path.join(path.resolve(directory), RECORD_FILE);
  if (!assertRegularFileOrMissing(filePath, "OBSERVATION")) return [];
  const contents = fs.readFileSync(filePath, "utf8");
  if (contents.length === 0 || contents.includes("\r") || !contents.endsWith("\n")) fail("OBSERVATION_JSONL_INVALID");
  const lines = contents.slice(0, -1).split("\n");
  if (lines.some((line) => line.length === 0)) fail("OBSERVATION_BLANK_ROW_INVALID");
  let previousHash = ZERO_SHA256;
  let previousObservation = null;
  const observations = [];
  for (let index = 0; index < lines.length; index += 1) {
    let row;
    try {
      row = JSON.parse(lines[index]);
    } catch {
      fail("OBSERVATION_JSON_INVALID_AT_LINE:" + (index + 1));
    }
    if (canonicalJson(row) !== lines[index]) fail("OBSERVATION_ROW_NOT_CANONICAL_AT_LINE:" + (index + 1));
    validateObservation(row, registration, index + 1, previousHash, previousObservation);
    observations.push(row);
    previousHash = row.rowSha256;
    previousObservation = row;
  }
  return observations;
}

function appendObservation(directory, row, registration) {
  const targetDir = path.resolve(directory);
  fs.mkdirSync(targetDir, { recursive: true });
  const filePath = path.join(targetDir, RECORD_FILE);
  const lockPath = filePath + ".lock";
  assertRegularFileOrMissing(filePath, "OBSERVATION");
  let lockFd;
  let locked = false;
  try {
    try {
      lockFd = fs.openSync(lockPath, "wx", 0o600);
      locked = true;
    } catch (error) {
      if (error && error.code === "EEXIST") fail("OBSERVATION_WRITER_LOCKED");
      throw error;
    }
    fs.writeSync(lockFd, row.recordedAtUtc + " pid=" + process.pid + "\n");
    fs.fsyncSync(lockFd);
    fs.closeSync(lockFd);
    lockFd = undefined;
    const currentRows = readObservationChain(targetDir, registration);
    const expectedSequence = currentRows.length + 1;
    const expectedPreviousHash = currentRows.length ? currentRows[currentRows.length - 1].rowSha256 : ZERO_SHA256;
    if (row.sequence !== expectedSequence || row.previousRowSha256 !== expectedPreviousHash) fail("OBSERVATION_CHAIN_CHANGED_DURING_FETCH");
    const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW || 0);
    const fd = fs.openSync(filePath, flags, 0o600);
    try {
      fs.writeSync(fd, canonicalJson(row) + "\n", null, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } finally {
    if (lockFd !== undefined) fs.closeSync(lockFd);
    if (locked) fs.unlinkSync(lockPath);
  }
}

function resolveSignalAndOutcomeDates(registration, previousRows, now) {
  const signalDate = candidateSignalDate(now);
  const firstSignalDate = firstRecordableSignalDate(registration);
  if (signalDate < registration.firstEvaluableDate) return { noop: true, reason: "FIRST_EVALUABLE_DATE_NOT_REACHED" };
  if (signalDate < firstSignalDate) return { noop: true, reason: "BLIND_LOOKBACK_WINDOW_NOT_CLEARED" };
  if (signalDate >= registration.spec.looks[registration.spec.looks.length - 1].date) return { noop: true, reason: "DECLARED_LOOK_WINDOW_CLOSED" };
  if (previousRows.length === 0 && signalDate !== firstSignalDate) fail("OBSERVATION_GAP_BEFORE_FIRST_RECORD");
  if (previousRows.length > 0) {
    const lastDate = previousRows[previousRows.length - 1].signalDate;
    if (signalDate < lastDate) fail("OBSERVATION_CLOCK_REGRESSION");
    if (signalDate === lastDate) return { noop: true, reason: "OBSERVATION_ALREADY_CURRENT" };
    if (signalDate !== addUtcDays(lastDate, 1)) fail("OBSERVATION_GAP_NO_BACKFILL");
  }
  return { noop: false, signalDate, recordedAtUtc: (now instanceof Date ? now : new Date(now)).toISOString() };
}

async function recordRegistered(registration, directory, options = {}) {
  const now = options.now || (() => new Date())();
  const fetchWindow = assertFetchWindow(now);
  if (!fetchWindow.allowed) return { recorded: false, reason: fetchWindow.reason };
  const registryPath = options.registryPath || DEFAULT_REGISTRY;
  const registrations = readRegistry(registryPath);
  assertAnnualAlphaBudget(registrations, registryPath, options.programmePath);
  const currentRegistration = registrations.find((item) => item.spec.id === registration.spec.id);
  if (!currentRegistration) fail("HYPOTHESIS_NOT_REGISTERED:" + registration.spec.id);
  if (currentRegistration.hypothesisSha256 !== registration.hypothesisSha256 || canonicalJson(currentRegistration.spec) !== canonicalJson(registration.spec)) {
    fail("HYPOTHESIS_REGISTRATION_HASH_OR_CONTENT_MISMATCH");
  }
  registration = currentRegistration;
  if (!registration.active) return { recorded: false, reason: "HYPOTHESIS_NOT_ACTIVE" };
  if (!registration.supported) return { recorded: false, reason: "HYPOTHESIS_SIGNAL_OR_UNIVERSE_UNSUPPORTED" };
  const possibleSignalDate = candidateSignalDate(now);
  if (possibleSignalDate < registration.firstEvaluableDate) return { recorded: false, reason: "FIRST_EVALUABLE_DATE_NOT_REACHED" };
  const firstSignalDate = firstRecordableSignalDate(registration);
  if (possibleSignalDate < firstSignalDate) {
    return { recorded: false, reason: "BLIND_LOOKBACK_WINDOW_NOT_CLEARED" };
  }
  if (possibleSignalDate >= registration.spec.looks[registration.spec.looks.length - 1].date) return { recorded: false, reason: "DECLARED_LOOK_WINDOW_CLOSED" };
  const previousRows = readObservationChain(directory, registration);
  if (previousRows.length > 0) {
    const lastDate = previousRows[previousRows.length - 1].signalDate;
    if (possibleSignalDate < lastDate) fail("OBSERVATION_CLOCK_REGRESSION");
    if (possibleSignalDate === lastDate) return { recorded: false, reason: "OBSERVATION_ALREADY_CURRENT" };
  }
  const nextSignalDate = previousRows.length ? addUtcDays(previousRows[previousRows.length - 1].signalDate, 1) : firstSignalDate;
  const fetcher = options.fetcher || createRateLimitedFetcher(options.fetchImpl || globalThis.fetch, options.clock);
  const candles = await fetchUniverseCandles(registration.spec, now, fetcher, nextSignalDate);
  const savedCloses = persistCloses(directory, candles.candlesByMarket, new Date(now).toISOString());
  candles.candlesByMarket = savedCloses;
  if (nextSignalDate < possibleSignalDate) {
    const recovered = [];
    let prior = previousRows.at(-1) || null;
    for (let signalDate = nextSignalDate; signalDate < possibleSignalDate; signalDate = addUtcDays(signalDate, 1)) {
      let observation;
      try {
        observation = makeObservationV4(registration, signalDate, new Date(now).toISOString(),
          previousRows.length + recovered.length + 1, prior ? prior.rowSha256 : ZERO_SHA256, savedCloses, prior);
      } catch (error) {
        throw error;
      }
      validateObservation(observation, registration, observation.sequence, prior ? prior.rowSha256 : ZERO_SHA256, prior);
      recovered.push(observation);
      prior = observation;
    }
    for (const observation of recovered) {
      appendObservation(directory, observation, registration);
      previousRows.push(observation);
    }
  }
  const dates = resolveSignalAndOutcomeDates(registration, previousRows, now);
  if (dates.noop) return { recorded: false, reason: dates.reason };
  const observation = makeObservationV4(
    registration,
    dates.signalDate,
    dates.recordedAtUtc,
    previousRows.length + 1,
    previousRows.length ? previousRows[previousRows.length - 1].rowSha256 : ZERO_SHA256,
    candles.candlesByMarket,
    previousRows.length ? previousRows[previousRows.length - 1] : null,
  );
  validateObservation(observation, registration, previousRows.length + 1, previousRows.length ? previousRows[previousRows.length - 1].rowSha256 : ZERO_SHA256, previousRows.length ? previousRows[previousRows.length - 1] : null);
  appendObservation(directory, observation, registration);
  return { recorded: true, id: registration.spec.id, signalDate: dates.signalDate, rowSha256: observation.rowSha256 };
}

async function recordFromFile(hypothesisFile, directory, options = {}) {
  const { spec, hypothesisSha256 } = readHypothesisFile(hypothesisFile);
  const registration = findRegistration(spec, hypothesisSha256, options.registryPath || DEFAULT_REGISTRY);
  return recordRegistered(registration, directory, options);
}

function evaluateEProcess(excessValues, alphaSpent) {
  if (!Array.isArray(excessValues) || excessValues.some((value) => typeof value !== "number" || !Number.isFinite(value))) fail("EPROCESS_INPUT_INVALID");
  if (typeof alphaSpent !== "number" || !Number.isFinite(alphaSpent) || alphaSpent <= 0 || alphaSpent >= 1) fail("EPROCESS_ALPHA_INVALID");
  const baselineWealth = BASE_LAMBDAS.map(() => 1);
  let adaptiveWealth = 1;
  let flooredDays = 0;
  let pastSum = 0;
  let pastSquares = 0;
  const threshold = 1 / alphaSpent;
  let currentEValue = 1;
  let peakEValue = 1;
  let firstPassDay = null;
  let firstPassEValue = null;
  for (let index = 0; index < excessValues.length; index += 1) {
    const raw = excessValues[index] / LOSS_BOUND;
    if (raw < -1) flooredDays += 1;
    const y = Math.max(-1, raw);
    if (index >= BET_BURN_IN_DAYS) {
      for (let lambdaIndex = 0; lambdaIndex < BASE_LAMBDAS.length; lambdaIndex += 1) {
        const factor = 1 + BASE_LAMBDAS[lambdaIndex] * y;
        if (!Number.isFinite(factor) || factor < 0) fail("EPROCESS_BASELINE_FACTOR_INVALID");
        baselineWealth[lambdaIndex] *= factor;
      }
      const adaptiveLambda = index < 5 ? 0 : Math.max(0, Math.min(1, (pastSum / index) / Math.max(1e-9, pastSquares / index)));
      const adaptiveFactor = 1 + adaptiveLambda * y;
      if (!Number.isFinite(adaptiveFactor) || adaptiveFactor < 0) fail("EPROCESS_ADAPTIVE_FACTOR_INVALID");
      adaptiveWealth *= adaptiveFactor;
      const baselineEValue = baselineWealth.reduce((sum, value) => sum + value, 0) / baselineWealth.length;
      currentEValue = 0.5 * baselineEValue + 0.5 * adaptiveWealth;
      if (!Number.isFinite(currentEValue)) fail("EPROCESS_VALUE_INVALID");
      peakEValue = Math.max(peakEValue, currentEValue);
      if (firstPassDay === null && currentEValue >= threshold) {
        firstPassDay = index + 1;
        firstPassEValue = currentEValue;
      }
    }
    pastSum += y;
    pastSquares += y * y;
  }
  return {
    eValue: currentEValue,
    peakEValue,
    threshold,
    days: excessValues.length,
    burnInDays: BET_BURN_IN_DAYS,
    bettingDays: Math.max(0, excessValues.length - BET_BURN_IN_DAYS),
    firstPassDay,
    firstPassEValue,
    flooredDays,
    status: firstPassDay === null ? "NOT_PASSED" : flooredDays ? "PASS_PENDING_REVIEW" : "PASS",
  };
}

function combinePassStatus(equalWeightResult, matchedRandomResult) {
  const passed = new Set(["PASS", "PASS_PENDING_REVIEW"]);
  if (!passed.has(equalWeightResult.status) || !passed.has(matchedRandomResult.status)) return "NOT_PASSED";
  return equalWeightResult.status === "PASS" && matchedRandomResult.status === "PASS" ? "PASS" : "PASS_PENDING_REVIEW";
}

function withMissingDataReview(status, noDataDays) {
  return status === "PASS" && noDataDays > 0 ? "PASS_PENDING_REVIEW" : status;
}

function compositeFirstPassDay(equalWeightResult, matchedRandomResult) {
  return combinePassStatus(equalWeightResult, matchedRandomResult) !== "NOT_PASSED"
    ? Math.max(equalWeightResult.firstPassDay, matchedRandomResult.firstPassDay)
    : null;
}

function readBoundDirectory(directory, registryPath = DEFAULT_REGISTRY, programmePath) {
  const recordPath = path.join(path.resolve(directory), RECORD_FILE);
  const contents = fs.readFileSync(recordPath, "utf8");
  const firstLine = contents.split("\n", 1)[0];
  let firstRow;
  try {
    firstRow = JSON.parse(firstLine);
  } catch {
    fail("OBSERVATION_JSON_INVALID_AT_LINE:1");
  }
  const registrations = readRegistry(registryPath);
  assertAnnualAlphaBudget(registrations, registryPath, programmePath);
  const registration = registrations.find((item) => item.spec.id === firstRow.id);
  if (!registration) fail("HYPOTHESIS_NOT_REGISTERED:" + firstRow.id);
  const observations = readObservationChain(directory, registration);
  if (observations.length === 0) fail("NO_OBSERVATIONS");
  return { registration, observations };
}

function writeStatus(directory, status) {
  const targetDir = path.resolve(directory);
  fs.mkdirSync(targetDir, { recursive: true });
  const filePath = path.join(targetDir, STATUS_FILE);
  assertRegularFileOrMissing(filePath, "STATUS");
  const { statusSha256: ignored, ...body } = status;
  const document = { ...body, statusSha256: sha256(Buffer.from(canonicalJson(body), "utf8")) };
  const temporary = filePath + ".tmp-" + process.pid + "-" + crypto.randomBytes(6).toString("hex");
  const fd = fs.openSync(temporary, "wx", 0o600);
  try {
    fs.writeSync(fd, canonicalJson(document) + "\n", null, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temporary, filePath);
  return document;
}

function evaluateDirectory(directory, options = {}) {
  const registryPath = options.registryPath || DEFAULT_REGISTRY;
  const { registration, observations } = readBoundDirectory(directory, registryPath, options.programmePath);
  const evidenceRows = observations.filter((row) => row.rowType === "OBSERVATION");
  const noDataDays = observations.filter((row) => row.rowType === "NO_DATA").length;
  const equalWeightResult = evaluateEProcess(evidenceRows.map((row) => row.payload.netExcess), registration.spec.alphaSpent);
  const matchedRandomResult = evaluateEProcess(evidenceRows.map((row) => row.payload.pairedNetExcess), registration.spec.alphaSpent);
  const combinedStatus = combinePassStatus(equalWeightResult, matchedRandomResult);
  const compositeStatus = evidenceRows.length === 0 ? "NO_DATA" : withMissingDataReview(combinedStatus, noDataDays);
  const compositePassDay = compositeFirstPassDay(equalWeightResult, matchedRandomResult);
  const lastPayload = observations.at(-1).payload;
  const holdPendingReview = (result) => withMissingDataReview(result.status, noDataDays);
  const status = {
    schemaVersion: 2,
    id: registration.spec.id,
    shortNameKo: registration.spec.shortNameKo,
    hypothesisSha256: registration.hypothesisSha256,
    registrationRowSha256: registration.registrationRowSha256,
    firstEvaluableDate: registration.firstEvaluableDate,
    firstRecordableSignalDate: firstRecordableSignalDate(registration),
    alphaSpent: registration.spec.alphaSpent,
    hold: registration.spec.hold,
    observationCount: evidenceRows.length,
    rowCount: observations.length,
    noDataDays,
    firstSignalDate: observations[0].signalDate,
    lastSignalDate: observations[observations.length - 1].signalDate,
    recordTipSha256: observations[observations.length - 1].rowSha256,
    eValue: equalWeightResult.eValue,
    peakEValue: equalWeightResult.peakEValue,
    threshold: equalWeightResult.threshold,
    days: equalWeightResult.days,
    burnInDays: equalWeightResult.burnInDays,
    bettingDays: equalWeightResult.bettingDays,
    firstPassDay: equalWeightResult.firstPassDay,
    firstPassEValue: equalWeightResult.firstPassEValue,
    equalWeightFirstPassDay: equalWeightResult.firstPassDay,
    equalWeightFirstPassEValue: equalWeightResult.firstPassEValue,
    compositeFirstPassDay: compositePassDay,
    equalWeightStatus: holdPendingReview(equalWeightResult),
    matchedRandomRankingEProcess: {
      ...matchedRandomResult,
      status: holdPendingReview(matchedRandomResult),
      version: RANDOM_CONTROL_VERSION,
      statistic: "candidate_net_excess_minus_matched_random_net_excess",
    },
    status: compositeStatus,
    flooredDays: equalWeightResult.flooredDays,
    gapMarketDays: lastPayload.gapMarketDays || 0,
    droppedMarkets: lastPayload.droppedMarkets || 0,
    lastRowType: observations.at(-1).rowType,
    method: {
      id: "baseline-fixed-mixture-plus-predictable-adaptive-bounded-loss-50-50",
      baselineLambdas: [...BASE_LAMBDAS],
      adaptiveMaximumLambda: ADAPTIVE_MAX_LAMBDA,
      lossBound: LOSS_BOUND,
      burnInDays: BET_BURN_IN_DAYS,
      mixtureWeights: { baseline: 0.5, adaptive: 0.5 },
      missingData: {
        minimumEligibleMarkets: 20,
        staleCloseCarryDays: 3,
        afterCarryDays: "value-at-zero-and-drop",
        noDataRule: "NO_DATA-only-when-no-position-exists-and-fewer-than-20-markets-are-eligible",
        pendingReviewRule: "any-NO_DATA-row-makes-an-otherwise-passing-result-PASS_PENDING_REVIEW",
        counters: "gapMarketDays-counts-held-market-days-after-a-known-close-is-missing; droppedMarkets-counts-market-drop-events",
      },
      matchedRandomControl: {
        version: RANDOM_CONTROL_VERSION,
        seedDerivation: "sha256(hypothesisSha256 + LF + signalDate + LF + controlVersion)",
        ranking: "uniform-pseudorandom-hash-order-over-the-same-eligible-markets",
        holdings: "same-top-third-equal-weight-and-hold-rebalance-schedule; equal-weight-basket-uses-the-same-eligible-set",
        costs: "same-turnover-cost-formula-including-buys-and-sells",
        passPolicy: "both-equal-weight-and-matched-random-eprocesses-must-cross-1-over-alphaSpent",
      },
    },
  };
  return writeStatus(directory, status);
}

function listReadyRegistrations(registryPath = DEFAULT_REGISTRY, now = new Date(), programmePath) {
  const fetchWindow = assertFetchWindow(now);
  if (!fetchWindow.allowed) return { ready: [], reason: fetchWindow.reason };
  const latestPotentialDate = candidateSignalDate(now);
  const registrations = readRegistry(registryPath);
  assertAnnualAlphaBudget(registrations, registryPath, programmePath);
  const ready = registrations.filter((registration) =>
    registration.active && registration.supported &&
    firstRecordableSignalDate(registration) <= latestPotentialDate &&
    latestPotentialDate < registration.spec.looks[registration.spec.looks.length - 1].date);
  return { ready, reason: ready.length ? null : "NO_ELIGIBLE_REGISTERED_HYPOTHESIS" };
}

async function runRegistered(dataRoot, options = {}) {
  const now = options.now || (() => new Date())();
  const registryPath = options.registryPath || DEFAULT_REGISTRY;
  const { ready, reason } = listReadyRegistrations(registryPath, now, options.programmePath);
  if (ready.length === 0) return { run: "NOOP", reason };
  const fetcher = options.fetcher || createRateLimitedFetcher(options.fetchImpl || globalThis.fetch, options.clock);
  const results = [];
  for (const registration of ready) {
    const directory = path.join(path.resolve(dataRoot), registration.spec.id);
    const recordResult = await recordRegistered(registration, directory, { ...options, fetcher, now, registryPath });
    if (recordResult.recorded || recordResult.reason === "OBSERVATION_ALREADY_CURRENT") {
      results.push({ ...recordResult, evaluation: evaluateDirectory(directory, { registryPath, programmePath: options.programmePath }) });
    } else {
      results.push(recordResult);
    }
  }
  return { run: "RECORDED", results };
}

// This snapshot is published outside the uploaded artifact in the job summary
// and run log. It binds each checkpoint to the previously successful run.
function checkpointTips(dataRoot) {
  const root = path.resolve(dataRoot);
  const result = {};
  for (const entry of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    requireId(entry.name, "CHECKPOINT_DIRECTORY_INVALID");
    const directory = path.join(root, entry.name);
    const files = {};
    for (const name of [RECORD_FILE, "closes.jsonl", "revisions.jsonl", STATUS_FILE]) {
      const file = path.join(directory, name);
      if (!assertRegularFileOrMissing(file, "CHECKPOINT")) continue;
      const bytes = fs.readFileSync(file);
      files[name] = sha256(bytes);
    }
    const recordPath = path.join(directory, RECORD_FILE);
    let recordTipSha256 = null;
    let lastSignalDate = null;
    if (Object.hasOwn(files, RECORD_FILE)) {
      const contents = fs.readFileSync(recordPath, "utf8");
      if (!contents.endsWith("\n") || contents === "") fail("CHECKPOINT_RECORD_INVALID");
      let last;
      try { last = JSON.parse(contents.trimEnd().split("\n").at(-1)); }
      catch { fail("CHECKPOINT_RECORD_INVALID"); }
      if (!HASH_RE.test(last.rowSha256 || "")) fail("CHECKPOINT_RECORD_INVALID");
      requireDate(last.signalDate, "CHECKPOINT_DATE_INVALID");
      recordTipSha256 = last.rowSha256;
      lastSignalDate = last.signalDate;
    }
    result[entry.name] = { recordTipSha256, lastSignalDate, files };
  }
  return result;
}

function verifyCheckpointTips(dataRoot, expected) {
  if (!isRecord(expected) || canonicalJson(checkpointTips(dataRoot)) !== canonicalJson(expected)) {
    fail("CHECKPOINT_EXTERNAL_ANCHOR_MISMATCH");
  }
}

function requireArg(value, name) {
  if (typeof value !== "string" || value.length === 0) fail("CLI_ARGUMENT_REQUIRED:" + name);
  return value;
}

function runCli(argv = process.argv.slice(2), io = process) {
  const command = argv[0];
  if (!command || command === "help" || command === "--help") {
    io.stdout.write([
      "Forward-only Alpha Lab cross-section recorder",
      "  record <registered-hypothesis.json> <hypothesis-data-dir>",
      "  evaluate <hypothesis-data-dir>",
      "  ready [<registry-file>]",
      "  run-registered <data-root>",
      "Uses only an exact hash-matching REGISTERED row in research/alpha-lab/registry/events.jsonl.",
      "Public Upbit requests are disabled before 2026-12-10 UTC and before the daily close settles.",
    ].join("\n") + "\n");
    return;
  }
  if (command === "record") {
    if (argv.length !== 3) fail("CLI_ARGUMENT_COUNT_INVALID:record");
    const hypothesisFile = requireArg(argv[1], "hypothesisFile");
    const directory = requireArg(argv[2], "dir");
    recordFromFile(hypothesisFile, directory).then((result) => io.stdout.write(JSON.stringify(result) + "\n")).catch((error) => {
      io.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
      io.exitCode = 1;
    });
    return;
  }
  if (command === "evaluate") {
    if (argv.length !== 2) fail("CLI_ARGUMENT_COUNT_INVALID:evaluate");
    const result = evaluateDirectory(requireArg(argv[1], "dir"));
    io.stdout.write(JSON.stringify(result, null, 2) + "\n");
    return;
  }
  if (command === "ready") {
    if (argv.length > 2) fail("CLI_ARGUMENT_COUNT_INVALID:ready");
    const result = listReadyRegistrations(argv[1] || DEFAULT_REGISTRY);
    io.stdout.write(JSON.stringify({ ready: result.ready.map((registration) => registration.spec.id), reason: result.reason }) + "\n");
    return;
  }
  if (command === "run-registered") {
    if (argv.length !== 2) fail("CLI_ARGUMENT_COUNT_INVALID:run-registered");
    runRegistered(requireArg(argv[1], "dataRoot")).then((result) => io.stdout.write(JSON.stringify(result, null, 2) + "\n")).catch((error) => {
      io.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
      io.exitCode = 1;
    });
    return;
  }
  fail("CLI_COMMAND_INVALID:" + command);
}

if (require.main === module) {
  try {
    runCli();
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
    process.exitCode = 1;
  }
}

module.exports = {
  BASE_LAMBDAS,
  BET_BURN_IN_DAYS,
  DEFAULT_REGISTRY,
  MIN_FETCH_AT,
  RANDOM_CONTROL_VERSION,
  RECORD_FILE,
  STATUS_FILE,
  UPBIT_CANDLES_URL,
  canonicalJson,
  candidateSignalDate,
  checkpointTips,
  combinePassStatus,
  compositeFirstPassDay,
  driftWeightsAfterReturns,
  evaluateDirectory,
  evaluateEProcess,
  findRegistration,
  listReadyRegistrations,
  persistCloses,
  readHypothesisFile,
  readObservationChain,
  readRegistry,
  rankRandomControl,
  recordFromFile,
  recordRegistered,
  runCli,
  runRegistered,
  validateHypothesis,
  valueMarketClose,
  withMissingDataReview,
  verifyCheckpointTips,
  verifyRegistryAnchor,
};
