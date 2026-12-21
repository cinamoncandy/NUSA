"use strict";

/**
 * NEXUS run record: step checkpoint and safe resume (P0).
 *
 * One JSON record per run, kept under `.aipos/runs/`. It is model independent: any agent (Claude, Codex or a person) reads and writes it
 * through the same functions. It adds no authority: it never claims a lease, never starts a deployment and never decides a trade.
 *
 * Safety properties (all fail closed; a check that cannot be made is a refusal, not a pass):
 *  - a checkpoint is sealed with a SHA-256 over its canonical JSON; a changed, truncated or hand-edited record is rejected;
 *  - resume is allowed only when HEAD, the work-order scope content, the checkpoint age and the WIP/Lease attestation all still match;
 *  - a step that was started but never completed (crash) is NOT re-run: its outcome is unknown, so it needs an explicit reconcile;
 *  - a completed step with the same idempotency key is skipped, a different key for the same step is refused;
 *  - retries are bounded, and errors of a non-retryable class (lease, permission, policy, uncertain external change) stop the run.
 */

const { canonical, sha256, checksumOf } = require("./nexus-seal");

const SCHEMA_VERSION = 1;
const MAX_STEPS = 64;
const MAX_HANDOFFS = 32;
const GUARDS = Object.freeze(["budget", "loop"]);
const MAX_PACKET_BYTES = 1_000_000;
const DEFAULT_RETRY_BUDGET = 2;
const DEFAULT_MAX_AGE_MS = 24 * 3_600_000;
const LEASE_VIEW_MAX_AGE_MS = 5 * 60_000;
const LEASE_MIN_REMAINING_MS = 60_000;
const NON_RETRYABLE = new Set(["LEASE_LOST", "PERMISSION_DENIED", "POLICY_VIOLATION", "UNCERTAIN_EXTERNAL_CHANGE"]);
const STEP_STATUS = new Set(["PENDING", "IN_PROGRESS", "DONE", "FAILED"]);

const RUN_ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const STEP_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const KEY = /^[A-Za-z0-9._:-]{1,128}$/;
const SHA40 = /^[a-f0-9]{40}$/;
const SHA64 = /^[a-f0-9]{64}$/;
const WORK_ITEM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

class NexusError extends Error {
  constructor(code, detail) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
  }
}
const fail = (code, detail) => { throw new NexusError(code, detail); };


/** Seals a record: bumps the revision and recomputes the checksum. */
function seal(record, now) {
  const next = { ...record, revision: record.revision + 1, updatedAt: now };
  next.checksum = checksumOf(next);
  return next;
}

/** Content digest of the work-order scope files (a missing file is part of the digest, so creating or deleting one changes it). */
function scopeDigestOf(files, readFileOrNull) {
  const sorted = [...new Set(files)].sort();
  const lines = sorted.map((file) => {
    const content = readFileOrNull(file);
    return `${file}\0${content == null ? "MISSING" : sha256(content)}`;
  });
  return sha256(lines.join("\n"));
}

function createRun({ runId, workItem, branch, head, scope, scopeDigest, lease, retryBudget = DEFAULT_RETRY_BUDGET, steps, guards = [], now }) {
  if (!RUN_ID.test(runId ?? "")) fail("RUN_ID_INVALID");
  if (!WORK_ITEM.test(workItem ?? "")) fail("WORK_ITEM_INVALID");
  if (typeof branch !== "string" || branch.length < 1 || branch.length > 200) fail("BRANCH_INVALID");
  if (!SHA40.test(head ?? "")) fail("HEAD_INVALID");
  if (!Array.isArray(scope) || scope.length < 1 || scope.length > 200 || scope.some((p) => typeof p !== "string" || p.length < 1 || p.length > 300 || p.startsWith("/") || p.includes(".."))) fail("SCOPE_INVALID");
  if (!SHA64.test(scopeDigest ?? "")) fail("SCOPE_DIGEST_INVALID");
  if (!Number.isSafeInteger(retryBudget) || retryBudget < 1 || retryBudget > 5) fail("RETRY_BUDGET_INVALID");
  if (!Array.isArray(guards) || guards.some((g) => !GUARDS.includes(g)) || new Set(guards).size !== guards.length) fail("GUARDS_INVALID");
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > MAX_STEPS || new Set(steps).size !== steps.length || steps.some((id) => !STEP_ID.test(id))) fail("STEPS_INVALID");
  if (lease != null && (typeof lease.leaseId !== "string" || lease.leaseId.length < 1 || (lease.epoch != null && typeof lease.epoch !== "string"))) fail("LEASE_REF_INVALID");
  const record = {
    schemaVersion: SCHEMA_VERSION,
    runId,
    workItem,
    branch,
    head,
    scope: [...new Set(scope)].sort(),
    scopeDigest,
    // null means the run declares it needs no lease (read-only work); anything else is verified on every resume.
    lease: lease == null ? null : { leaseId: lease.leaseId, epoch: lease.epoch ?? null },
    retryBudget,
    // Guards this run was started with. A guarded run is refused when a guard file is missing, so deleting a ledger cannot switch a limit off.
    guards: [...guards].sort(),
    createdAt: now,
    updatedAt: now,
    revision: 0,
    steps: steps.map((id) => ({ id, status: "PENDING", key: null, attempts: 0, startedAt: null, finishedAt: null, resultDigest: null, errorClass: null })),
    handoffs: [],
    rebases: [],
    checksum: "",
  };
  return seal({ ...record, revision: -1 }, now);
}

const RECORD_KEYS = ["schemaVersion", "runId", "workItem", "branch", "head", "scope", "scopeDigest", "lease", "retryBudget", "guards", "createdAt", "updatedAt", "revision", "steps", "handoffs", "rebases", "checksum"];
const STEP_KEYS = ["id", "status", "key", "attempts", "startedAt", "finishedAt", "resultDigest", "errorClass"];

/** Parses and validates a stored record. Any deviation (extra key, bad checksum, bad enum) is CHECKPOINT_CORRUPT. */
function parseRecord(text) {
  let record;
  try { record = JSON.parse(text); } catch { fail("CHECKPOINT_CORRUPT", "not JSON"); }
  const exact = (value, keys) => value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
  if (!exact(record, RECORD_KEYS) || record.schemaVersion !== SCHEMA_VERSION) fail("CHECKPOINT_CORRUPT", "shape");
  if (!SHA64.test(record.checksum) || record.checksum !== checksumOf(record)) fail("CHECKPOINT_CORRUPT", "checksum");
  if (!RUN_ID.test(record.runId) || !WORK_ITEM.test(record.workItem) || !SHA40.test(record.head) || !SHA64.test(record.scopeDigest)) fail("CHECKPOINT_CORRUPT", "fields");
  if (!Number.isSafeInteger(record.revision) || record.revision < 0 || !Number.isSafeInteger(record.createdAt) || !Number.isSafeInteger(record.updatedAt) || record.updatedAt < record.createdAt) fail("CHECKPOINT_CORRUPT", "numbers");
  if (!Array.isArray(record.guards) || record.guards.some((g) => !GUARDS.includes(g)) || new Set(record.guards).size !== record.guards.length) fail("CHECKPOINT_CORRUPT", "guards");
  if (!Array.isArray(record.steps) || record.steps.length < 1 || record.steps.length > MAX_STEPS) fail("CHECKPOINT_CORRUPT", "steps");
  for (const step of record.steps) {
    if (!exact(step, STEP_KEYS) || !STEP_ID.test(step.id) || !STEP_STATUS.has(step.status) || !Number.isSafeInteger(step.attempts) || step.attempts < 0) fail("CHECKPOINT_CORRUPT", "step");
    if (step.status === "DONE" && (step.key == null || step.finishedAt == null)) fail("CHECKPOINT_CORRUPT", "done step");
  }
  if (new Set(record.steps.map((s) => s.id)).size !== record.steps.length) fail("CHECKPOINT_CORRUPT", "duplicate step");
  if (!Array.isArray(record.handoffs) || record.handoffs.length > MAX_HANDOFFS) fail("CHECKPOINT_CORRUPT", "handoffs");
  if (!Array.isArray(record.rebases) || record.rebases.length > MAX_HANDOFFS) fail("CHECKPOINT_CORRUPT", "rebases");
  return record;
}

/**
 * Resume gate. Returns { ok, reasons }. ctx = { head, scopeDigest, now, leaseView, maxAgeMs }.
 * leaseView is the output of the WIP/Lease `stateView` (read by whoever has access); the lease implementation itself is not used or changed here.
 */
function verifyResume(record, ctx) {
  const reasons = [];
  if (ctx.head !== record.head) reasons.push("HEAD_MISMATCH");
  if (ctx.branch !== undefined && ctx.branch !== record.branch) reasons.push("BRANCH_MISMATCH");
  if (ctx.scopeDigest !== record.scopeDigest) reasons.push("SCOPE_CHANGED");
  const maxAge = ctx.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  if (!Number.isSafeInteger(ctx.now) || ctx.now < record.updatedAt || ctx.now - record.updatedAt > maxAge) reasons.push("CHECKPOINT_STALE");
  if (record.lease !== null) {
    const view = ctx.leaseView;
    if (view == null || typeof view !== "object" || !Array.isArray(view.leases) || !Number.isSafeInteger(view.observedAt)) {
      reasons.push("LEASE_UNVERIFIED");
    } else {
      if (Math.abs(ctx.now - view.observedAt) > LEASE_VIEW_MAX_AGE_MS) reasons.push("LEASE_VIEW_STALE");
      const lease = view.leases.find((l) => l && l.leaseId === record.lease.leaseId);
      if (lease === undefined) reasons.push("LEASE_LOST");
      else {
        if (lease.workItem !== record.workItem || lease.branch !== record.branch) reasons.push("LEASE_LOST");
        if (!Number.isSafeInteger(lease.expiresAt) || lease.expiresAt - ctx.now < LEASE_MIN_REMAINING_MS) reasons.push("LEASE_EXPIRED");
      }
      if ((view.epoch ?? null) !== record.lease.epoch) reasons.push("LEASE_EPOCH_CHANGED");
    }
  }
  return { ok: reasons.length === 0, reasons: [...new Set(reasons)] };
}

function stepOf(record, stepId) {
  const step = record.steps.find((s) => s.id === stepId);
  if (step === undefined) fail("STEP_UNKNOWN", stepId);
  return step;
}
const replaceStep = (record, stepId, patch) => ({ ...record, steps: record.steps.map((s) => (s.id === stepId ? { ...s, ...patch } : s)) });

/**
 * Starts a step. Returns { action, record }:
 *  RUN    - the step is now IN_PROGRESS (the caller performs the side effect, then calls completeStep or failStep);
 *  SKIP   - the same step with the same key already completed: do not repeat the side effect.
 * Everything else throws, so a caller cannot proceed by accident.
 */
function beginStep(record, { stepId, key, now }) {
  if (!KEY.test(key ?? "")) fail("KEY_INVALID");
  const step = stepOf(record, stepId);
  const earlier = record.steps.slice(0, record.steps.indexOf(step));
  if (step.status === "DONE") {
    if (step.key !== key) fail("KEY_CONFLICT", stepId);
    return { action: "SKIP", record };
  }
  if (earlier.some((s) => s.status !== "DONE")) fail("STEP_ORDER", `an earlier step of ${stepId} is not done`);
  if (record.steps.some((s) => s.status === "IN_PROGRESS")) fail("STEP_IN_PROGRESS_UNKNOWN_OUTCOME", "a started step has no recorded outcome; reconcile it first");
  if (step.status === "FAILED" && NON_RETRYABLE.has(step.errorClass)) fail("NON_RETRYABLE_FAILURE", step.errorClass);
  if (step.attempts >= record.retryBudget) fail("RETRY_BUDGET_EXHAUSTED", stepId);
  const next = replaceStep(record, stepId, { status: "IN_PROGRESS", key, attempts: step.attempts + 1, startedAt: now, finishedAt: null, resultDigest: null, errorClass: null });
  return { action: "RUN", record: seal(next, now) };
}

function completeStep(record, { stepId, key, resultDigest, now }) {
  const step = stepOf(record, stepId);
  if (step.status !== "IN_PROGRESS" || step.key !== key) fail("STEP_NOT_IN_PROGRESS", stepId);
  if (resultDigest != null && !SHA64.test(resultDigest)) fail("RESULT_DIGEST_INVALID");
  return seal(replaceStep(record, stepId, { status: "DONE", finishedAt: now, resultDigest: resultDigest ?? null, errorClass: null }), now);
}

function failStep(record, { stepId, key, errorClass, now }) {
  const step = stepOf(record, stepId);
  if (step.status !== "IN_PROGRESS" || step.key !== key) fail("STEP_NOT_IN_PROGRESS", stepId);
  if (!/^[A-Z][A-Z0-9_]{2,47}$/.test(errorClass ?? "")) fail("ERROR_CLASS_INVALID");
  return seal(replaceStep(record, stepId, { status: "FAILED", finishedAt: now, errorClass }), now);
}

/**
 * Resolves a step that was left IN_PROGRESS (a crash, a kill, a lost connection). The caller states what actually happened:
 *  DONE            - the side effect is confirmed to have happened (evidence digest recommended);
 *  FAILED_NO_EFFECT - the side effect is confirmed NOT to have happened, so it may be tried again (attempts are kept);
 *  UNCERTAIN       - it cannot be told; the run stops (non-retryable) until a person decides.
 */
function reconcileStep(record, { stepId, outcome, resultDigest, now }) {
  const step = stepOf(record, stepId);
  if (step.status !== "IN_PROGRESS") fail("STEP_NOT_IN_PROGRESS", stepId);
  if (outcome === "DONE") return seal(replaceStep(record, stepId, { status: "DONE", finishedAt: now, resultDigest: resultDigest ?? null, errorClass: null }), now);
  if (outcome === "FAILED_NO_EFFECT") return seal(replaceStep(record, stepId, { status: "PENDING", finishedAt: now, errorClass: null }), now);
  if (outcome === "UNCERTAIN") return seal(replaceStep(record, stepId, { status: "FAILED", finishedAt: now, errorClass: "UNCERTAIN_EXTERNAL_CHANGE" }), now);
  return fail("OUTCOME_INVALID");
}

/** The next step that has to run, or null when the run is complete. */
function nextStep(record) {
  return record.steps.find((s) => s.status !== "DONE") ?? null;
}

/** Step ids that hold validation evidence about a specific head (a whole word between the allowed separators). */
const EVIDENCE_STEP = /(^|[-_])(ci|verify|validate|validation|test|tests|check|checks|audit|review|approval)(?=$|[-_])/;

/**
 * The holder of the run edited its own scope files or committed, so HEAD and the scope digest moved on purpose. This re-bases the record onto the
 * current HEAD, branch and scope digest and keeps the old values in `rebases`. It is refused while a step has an unknown outcome, and it is a separate,
 * explicit act: the resume gate itself never re-bases, so an agent that merely picks the record up (a handoff) is still refused when the world differs.
 */
function rebaseRun(record, { head, branch, scopeDigest, reason, now, headBoundSteps }) {
  if (!SHA40.test(head ?? "") || !SHA64.test(scopeDigest ?? "")) fail("REBASE_INVALID", "head or scope digest");
  if (typeof branch !== "string" || branch.length < 1 || branch.length > 200) fail("REBASE_INVALID", "branch");
  if (typeof reason !== "string" || reason.length < 3 || reason.length > 200) fail("REBASE_REASON_INVALID");
  if (record.steps.some((step) => step.status === "IN_PROGRESS")) fail("REBASE_WHILE_IN_PROGRESS", "reconcile the step first");
  if (record.rebases.length >= MAX_HANDOFFS) fail("REBASE_LIMIT");
  const namedHeadBoundSteps = headBoundSteps ?? [];
  if (!Array.isArray(namedHeadBoundSteps) || new Set(namedHeadBoundSteps).size !== namedHeadBoundSteps.length || namedHeadBoundSteps.some((stepId) => typeof stepId !== "string" || !record.steps.some((step) => step.id === stepId))) fail("HEAD_BOUND_STEPS_INVALID");
  // A completed validation step (CI, verify, test, audit, review ...) is evidence about the code it ran on. When the head or the scope moves,
  // that evidence no longer describes the new code, so the step goes back to PENDING and nextStep() returns it again. Steps that only did
  // something (implement, merge, release) are not evidence and stay done. Caller-named evidence is additive, so it cannot disable this safety net.
  const moved = head !== record.head || scopeDigest !== record.scopeDigest;
  const named = new Set(namedHeadBoundSteps);
  const isEvidence = (id) => named.has(id) || EVIDENCE_STEP.test(id);
  const invalidatedSteps = moved ? record.steps.filter((step) => step.status === "DONE" && isEvidence(step.id)).map((step) => step.id) : [];
  const steps = record.steps.map((step) => (invalidatedSteps.includes(step.id)
    ? { ...step, status: "PENDING", key: null, attempts: 0, startedAt: null, finishedAt: null, resultDigest: null, errorClass: null }
    : step));
  const entry = { at: now, reason, headBefore: record.head, headAfter: head, branchBefore: record.branch, branchAfter: branch, scopeDigestBefore: record.scopeDigest, revisionBefore: record.revision, ...(invalidatedSteps.length > 0 ? { invalidatedSteps } : {}) };
  return seal({ ...record, head, branch, scopeDigest, steps, rebases: [...record.rebases, entry] }, now);
}

/**
 * Handoff packet for another agent. It carries no secret and no authority: the receiver must pass verifyResume with its own view of HEAD,
 * scope and lease before doing anything. Recording the handoff seals a new revision so the history of who held the run is part of the record.
 */
function recordHandoff(record, { from, to, note, now }) {
  const label = /^[A-Za-z0-9._-]{1,48}$/;
  if (!label.test(from ?? "") || !label.test(to ?? "")) fail("HANDOFF_PARTY_INVALID");
  if (record.handoffs.length >= MAX_HANDOFFS) fail("HANDOFF_LIMIT");
  if (note != null && (typeof note !== "string" || note.length > 500)) fail("HANDOFF_NOTE_INVALID");
  const entry = { from, to, at: now, revisionBefore: record.revision, ...(note ? { note } : {}) };
  const sealed = seal({ ...record, handoffs: [...record.handoffs, entry] }, now);
  const next = nextStep(sealed);
  const packet = {
    kind: "NEXUS_HANDOFF_PACKET",
    schemaVersion: SCHEMA_VERSION,
    runId: sealed.runId,
    workItem: sealed.workItem,
    branch: sealed.branch,
    head: sealed.head,
    scopeDigest: sealed.scopeDigest,
    revision: sealed.revision,
    checksum: sealed.checksum,
    from,
    to,
    next: next === null ? null : { stepId: next.id, status: next.status, attempts: next.attempts },
    done: sealed.steps.filter((s) => s.status === "DONE").map((s) => s.id),
    rule: "Verify HEAD, scope, checkpoint age and lease before acting; an IN_PROGRESS step must be reconciled, never re-run.",
    // The run record itself is git-ignored, so the committed packet carries the sealed record: that is what lets an agent on another machine resume.
    record: sealed,
  };
  return { record: sealed, packet };
}

/**
 * Receiver side of a handoff. Validates the packet (shape, sealed record checksum, fields agree with the record) and decides what to do with the local copy.
 * It never overwrites a record that is not strictly older on the same lineage, and importing grants no authority: verifyResume still gates every step.
 * Returns { action: "WRITE" | "UNCHANGED", record }.
 */
function acceptPacket(packetText, local) {
  if (typeof packetText !== "string" || packetText.length > MAX_PACKET_BYTES) fail("PACKET_CORRUPT", "size");
  let packet;
  try { packet = JSON.parse(packetText); } catch { fail("PACKET_CORRUPT", "not JSON"); }
  if (packet === null || typeof packet !== "object" || packet.kind !== "NEXUS_HANDOFF_PACKET" || packet.schemaVersion !== SCHEMA_VERSION || packet.record == null) fail("PACKET_CORRUPT", "shape");
  const record = parseRecord(JSON.stringify(packet.record));
  for (const key of ["runId", "workItem", "branch", "head", "scopeDigest", "revision", "checksum"]) {
    if (packet[key] !== record[key]) fail("PACKET_MISMATCH", key);
  }
  if (record.handoffs.length === 0) fail("PACKET_MISMATCH", "no handoff entry");
  if (local == null) return { action: "WRITE", record };
  if (local.checksum === record.checksum) return { action: "UNCHANGED", record: local };
  if (local.runId !== record.runId || local.createdAt !== record.createdAt) fail("REVISION_CONFLICT", "different lineage");
  if (local.revision >= record.revision) fail("REVISION_CONFLICT", "local record is not older");
  return { action: "WRITE", record };
}

module.exports = {
  GUARDS, SCHEMA_VERSION, DEFAULT_RETRY_BUDGET, DEFAULT_MAX_AGE_MS, LEASE_VIEW_MAX_AGE_MS, NON_RETRYABLE,
  NexusError, canonical, sha256, checksumOf, scopeDigestOf, createRun, parseRecord, verifyResume,
  beginStep, completeStep, failStep, reconcileStep, nextStep, recordHandoff, acceptPacket, rebaseRun,
};
