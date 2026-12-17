"use strict";

/**
 * NEXUS Adaptive Execution Loop guard (pure). After every attempt the caller records a small signature of what happened
 * (workspace digest, failure code, result digest). The guard answers CONTINUE, CHANGE_APPROACH or STOP so an agent cannot keep repeating work that
 * produces nothing new:
 *   STOP            - the same attempt signature repeated `stallLimit` times in a row (no progress), or `maxIterations` reached
 *   CHANGE_APPROACH - the same failure code appeared twice in a row on different workspace states (fixing the symptom, not the cause)
 *   CONTINUE        - otherwise
 * It only blocks or advises; it never grants anything. A sealed state means the history cannot be trimmed by hand.
 */

const crypto = require("node:crypto");
const { checksumOf } = require("./nexus-budget");

const SCHEMA_VERSION = 1;
const DEFAULTS = Object.freeze({ stallLimit: 3, maxIterations: 12 });
const MAX_ENTRIES = 200;
const CODE = /^[A-Z][A-Z0-9_]{0,47}$/;
const HEX = /^[a-f0-9]{8,64}$/;

class LoopError extends Error {
  constructor(code, detail) { super(detail ? `${code}: ${detail}` : code); this.code = code; }
}
const fail = (code, detail) => { throw new LoopError(code, detail); };
const seal = (state) => ({ ...state, checksum: checksumOf(state) });

function createLoop({ runId, stallLimit = DEFAULTS.stallLimit, maxIterations = DEFAULTS.maxIterations, now }) {
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(runId ?? "")) fail("RUN_ID_INVALID");
  if (!Number.isInteger(stallLimit) || stallLimit < 2 || stallLimit > 20 || !Number.isInteger(maxIterations) || maxIterations < stallLimit || maxIterations > MAX_ENTRIES) fail("LIMITS_INVALID");
  if (!Number.isSafeInteger(now)) fail("CLOCK_INVALID");
  return seal({ schemaVersion: SCHEMA_VERSION, runId, stallLimit, maxIterations, createdAt: now, attempts: [] });
}

function parseLoop(text) {
  let state;
  try { state = JSON.parse(text); } catch { fail("LOOP_CORRUPT", "not JSON"); }
  const keys = ["schemaVersion", "runId", "stallLimit", "maxIterations", "createdAt", "attempts", "checksum"];
  if (state === null || typeof state !== "object" || Object.keys(state).length !== keys.length || !keys.every((k) => Object.hasOwn(state, k))) fail("LOOP_CORRUPT", "shape");
  if (state.schemaVersion !== SCHEMA_VERSION || state.checksum !== checksumOf(state) || !Array.isArray(state.attempts) || state.attempts.length > MAX_ENTRIES) fail("LOOP_CORRUPT", "checksum");
  return state;
}

/** attempt: { workspace: hex digest of what changed (e.g. git tree or diff hash), outcome: "OK" | upper-case failure code, result?: hex digest of the output }. */
function record(state, attempt, now) {
  if (attempt === null || typeof attempt !== "object" || !HEX.test(attempt.workspace ?? "")) fail("ATTEMPT_INVALID", "workspace digest");
  if (attempt.outcome !== "OK" && !CODE.test(attempt.outcome ?? "")) fail("ATTEMPT_INVALID", "outcome");
  if (attempt.result !== undefined && !HEX.test(attempt.result)) fail("ATTEMPT_INVALID", "result digest");
  if (state.attempts.length >= MAX_ENTRIES) fail("LOOP_FULL");
  const signature = crypto.createHash("sha256").update(`${attempt.workspace}|${attempt.outcome}|${attempt.result ?? ""}`).digest("hex").slice(0, 16);
  return seal({ ...state, attempts: [...state.attempts, { at: now, workspace: attempt.workspace, outcome: attempt.outcome, signature }] });
}

function decide(state) {
  const a = state.attempts;
  const last = a[a.length - 1];
  if (last !== undefined && last.outcome === "OK") return { decision: "CONTINUE", reason: "LAST_ATTEMPT_OK", iterations: a.length };
  if (a.length >= state.maxIterations) return { decision: "STOP", reason: "MAX_ITERATIONS", iterations: a.length };
  const tail = a.slice(-state.stallLimit);
  if (tail.length === state.stallLimit && tail.every((x) => x.signature === tail[0].signature)) return { decision: "STOP", reason: "NO_PROGRESS_SAME_SIGNATURE", iterations: a.length };
  const prev = a[a.length - 2];
  if (last !== undefined && prev !== undefined && last.outcome === prev.outcome && last.workspace !== prev.workspace) return { decision: "CHANGE_APPROACH", reason: "SAME_FAILURE_ON_CHANGED_WORKSPACE", failure: last.outcome, iterations: a.length };
  return { decision: "CONTINUE", reason: "PROGRESSING_OR_FIRST_ATTEMPTS", iterations: a.length };
}

module.exports = { DEFAULTS, LoopError, createLoop, parseLoop, record, decide };
