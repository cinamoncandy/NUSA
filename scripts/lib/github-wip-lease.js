"use strict";

const { createHash } = require("node:crypto");

const STATE_BRANCH = "nusa-wip-lease-state";
const STATE_PATH = "state.json";
const LEASE_TTL_MS = 60 * 60 * 1000;
const MAX_ACTIVE_CLAIMS = 2;
const MAX_CAS_ATTEMPTS = 5;
const MAX_STATE_BYTES = 4 * 1024 * 1024;
const MAX_RECEIPTS = 8_192;
const CANONICAL_OWNER = "cinamoncandy";
const SHA = /^[a-f0-9]{40}$/;
const REQUEST_ID = /^[1-9][0-9]{0,19}$/;
const WORK_ITEM = /^[A-Za-z0-9][A-Za-z0-9._#/-]{0,127}$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/;
const CONFLICT_KEY = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const RECEIPT_RESULTS = new Set([
  "CLAIMED",
  "RENEWED",
  "RELEASED",
  "REFUSED_DUPLICATE",
  "REFUSED_CONFLICT",
  "REFUSED_CAPACITY",
  "REFUSED_EXPIRED_OR_UNKNOWN",
]);

function fail(code) {
  throw new Error(code);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value, keys) {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value).sort();
  return actual.length === keys.length && actual.every((key, index) => key === [...keys].sort()[index]);
}

function validTimestamp(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function emptyState() {
  return { schemaVersion: 1, generation: 0, updatedAt: 0, activeLeases: [], receipts: [] };
}

function serializeState(state) {
  return `${JSON.stringify(state, null, 2)}\n`;
}

function validBranch(value) {
  return typeof value === "string"
    && BRANCH.test(value)
    && !value.includes("..")
    && !value.includes("//")
    && !value.endsWith("/")
    && !value.endsWith(".")
    && !value.includes("@{")
    && !["main", "master", "refs/heads/main", "refs/heads/master"].includes(value);
}

function normalizeConflictKeys(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 16) fail("CONFLICT_KEYS_INVALID");
  const keys = value.map((key) => {
    if (typeof key !== "string" || !CONFLICT_KEY.test(key) || key.includes("..")) fail("CONFLICT_KEYS_INVALID");
    return key;
  });
  const unique = [...new Set(keys)].sort();
  if (unique.length !== keys.length) fail("CONFLICT_KEYS_DUPLICATE");
  return unique;
}

function validateState(value, now) {
  if (!validTimestamp(now)) fail("TRUSTED_CLOCK_INVALID");
  if (!hasExactKeys(value, ["schemaVersion", "generation", "updatedAt", "activeLeases", "receipts"])) fail("STATE_SCHEMA_INVALID");
  if (value.schemaVersion !== 1 || !Number.isSafeInteger(value.generation) || value.generation < 0
    || !validTimestamp(value.updatedAt) || value.updatedAt > now || !Array.isArray(value.activeLeases) || value.activeLeases.length > 64
    || !Array.isArray(value.receipts) || value.receipts.length > MAX_RECEIPTS) fail("STATE_SCHEMA_INVALID");

  const leaseIds = new Set();
  const workItems = new Set();
  const branches = new Set();
  const conflictKeysSeen = new Set();
  let currentCount = 0;
  for (const lease of value.activeLeases) {
    if (!hasExactKeys(lease, ["leaseId", "workItem", "branch", "conflictKeys", "owner", "acquiredAt", "lastTouchedAt", "expiresAt"])) fail("STATE_LEASE_INVALID");
    if (typeof lease.leaseId !== "string" || !REQUEST_ID.test(lease.leaseId)
      || typeof lease.workItem !== "string" || !WORK_ITEM.test(lease.workItem)
      || !validBranch(lease.branch)
      || lease.owner !== CANONICAL_OWNER
      || !validTimestamp(lease.acquiredAt) || !validTimestamp(lease.lastTouchedAt) || !validTimestamp(lease.expiresAt)
      || lease.lastTouchedAt < lease.acquiredAt
      || lease.lastTouchedAt > value.updatedAt
      || lease.expiresAt - lease.lastTouchedAt !== LEASE_TTL_MS) fail("STATE_LEASE_INVALID");
    const keys = normalizeConflictKeys(lease.conflictKeys);
    if (keys.some((key, index) => key !== lease.conflictKeys[index])) fail("STATE_LEASE_INVALID");
    const normalizedWorkItem = lease.workItem.toLowerCase();
    const normalizedBranch = lease.branch.toLowerCase();
    if (leaseIds.has(lease.leaseId) || workItems.has(normalizedWorkItem) || branches.has(normalizedBranch)) fail("STATE_LEASE_DUPLICATE");
    if (lease.conflictKeys.some((key) => conflictKeysSeen.has(key))) fail("STATE_LEASE_CONFLICT");
    leaseIds.add(lease.leaseId);
    workItems.add(normalizedWorkItem);
    branches.add(normalizedBranch);
    for (const key of lease.conflictKeys) conflictKeysSeen.add(key);
    if (lease.expiresAt > now) currentCount += 1;
  }
  if (currentCount > MAX_ACTIVE_CLAIMS) fail("STATE_CAPACITY_EXCEEDED");

  const requestIds = new Set();
  for (const receipt of value.receipts) {
    if (!hasExactKeys(receipt, ["requestId", "requestHash", "operation", "leaseId", "result", "recordedAt"])) fail("STATE_RECEIPT_INVALID");
    if (typeof receipt.requestId !== "string" || !REQUEST_ID.test(receipt.requestId)
      || typeof receipt.requestHash !== "string" || !/^[a-f0-9]{64}$/.test(receipt.requestHash)
      || !["claim", "renew", "release"].includes(receipt.operation)
      || typeof receipt.leaseId !== "string" || !REQUEST_ID.test(receipt.leaseId)
      || (receipt.operation === "claim" && receipt.leaseId !== receipt.requestId)
      || !RECEIPT_RESULTS.has(receipt.result) || !validTimestamp(receipt.recordedAt) || receipt.recordedAt > value.updatedAt
      || requestIds.has(receipt.requestId)) fail("STATE_RECEIPT_INVALID");
    requestIds.add(receipt.requestId);
  }
  return value;
}

function parseState(text, now) {
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > MAX_STATE_BYTES) fail("STATE_TOO_LARGE_OR_INVALID");
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    fail("STATE_JSON_INVALID");
  }
  if (serializeState(value) !== text) fail("STATE_JSON_NONCANONICAL");
  return validateState(value, now);
}

function stateView(state, now) {
  validateState(state, now);
  const activeLeases = state.activeLeases.filter((lease) => lease.expiresAt > now);
  return {
    generation: state.generation,
    activeCount: activeLeases.length,
    maximumActiveClaims: MAX_ACTIVE_CLAIMS,
    leases: activeLeases.map((lease) => ({ ...lease, conflictKeys: [...lease.conflictKeys] })),
    observedAt: now,
  };
}

function strictRequest(request) {
  if (!isRecord(request) || !["claim", "renew", "release"].includes(request.operation)) fail("REQUEST_INVALID");
  const required = request.operation === "claim"
    ? ["operation", "requestId", "actor", "workItem", "branch", "conflictKeys"]
    : ["operation", "requestId", "actor", "leaseId"];
  if (!hasExactKeys(request, required)) fail("REQUEST_INVALID");
  if (typeof request.requestId !== "string" || !REQUEST_ID.test(request.requestId)) fail("REQUEST_ID_INVALID");
  if (typeof request.actor !== "string" || !/^[A-Za-z0-9-]{1,39}$/.test(request.actor)) fail("ACTOR_INVALID");
  if (request.operation === "claim") {
    if (typeof request.workItem !== "string" || !WORK_ITEM.test(request.workItem)) fail("WORK_ITEM_INVALID");
    if (!validBranch(request.branch)) fail("BRANCH_INVALID");
    normalizeConflictKeys(request.conflictKeys);
  } else if (typeof request.leaseId !== "string" || !REQUEST_ID.test(request.leaseId)) {
    fail("LEASE_ID_INVALID");
  }
  return request;
}

function addReceipt(receipts, receipt) {
  return [...receipts, receipt];
}

function requestHash(request) {
  const canonical = request.operation === "claim"
    ? { operation: request.operation, actor: request.actor, workItem: request.workItem, branch: request.branch, conflictKeys: [...request.conflictKeys].sort() }
    : { operation: request.operation, actor: request.actor, leaseId: request.leaseId };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function applyOperation(state, input, now, expectedOwner) {
  validateState(state, now);
  const request = strictRequest(input);
  if (request.actor !== expectedOwner) fail("OWNER_ONLY");
  if (typeof expectedOwner !== "string" || !/^[A-Za-z0-9-]{1,39}$/.test(expectedOwner)) fail("OWNER_INVALID");

  const activeLeases = state.activeLeases.filter((lease) => lease.expiresAt > now);
  const pruned = activeLeases.length !== state.activeLeases.length;
  const fingerprint = requestHash(request);
  const previous = state.receipts.find((receipt) => receipt.requestId === request.requestId);
  if (previous) {
    if (previous.operation !== request.operation
      || previous.requestHash !== fingerprint
      || (request.operation === "claim" && previous.leaseId !== request.requestId)
      || (request.operation !== "claim" && previous.leaseId !== request.leaseId)) fail("IDEMPOTENCY_KEY_REUSE");
    const next = pruned ? { ...state, generation: state.generation + 1, updatedAt: now, activeLeases } : state;
    return { changed: pruned, state: next, receipt: previous, replayed: true };
  }
  if (state.receipts.length >= MAX_RECEIPTS) fail("RECEIPT_CAPACITY_REACHED");

  let nextLeases = activeLeases;
  let result = "REFUSED_EXPIRED_OR_UNKNOWN";
  let leaseId = request.operation === "claim" ? request.requestId : request.leaseId;
  if (request.operation === "claim") {
    const normalizedWorkItem = request.workItem.toLowerCase();
    const normalizedBranch = request.branch.toLowerCase();
    const duplicate = activeLeases.some((lease) => lease.workItem.toLowerCase() === normalizedWorkItem
      || lease.branch.toLowerCase() === normalizedBranch);
    if (duplicate) result = "REFUSED_DUPLICATE";
    else {
      const conflictKeys = normalizeConflictKeys(request.conflictKeys);
      const conflict = activeLeases.some((lease) => lease.conflictKeys.some((key) => conflictKeys.includes(key)));
      if (conflict) result = "REFUSED_CONFLICT";
      else if (activeLeases.length >= MAX_ACTIVE_CLAIMS) result = "REFUSED_CAPACITY";
      else {
        result = "CLAIMED";
        nextLeases = [...activeLeases, {
          leaseId,
          workItem: request.workItem,
          branch: request.branch,
          conflictKeys,
          owner: request.actor,
          acquiredAt: now,
          lastTouchedAt: now,
          expiresAt: now + LEASE_TTL_MS,
        }];
      }
    }
  } else {
    const index = activeLeases.findIndex((lease) => lease.leaseId === request.leaseId);
    if (index >= 0 && request.operation === "renew") {
      result = "RENEWED";
      nextLeases = activeLeases.map((lease, i) => i === index
        ? { ...lease, lastTouchedAt: now, expiresAt: now + LEASE_TTL_MS }
        : lease);
    } else if (index >= 0 && request.operation === "release") {
      result = "RELEASED";
      nextLeases = activeLeases.filter((lease) => lease.leaseId !== request.leaseId);
    }
  }

  const receipt = { requestId: request.requestId, requestHash: fingerprint, operation: request.operation, leaseId, result, recordedAt: now };
  const next = {
    schemaVersion: 1,
    generation: state.generation + 1,
    updatedAt: now,
    activeLeases: nextLeases,
    receipts: addReceipt(state.receipts, receipt),
  };
  validateState(next, now);
  if (Buffer.byteLength(serializeState(next), "utf8") > MAX_STATE_BYTES) fail("STATE_TOO_LARGE_OR_INVALID");
  return { changed: true, state: next, receipt, replayed: false };
}

async function mutateWithCompareAndSwap(store, input, expectedOwner) {
  const request = strictRequest(input);
  for (let attempt = 1; attempt <= MAX_CAS_ATTEMPTS; attempt += 1) {
    const snapshot = await store.read();
    if (!snapshot || (snapshot.sha !== null && !SHA.test(snapshot.sha))) fail("STATE_REF_INVALID");
    const transition = applyOperation(snapshot.state, request, snapshot.serverNow, expectedOwner);
    if (!transition.changed) return { ...transition, attempts: attempt, serverNow: snapshot.serverNow };
    const committed = await store.compareAndSwap(snapshot.sha, snapshot.treeSha ?? null, transition.state);
    if (committed) return { ...transition, attempts: attempt, serverNow: snapshot.serverNow };
  }
  fail("STATE_CONTENTION_RETRY_LIMIT");
}

module.exports = {
  LEASE_TTL_MS,
  MAX_ACTIVE_CLAIMS,
  MAX_CAS_ATTEMPTS,
  MAX_RECEIPTS,
  MAX_STATE_BYTES,
  STATE_BRANCH,
  STATE_PATH,
  applyOperation,
  emptyState,
  mutateWithCompareAndSwap,
  parseState,
  serializeState,
  stateView,
  validateState,
};
