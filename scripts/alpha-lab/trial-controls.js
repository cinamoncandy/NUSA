"use strict";
// Four small controls for any future Alpha Lab registration (docs/ALPHA_LAB_NO_TRADE_FILTERS_DESIGN_2026-12-02.md, section 7; owner decision N4).
// Pure, offline, no network, no clock (time is passed in), no dependency. It registers nothing and changes no cohort, schedule, threshold or limit.
//   1 breakEvenWinRate   a win rate means nothing without its break-even
//   2 appendTrial        an append-only, hash-chained log of EVERY rule tried, kept or dropped
//   3 countTrials        ideas are counted, not variants (the log carries an ideaId; 200 variants of one idea are one idea)
//   4 shrinkWinRate      a win rate from few cases is pulled toward the base rate, and the number of cases stays visible
const crypto = require("node:crypto");
const fs = require("node:fs");

function fail(code) { throw new Error(code); }
const finite = (value) => typeof value === "number" && Number.isFinite(value);
const canonical = (value) => Array.isArray(value) ? "[" + value.map(canonical).join(",") + "]"
  : value !== null && typeof value === "object" ? "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}"
    : JSON.stringify(value);
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

/** Break-even win rate = (average loss + costs) / (average win + average loss), all per trade, in the same unit; avgWin and avgLoss are magnitudes > 0. */
function breakEvenWinRate({ avgWin, avgLoss, costs }) {
  if (!finite(avgWin) || !finite(avgLoss) || !finite(costs) || avgWin <= 0 || avgLoss <= 0 || costs < 0) fail("BREAK_EVEN_INPUT_INVALID");
  const rate = (avgLoss + costs) / (avgWin + avgLoss);
  if (rate > 1) fail("BREAK_EVEN_UNREACHABLE"); // costs exceed the average win: no win rate can break even
  return rate;
}

/** Win rate with its shrinkage toward the base rate: (wins + baseRate * priorCases) / (cases + priorCases). priorCases is REQUIRED (no hidden default) and must be fixed before looking. */
function shrinkWinRate({ wins, cases, baseRate, priorCases }) {
  if (!Number.isSafeInteger(cases) || cases < 0 || !Number.isSafeInteger(wins) || wins < 0 || wins > cases ||
      !finite(baseRate) || baseRate <= 0 || baseRate >= 1 || !finite(priorCases) || priorCases <= 0) fail("SHRINK_INPUT_INVALID");
  return { cases, rawWinRate: cases === 0 ? null : wins / cases, shrunkWinRate: (wins + baseRate * priorCases) / (cases + priorCases), baseRate, priorCases };
}

const TRIAL_KEYS = ["at", "hash", "ideaId", "kept", "parameters", "prev", "seq", "variantId"];
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const ZERO = "0".repeat(64);

function validateTrialFields(trial) {
  if (trial === null || typeof trial !== "object" || Array.isArray(trial) || typeof trial.ideaId !== "string" || !ID.test(trial.ideaId) ||
      typeof trial.variantId !== "string" || !ID.test(trial.variantId) || typeof trial.kept !== "boolean" ||
      trial.parameters === null || typeof trial.parameters !== "object" || Array.isArray(trial.parameters)) fail("TRIAL_INVALID");
  try { if (canonical(trial.parameters).length > 4096) fail("TRIAL_INVALID"); } catch { fail("TRIAL_INVALID"); }
}

function readRows(file) {
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (error) { if (error.code === "ENOENT") return []; throw error; }
  if (text.includes("\r")) fail("TRIAL_LOG_INVALID"); // CRLF or stray CR: the file was edited or converted
  if (text === "") return [];
  if (!text.endsWith("\n")) fail("TRIAL_LOG_TRUNCATED");
  return text.slice(0, -1).split("\n").map((line) => { try { return JSON.parse(line); } catch { return fail("TRIAL_LOG_INVALID"); } });
}

/** Checks the whole chain; returns the rows. */
function verifyRows(rows) {
  let prev = ZERO;
  rows.forEach((row, index) => {
    if (row === null || typeof row !== "object" || Object.keys(row).sort().join(",") !== TRIAL_KEYS.join(",") || row.seq !== index + 1 || row.prev !== prev ||
        typeof row.at !== "string" || !ISO_UTC.test(row.at) || !Number.isFinite(Date.parse(row.at))) fail("TRIAL_LOG_INVALID");
    try { validateTrialFields(row); } catch { fail("TRIAL_LOG_INVALID"); }
    const { hash, ...body } = row;
    if (hash !== sha256(canonical(body) + "\n")) fail("TRIAL_LOG_INVALID");
    if (index > 0 && Date.parse(row.at) < Date.parse(rows[index - 1].at)) fail("TRIAL_LOG_INVALID");
    prev = hash;
  });
  return rows;
}

/** Anchor check: the log cannot prove that the tail or the whole file was not removed. The caller keeps `{ trials, tip }` from the last verify in an external record (run log or registration) and passes it back. */
function checkAnchor(rows, anchor) {
  if (anchor === undefined || anchor === null) return;
  if (typeof anchor !== "object" || !Number.isSafeInteger(anchor.trials) || anchor.trials < 0 || typeof anchor.tip !== "string") fail("TRIAL_ANCHOR_INVALID");
  if (rows.length < anchor.trials) fail("TRIAL_LOG_TRUNCATED");
  if (anchor.trials > 0 && rows[anchor.trials - 1].hash !== anchor.tip) fail("TRIAL_LOG_ANCHOR_MISMATCH");
  if (anchor.trials === 0 && anchor.tip !== ZERO) fail("TRIAL_LOG_ANCHOR_MISMATCH");
}

function verifyTrialLog(file, anchor) {
  const rows = verifyRows(readRows(file));
  checkAnchor(rows, anchor);
  return { valid: true, trials: rows.length, ideas: new Set(rows.map((row) => row.ideaId)).size, tip: rows.length ? rows[rows.length - 1].hash : ZERO };
}

/** Returns verified rows to trusted ledger adapters that need to derive cumulative budgets. */
function readVerifiedTrials(file, anchor) {
  const rows = verifyRows(readRows(file));
  checkAnchor(rows, anchor);
  return rows.map((row) => JSON.parse(JSON.stringify(row)));
}

/** Appends ONE trial (kept or dropped). `at` is an ISO-8601 UTC instant passed in by the caller. Refuses a damaged log; nothing is rewritten. */
/** Single writer only: a `.lock` file (exclusive create) refuses a second concurrent writer with TRIAL_LOG_BUSY. Pass `anchor` ({ trials, tip } from the last verify) so a removed tail or file is refused. */
function appendTrial(file, trial, at, anchor, requireCurrentHead = false) {
  validateTrialFields(trial);
  if (typeof at !== "string" || !ISO_UTC.test(at) || !Number.isFinite(Date.parse(at))) fail("TRIAL_TIME_INVALID");
  let lock;
  try { lock = fs.openSync(`${file}.lock`, "wx", 0o600); } catch (error) { if (error && error.code === "EEXIST") fail("TRIAL_LOG_BUSY"); throw error; }
  try {
  const rows = verifyRows(readRows(file));
  checkAnchor(rows, anchor);
  if (requireCurrentHead && anchor == null) fail("TRIAL_ANCHOR_REQUIRED");
  if (requireCurrentHead && rows.length !== anchor.trials) fail("TRIAL_LOG_ADVANCED");
  const previous = rows.length ? rows[rows.length - 1] : null;
  if (previous && Date.parse(at) < Date.parse(previous.at)) fail("TRIAL_TIME_INVALID");
  const body = { at, ideaId: trial.ideaId, kept: trial.kept, parameters: trial.parameters, prev: previous ? previous.hash : ZERO, seq: rows.length + 1, variantId: trial.variantId };
  const row = { ...body, hash: sha256(canonical(body) + "\n") };
  fs.appendFileSync(file, canonical(row) + "\n", { flag: "a", mode: 0o600 });
  return row;
  } finally { fs.closeSync(lock); try { fs.unlinkSync(`${file}.lock`); } catch { /* lock already gone */ } }
}

/** Counts for the luck correction: every variant tried, the distinct ideas, and how many were kept. A damaged log throws. */
function countTrials(file, anchor) {
  const rows = verifyRows(readRows(file));
  checkAnchor(rows, anchor);
  const ideas = new Set(rows.map((row) => row.ideaId));
  return { variantsTried: rows.length, ideas: ideas.size, kept: rows.filter((row) => row.kept).length, dropped: rows.filter((row) => !row.kept).length };
}

module.exports = { breakEvenWinRate, shrinkWinRate, appendTrial, verifyTrialLog, readVerifiedTrials, countTrials };
