"use strict";

/**
 * NEXUS Budget Controller (pure). Tracks tokens, credits, wall-clock minutes and retries against explicit limits, and answers
 * ALLOW, WARN (a limit is at least 80% used) or STOP (a limit is reached or the ledger is not trustworthy). It reports what the caller measured:
 * a dimension nobody reported on is UNMEASURED, never zero, and is listed so it cannot hide. Changing a limit needs a new, explicit ledger.
 */

const crypto = require("node:crypto");

const DIMENSIONS = ["tokens", "credits", "minutes", "retries"];
const WARN_RATIO = 0.8;
const SCHEMA_VERSION = 1;

class BudgetError extends Error {
  constructor(code, detail) { super(detail ? `${code}: ${detail}` : code); this.code = code; }
}
const fail = (code, detail) => { throw new BudgetError(code, detail); };

const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
};
const checksumOf = (ledger) => {
  const { checksum, ...rest } = ledger;
  return crypto.createHash("sha256").update(canonical(rest)).digest("hex");
};
const seal = (ledger) => ({ ...ledger, checksum: checksumOf(ledger) });

const positive = (v) => Number.isFinite(v) && v > 0;

/** limits: any subset of { tokens, credits, minutes, retries }; at least one is required and every given limit must be a positive number. */
function createLedger({ runId, limits, now }) {
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(runId ?? "")) fail("RUN_ID_INVALID");
  if (limits === null || typeof limits !== "object") fail("LIMITS_INVALID");
  const given = Object.keys(limits);
  if (given.length === 0 || given.some((k) => !DIMENSIONS.includes(k) || !positive(limits[k]))) fail("LIMITS_INVALID", "positive numbers for tokens, credits, minutes, retries only");
  if (!Number.isSafeInteger(now)) fail("CLOCK_INVALID");
  return seal({ schemaVersion: SCHEMA_VERSION, runId, startedAt: now, limits: { ...limits }, used: {}, charges: 0 });
}

function parseLedger(text) {
  let ledger;
  try { ledger = JSON.parse(text); } catch { fail("LEDGER_CORRUPT", "not JSON"); }
  const keys = ["schemaVersion", "runId", "startedAt", "limits", "used", "charges", "checksum"];
  if (ledger === null || typeof ledger !== "object" || Object.keys(ledger).length !== keys.length || !keys.every((k) => Object.hasOwn(ledger, k))) fail("LEDGER_CORRUPT", "shape");
  if (ledger.schemaVersion !== SCHEMA_VERSION || ledger.checksum !== checksumOf(ledger)) fail("LEDGER_CORRUPT", "checksum");
  return ledger;
}

/** amounts: { tokens?, credits?, retries? } non-negative numbers measured by the caller. Minutes are never charged by hand: they come from the clock. */
function charge(ledger, amounts) {
  if (amounts === null || typeof amounts !== "object" || Object.keys(amounts).length === 0) fail("CHARGE_INVALID");
  const used = { ...ledger.used };
  for (const [key, value] of Object.entries(amounts)) {
    if (!["tokens", "credits", "retries"].includes(key)) fail("CHARGE_INVALID", key);
    if (!Number.isFinite(value) || value < 0) fail("CHARGE_INVALID", `${key} must be a non-negative number`);
    used[key] = (used[key] ?? 0) + value;
  }
  return seal({ ...ledger, used, charges: ledger.charges + 1 });
}

/** Verdict: { verdict: ALLOW|WARN|STOP, reasons, unmeasured, usage }. */
function check(ledger, now) {
  if (!Number.isSafeInteger(now) || now < ledger.startedAt) return { verdict: "STOP", reasons: ["CLOCK_INVALID"], unmeasured: [], usage: {} };
  const usage = { ...ledger.used, minutes: (now - ledger.startedAt) / 60_000 };
  const reasons = []; const unmeasured = []; let warn = false;
  for (const [key, limit] of Object.entries(ledger.limits)) {
    const value = usage[key];
    if (value === undefined) { unmeasured.push(key); continue; }
    if (value >= limit) reasons.push(`${key.toUpperCase()}_LIMIT_REACHED`);
    else if (value >= limit * WARN_RATIO) warn = true;
  }
  const verdict = reasons.length > 0 ? "STOP" : warn ? "WARN" : "ALLOW";
  return { verdict, reasons, unmeasured, usage };
}

module.exports = { DIMENSIONS, WARN_RATIO, BudgetError, createLedger, parseLedger, charge, check, checksumOf };
