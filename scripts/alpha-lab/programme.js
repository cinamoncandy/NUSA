#!/usr/bin/env node
"use strict";

// Read-only programme-wide annual alpha ledger. It never changes the registry.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DEFAULT_CHECKPOINT, DEFAULT_REGISTRY, canonicalJson, readRegistry, validateHypothesis } = require("./registry.js");

const DEFAULT_PROGRAMME = path.resolve(__dirname, "../../research/alpha-lab/programme.json");
const MAX_CONFIG_BYTES = 64 * 1024;

function fail(code) { throw new Error(code); }
function isRecord(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
function sha256(bytes) { return crypto.createHash("sha256").update(bytes).digest("hex"); }

// Alpha values enter as canonical JSON decimal numbers. Keep their decimal
// spellings exact for the budget decision instead of letting IEEE-754
// rounding make a just-over-budget registration compare as equal.
function decimalParts(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) fail("PROGRAMME_ALPHA_ARITHMETIC_INVALID");
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value));
  if (!match) fail("PROGRAMME_ALPHA_ARITHMETIC_INVALID");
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

function normalizeDecimal(value) {
  let { coefficient, scale } = value;
  while (scale > 0 && coefficient % 10n === 0n) {
    coefficient /= 10n;
    scale -= 1;
  }
  return { coefficient, scale };
}

function alignDecimals(left, right) {
  const scale = Math.max(left.scale, right.scale);
  return {
    left: left.coefficient * 10n ** BigInt(scale - left.scale),
    right: right.coefficient * 10n ** BigInt(scale - right.scale),
    scale,
  };
}

function addDecimals(left, right) {
  const aligned = alignDecimals(left, right);
  return normalizeDecimal({ coefficient: aligned.left + aligned.right, scale: aligned.scale });
}

function subtractDecimals(left, right) {
  const aligned = alignDecimals(left, right);
  return normalizeDecimal({ coefficient: aligned.left - aligned.right, scale: aligned.scale });
}

function compareDecimals(left, right) {
  const aligned = alignDecimals(left, right);
  return aligned.left < aligned.right ? -1 : aligned.left > aligned.right ? 1 : 0;
}

function decimalText(value) {
  const negative = value.coefficient < 0n;
  const digits = (negative ? -value.coefficient : value.coefficient).toString();
  if (value.scale === 0) return `${negative ? "-" : ""}${digits}`;
  const padded = digits.padStart(value.scale + 1, "0");
  const split = padded.length - value.scale;
  return `${negative ? "-" : ""}${padded.slice(0, split)}.${padded.slice(split)}`;
}

function decimalNumber(value) { return Number(decimalText(value)); }

function readCanonicalJson(filePath, code, maxBytes = MAX_CONFIG_BYTES) {
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.size > maxBytes) fail(`${code}_FILE_INVALID`);
  const bytes = fs.readFileSync(filePath);
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { fail(`${code}_UTF8_INVALID`); }
  if (text.includes("\r")) fail(`${code}_NEWLINES_INVALID`);
  let value;
  try { value = JSON.parse(text); }
  catch { fail(`${code}_JSON_INVALID`); }
  if (text !== `${canonicalJson(value)}\n`) fail(`${code}_NOT_CANONICAL`);
  return { value, bytes };
}

function loadProgramme(programmePath = DEFAULT_PROGRAMME) {
  let parsed;
  try { parsed = readCanonicalJson(programmePath, "PROGRAMME"); }
  catch (error) { if (error.code === "ENOENT") fail("PROGRAMME_FILE_MISSING"); throw error; }
  const config = parsed.value;
  if (!isRecord(config) || canonicalJson(Object.keys(config).sort()) !== canonicalJson(["annualAlpha", "schemaVersion"])) fail("PROGRAMME_KEYS_INVALID");
  if (config.schemaVersion !== 1 || typeof config.annualAlpha !== "number" || !Number.isFinite(config.annualAlpha) || config.annualAlpha <= 0 || config.annualAlpha >= 1) {
    fail("PROGRAMME_ALPHA_INVALID");
  }
  return { annualAlpha: config.annualAlpha, configSha256: sha256(parsed.bytes) };
}

function readLedgerRegistry(registryPath, checkpointPath) {
  if (typeof registryPath !== "string" || registryPath.length === 0) fail("REGISTRY_PATH_INVALID");
  if (checkpointPath !== undefined && (typeof checkpointPath !== "string" || checkpointPath.length === 0)) {
    fail("REGISTRY_CHECKPOINT_PATH_INVALID");
  }
  const resolvedRegistry = path.resolve(registryPath);
  const resolvedCheckpoint = checkpointPath ??
    (resolvedRegistry === path.resolve(DEFAULT_REGISTRY)
      ? DEFAULT_CHECKPOINT
      : path.join(path.dirname(resolvedRegistry), "anchor.json"));
  // E1 owns the no-follow, single-open read and verifies the registry/checkpoint pair.
  return readRegistry(resolvedRegistry, resolvedCheckpoint);
}

function calendarYearFromTimestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) fail("REGISTRY_TIMESTAMP_INVALID");
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== value) fail("REGISTRY_TIMESTAMP_INVALID");
  return Number(value.slice(0, 4));
}

function registrationsByYear(state) {
  const registrations = new Map();
  for (const row of state.rows) {
    if (row.rowType !== "REGISTERED") continue;
    const year = calendarYearFromTimestamp(row.recordedAtUtc);
    const entry = registrations.get(year) || {
      year,
      hypothesesRegistered: 0,
      testsRegistered: 0,
      alphaSpentExact: decimalParts(0),
    };
    entry.hypothesesRegistered += 1;
    entry.testsRegistered += row.payload.kContribution;
    if (!Number.isSafeInteger(entry.testsRegistered)) fail("PROGRAMME_TEST_COUNT_OVERFLOW");
    entry.alphaSpentExact = addDecimals(entry.alphaSpentExact, decimalParts(row.payload.alphaSpent));
    registrations.set(year, entry);
  }
  return registrations;
}

function openLooksForYear(state, year) {
  const result = [];
  for (const hypothesis of state.hypotheses.values()) {
    if (calendarYearFromTimestamp(hypothesis.registeredAtUtc) !== year || hypothesis.retired) continue;
    if (hypothesis.verdicts.some((v) => ["PASS", "FAIL", "FAIL_EARLY"].includes(v.resultCode))) continue;
    const completed = new Set(hypothesis.verdicts.map((v) => v.look));
    for (const look of hypothesis.looks) {
      if (!completed.has(look.id)) result.push({ id: hypothesis.id, look: look.id, date: look.date });
    }
  }
  return result.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id) || a.look.localeCompare(b.look));
}

function reportProgramme(options = {}) {
  const registryPath = options.registryPath ?? DEFAULT_REGISTRY;
  const programmePath = options.programmePath ?? DEFAULT_PROGRAMME;
  const config = loadProgramme(programmePath);
  const state = readLedgerRegistry(registryPath, options.checkpointPath);
  const registrations = registrationsByYear(state);
  const years = [...registrations.keys()].sort((a, b) => a - b).map((year) => {
    const entry = registrations.get(year);
    return {
      year,
      hypothesesRegistered: entry.hypothesesRegistered,
      testsRegistered: entry.testsRegistered,
      alphaSpent: decimalNumber(entry.alphaSpentExact),
      annualAlpha: config.annualAlpha,
      remainingAlpha: decimalNumber(subtractDecimals(decimalParts(config.annualAlpha), entry.alphaSpentExact)),
      alphaSpentExact: decimalText(entry.alphaSpentExact),
      remainingAlphaExact: decimalText(subtractDecimals(decimalParts(config.annualAlpha), entry.alphaSpentExact)),
      openLooks: openLooksForYear(state, year),
    };
  });
  const output = {
    schemaVersion: 1,
    programmeConfigSha256: config.configSha256,
    registryRows: state.rows.length,
    registryHeadSha256: state.rows.length ? state.rows.at(-1).rowSha256 : "0".repeat(64),
    years,
  };
  return { ...output, reportSha256: sha256(Buffer.from(`${canonicalJson(output)}\n`, "utf8")) };
}

function checkRegistration(options) {
  const { candidatePath, registryPath = DEFAULT_REGISTRY, programmePath = DEFAULT_PROGRAMME, now = () => new Date() } = options;
  const observedAt = typeof now === "function" ? now() : now;
  if (!(observedAt instanceof Date) || !Number.isFinite(observedAt.getTime())) fail("PROGRAMME_CLOCK_INVALID");
  const registrationYear = observedAt.getUTCFullYear();
  if (registrationYear < 2000 || registrationYear > 9999) fail("REGISTRATION_YEAR_INVALID");
  const config = loadProgramme(programmePath);
  const state = readLedgerRegistry(registryPath, options.checkpointPath);
  const candidate = readCanonicalJson(candidatePath, "HYPOTHESIS", 1024 * 1024).value;
  const hypothesis = validateHypothesis(candidate);
  const entry = registrationsByYear(state).get(registrationYear) || {
    hypothesesRegistered: 0,
    testsRegistered: 0,
    alphaSpentExact: decimalParts(0),
  };
  const annualAlphaExact = decimalParts(config.annualAlpha);
  const requestedAlphaExact = decimalParts(hypothesis.alphaSpent);
  const remainingAlphaExact = subtractDecimals(annualAlphaExact, entry.alphaSpentExact);
  const wouldSpendExact = addDecimals(entry.alphaSpentExact, requestedAlphaExact);
  const remainingAlpha = decimalNumber(remainingAlphaExact);
  const wouldSpend = decimalNumber(wouldSpendExact);
  const withinBudget = compareDecimals(wouldSpendExact, annualAlphaExact) <= 0;
  return {
    schemaVersion: 1,
    id: hypothesis.id,
    registrationYear,
    hypothesesRegistered: entry.hypothesesRegistered,
    testsRegistered: entry.testsRegistered,
    alphaSpent: decimalNumber(entry.alphaSpentExact),
    requestedAlpha: hypothesis.alphaSpent,
    requestedAlphaExact: decimalText(requestedAlphaExact),
    wouldSpend,
    wouldSpendExact: decimalText(wouldSpendExact),
    annualAlpha: config.annualAlpha,
    annualAlphaExact: decimalText(annualAlphaExact),
    remainingAlpha,
    remainingAlphaExact: decimalText(remainingAlphaExact),
    withinBudget,
    reason: withinBudget ? "WITHIN_ANNUAL_ALPHA_BUDGET" : "ANNUAL_ALPHA_BUDGET_EXCEEDED",
    programmeConfigSha256: config.configSha256,
    registryHeadSha256: state.rows.length ? state.rows.at(-1).rowSha256 : "0".repeat(64),
  };
}

function usage() {
  return [
    "Usage:",
    "  node scripts/alpha-lab/programme.js report [registry.jsonl] [programme.json] [checkpoint.json]",
    "  node scripts/alpha-lab/programme.js check <hypothesis.json> [registry.jsonl] [programme.json] [checkpoint.json]",
  ].join("\n");
}

function main(argv = process.argv.slice(2), io = process) {
  const [command, ...args] = argv;
  try {
    if (command === "report" && args.length <= 3) {
      const options = { programmePath: args.length > 1 ? args[1] : DEFAULT_PROGRAMME };
      if (args.length > 0) options.registryPath = args[0];
      if (args.length > 2) options.checkpointPath = args[2];
      const result = reportProgramme(options);
      io.stdout.write(`${canonicalJson(result)}\n`);
      return 0;
    }
    if (command === "check" && args.length >= 1 && args.length <= 4) {
      const options = { candidatePath: args[0], programmePath: args.length > 2 ? args[2] : DEFAULT_PROGRAMME };
      if (args.length > 1) options.registryPath = args[1];
      if (args.length > 3) options.checkpointPath = args[3];
      const result = checkRegistration(options);
      io.stdout.write(`${canonicalJson(result)}\n`);
      return result.withinBudget ? 0 : 3;
    }
    io.stderr.write(`${usage()}\n`);
    return 2;
  } catch (error) {
    io.stderr.write(`${error.message}\n`);
    return 1;
  }
}

if (require.main === module) process.exitCode = main();
module.exports = { DEFAULT_PROGRAMME, checkRegistration, loadProgramme, main, reportProgramme };
