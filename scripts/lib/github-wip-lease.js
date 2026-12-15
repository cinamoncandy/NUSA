"use strict";

const { createCipheriv, createDecipheriv, createHash, randomBytes } = require("node:crypto");

const STATE_BRANCH = "nusa-wip-lease-state";
const STATE_PATH = "state.json";
const BOOTSTRAP_MARKER_BRANCH = "nusa-wip-lease-bootstrap";
const STATE_SCHEMA_VERSION = 2;
const KEY_LOSS_RECOVERY_SCHEMA_VERSION = 3;
const LEASE_TTL_MS = 60 * 60 * 1000;
const MAX_ACTIVE_CLAIMS = 2;
const MAX_CAS_ATTEMPTS = 5;
const MAX_STATE_BYTES = 4 * 1024 * 1024;
const MAX_ENCRYPTED_TEXT_BYTES = Math.ceil(MAX_STATE_BYTES * 4 / 3) + 4_096;
const MAX_REQUEST_ENVELOPE_BYTES = 16 * 1024;
const MAX_RECEIPTS = 8_192;
const CLAIM_RECEIPT_LIMIT = 7_680;
const RECEIPT_RESERVED_SLOTS = MAX_RECEIPTS - CLAIM_RECEIPT_LIMIT;
const RECEIPT_WARNING_THRESHOLD = 7_000;
const REQUEST_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const REQUEST_MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const RECEIPT_COMPACTION_MIN_AGE_MS = REQUEST_MAX_AGE_MS + REQUEST_MAX_FUTURE_SKEW_MS;
const CANONICAL_OWNER = "cinamoncandy";
const ENCRYPTION_SECRET_NAME = "NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY";
const ENVELOPE_VERSION = 1;
const ENVELOPE_ALGORITHM = "AES-256-GCM";
const ENVELOPE_PURPOSES = new Set(["state", "request", "receipt"]);
const ENCRYPTION_CONTEXT = `NUSA GitHub WIP Lease v${ENVELOPE_VERSION}:${CANONICAL_OWNER}/NUSA:${STATE_BRANCH}:${STATE_PATH}`;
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
  return { schemaVersion: STATE_SCHEMA_VERSION, generation: 0, updatedAt: 0, activeLeases: [], receipts: [], compactedReceipts: 0 };
}

function keyLossRecoveryState({ previousStateSha, migrationId, epoch, migratedAt }) {
  if (!/^[a-f0-9]{40}$/.test(previousStateSha ?? "")
    || !/^[a-f0-9]{32}$/.test(migrationId ?? "")
    || !/^[a-f0-9]{32}$/.test(epoch ?? "")
    || !validTimestamp(migratedAt)) fail("KEY_LOSS_RECOVERY_METADATA_INVALID");
  return {
    schemaVersion: KEY_LOSS_RECOVERY_SCHEMA_VERSION,
    epoch,
    generation: 0,
    updatedAt: migratedAt,
    activeLeases: [],
    receipts: [],
    compactedReceipts: 0,
    recovery: { kind: "key-loss", previousStateSha, migrationId, migratedAt },
  };
}

function serializeState(state) {
  return `${JSON.stringify(state, null, 2)}\n`;
}

function parseEncryptionKey(raw) {
  if (typeof raw !== "string" || raw.trim() !== raw || !/^[A-Za-z0-9+/]{43}=$/.test(raw)) fail("ENCRYPTION_KEY_INVALID");
  const key = Buffer.from(raw, "base64");
  if (key.byteLength !== 32 || key.toString("base64") !== raw) fail("ENCRYPTION_KEY_INVALID");
  return key;
}

function decodeBase64(value, expectedLength) {
  if (typeof value !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) fail("ENCRYPTED_PAYLOAD_INVALID");
  const decoded = Buffer.from(value, "base64");
  if (decoded.toString("base64") !== value || (expectedLength !== undefined && decoded.byteLength !== expectedLength)) fail("ENCRYPTED_PAYLOAD_INVALID");
  return decoded;
}

function validateEnvelope(value, expectedPurpose) {
  if (!hasExactKeys(value, ["schemaVersion", "algorithm", "purpose", "nonce", "ciphertext", "tag"])
    || value.schemaVersion !== ENVELOPE_VERSION
    || value.algorithm !== ENVELOPE_ALGORITHM
    || !ENVELOPE_PURPOSES.has(value.purpose)
    || (expectedPurpose !== undefined && value.purpose !== expectedPurpose)) fail("ENCRYPTED_PAYLOAD_INVALID");
  decodeBase64(value.nonce, 12);
  const ciphertext = decodeBase64(value.ciphertext);
  decodeBase64(value.tag, 16);
  if (ciphertext.byteLength > MAX_STATE_BYTES) fail("ENCRYPTED_PAYLOAD_INVALID");
  return value;
}

function serializeEnvelope(envelope) {
  validateEnvelope(envelope);
  return `${JSON.stringify(envelope)}\n`;
}

function parseEnvelope(text, expectedPurpose) {
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > MAX_ENCRYPTED_TEXT_BYTES) fail("ENCRYPTED_PAYLOAD_INVALID");
  const canonicalText = text.endsWith("\n") ? text.slice(0, -1) : text;
  if (canonicalText.includes("\n")) fail("ENCRYPTED_PAYLOAD_INVALID");
  let value;
  try {
    value = JSON.parse(canonicalText);
  } catch {
    fail("ENCRYPTED_PAYLOAD_INVALID");
  }
  validateEnvelope(value, expectedPurpose);
  if (JSON.stringify(value) !== canonicalText) fail("ENCRYPTED_PAYLOAD_INVALID");
  return value;
}

function encryptText(plaintext, rawKey, purpose) {
  if (typeof plaintext !== "string" || Buffer.byteLength(plaintext, "utf8") > MAX_STATE_BYTES || !ENVELOPE_PURPOSES.has(purpose)) fail("ENCRYPTED_PAYLOAD_INVALID");
  const key = parseEncryptionKey(rawKey);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(`${ENCRYPTION_CONTEXT}:${purpose}`, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    schemaVersion: ENVELOPE_VERSION,
    algorithm: ENVELOPE_ALGORITHM,
    purpose,
    nonce: nonce.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
  };
}

function decryptText(text, rawKey, purpose) {
  const envelope = parseEnvelope(text, purpose);
  const key = parseEncryptionKey(rawKey);
  const decipher = createDecipheriv("aes-256-gcm", key, decodeBase64(envelope.nonce, 12), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(`${ENCRYPTION_CONTEXT}:${purpose}`, "utf8"));
  decipher.setAuthTag(decodeBase64(envelope.tag, 16));
  try {
    const plaintext = Buffer.concat([decipher.update(decodeBase64(envelope.ciphertext)), decipher.final()]);
    if (plaintext.byteLength > MAX_STATE_BYTES) fail("ENCRYPTED_PAYLOAD_INVALID");
    return plaintext.toString("utf8");
  } catch {
    fail("ENCRYPTED_PAYLOAD_INVALID");
  }
}

function encryptJson(value, rawKey, purpose) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    fail("ENCRYPTED_PAYLOAD_INVALID");
  }
  if (typeof text !== "string") fail("ENCRYPTED_PAYLOAD_INVALID");
  return serializeEnvelope(encryptText(text, rawKey, purpose));
}

function decryptJson(text, rawKey, purpose) {
  let value;
  try {
    value = JSON.parse(decryptText(text, rawKey, purpose));
  } catch {
    fail("ENCRYPTED_PAYLOAD_INVALID");
  }
  return value;
}

function serializeEncryptedState(state, rawKey) {
  validateState(state, Number.MAX_SAFE_INTEGER);
  return serializeEnvelope(encryptText(serializeState(state), rawKey, "state"));
}

function parseEncryptedState(text, now, rawKey) {
  return parseState(decryptText(text, rawKey, "state"), now);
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
  const schema2 = hasExactKeys(value, ["schemaVersion", "generation", "updatedAt", "activeLeases", "receipts", "compactedReceipts"]);
  const schema3 = hasExactKeys(value, ["schemaVersion", "epoch", "generation", "updatedAt", "activeLeases", "receipts", "compactedReceipts", "recovery"]);
  if ((!schema2 && !schema3)
    || (value.schemaVersion !== STATE_SCHEMA_VERSION && value.schemaVersion !== KEY_LOSS_RECOVERY_SCHEMA_VERSION)
    || (value.schemaVersion === STATE_SCHEMA_VERSION && !schema2)
    || (value.schemaVersion === KEY_LOSS_RECOVERY_SCHEMA_VERSION && !schema3)
    || !Number.isSafeInteger(value.generation) || value.generation < 0
    || !validTimestamp(value.updatedAt) || value.updatedAt > now || !Array.isArray(value.activeLeases) || value.activeLeases.length > 64
    || !Array.isArray(value.receipts) || value.receipts.length > MAX_RECEIPTS
    || !Number.isSafeInteger(value.compactedReceipts) || value.compactedReceipts < 0) fail("STATE_SCHEMA_INVALID");
  if (value.schemaVersion === KEY_LOSS_RECOVERY_SCHEMA_VERSION) {
    const recovery = value.recovery;
    if (!/^[a-f0-9]{32}$/.test(value.epoch ?? "")
      || !hasExactKeys(recovery, ["kind", "previousStateSha", "migrationId", "migratedAt"])
      || recovery.kind !== "key-loss"
      || !/^[a-f0-9]{40}$/.test(recovery.previousStateSha ?? "")
      || !/^[a-f0-9]{32}$/.test(recovery.migrationId ?? "")
      || !validTimestamp(recovery.migratedAt)
      || recovery.migratedAt > value.updatedAt) fail("STATE_RECOVERY_INVALID");
  }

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
  let previousRecordedAt = -1;
  for (const receipt of value.receipts) {
    if (!hasExactKeys(receipt, ["requestId", "requestHash", "operation", "leaseId", "result", "recordedAt"])) fail("STATE_RECEIPT_INVALID");
    if (typeof receipt.requestId !== "string" || !REQUEST_ID.test(receipt.requestId)
      || typeof receipt.requestHash !== "string" || !/^[a-f0-9]{64}$/.test(receipt.requestHash)
      || !["claim", "renew", "release"].includes(receipt.operation)
      || typeof receipt.leaseId !== "string" || !REQUEST_ID.test(receipt.leaseId)
      || (receipt.operation === "claim" && receipt.leaseId !== receipt.requestId)
      || !RECEIPT_RESULTS.has(receipt.result) || !validTimestamp(receipt.recordedAt) || receipt.recordedAt > value.updatedAt
      || receipt.recordedAt < previousRecordedAt
      || requestIds.has(receipt.requestId)) fail("STATE_RECEIPT_INVALID");
    previousRecordedAt = receipt.recordedAt;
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
    ...(state.schemaVersion === KEY_LOSS_RECOVERY_SCHEMA_VERSION ? {
      epoch: state.epoch,
      recoveredFromKeyLoss: true,
    } : {}),
    activeCount: activeLeases.length,
    maximumActiveClaims: MAX_ACTIVE_CLAIMS,
    receiptCount: state.receipts.length,
    receiptCapacity: MAX_RECEIPTS,
    claimReceiptLimit: CLAIM_RECEIPT_LIMIT,
    reservedRenewReleaseSlots: RECEIPT_RESERVED_SLOTS,
    receiptsCompacted: state.compactedReceipts,
    receiptCapacityWarning: state.receipts.length >= RECEIPT_WARNING_THRESHOLD,
    leases: activeLeases.map((lease) => ({ ...lease, conflictKeys: [...lease.conflictKeys] })),
    observedAt: now,
  };
}

function strictRequest(request) {
  if (!isRecord(request) || !["claim", "renew", "release"].includes(request.operation)) fail("REQUEST_INVALID");
  const required = request.operation === "claim"
    ? ["operation", "requestId", "issuedAt", "actor", "workItem", "branch", "conflictKeys"]
    : ["operation", "requestId", "issuedAt", "actor", "leaseId"];
  if (!hasExactKeys(request, required)) fail("REQUEST_INVALID");
  if (typeof request.requestId !== "string" || !REQUEST_ID.test(request.requestId)) fail("REQUEST_ID_INVALID");
  if (!validTimestamp(request.issuedAt)) fail("REQUEST_ISSUED_AT_INVALID");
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

function newRequestId() {
  return (randomBytes(8).readBigUInt64BE(0) + 1n).toString();
}

function prepareRequest(input, rawKey, requestId = newRequestId(), issuedAt = Date.now()) {
  if (!isRecord(input) || typeof input.operation !== "string") fail("REQUEST_INVALID");
  if (input.operation === "status") {
    if (!hasExactKeys(input, ["operation"])) fail("REQUEST_INVALID");
    return encryptJson({ operation: "status" }, rawKey, "request");
  }
  if (Object.hasOwn(input, "actor") || Object.hasOwn(input, "requestId") || Object.hasOwn(input, "issuedAt")) fail("REQUEST_INVALID");
  const request = { ...input, requestId, issuedAt, actor: CANONICAL_OWNER };
  strictRequest(request);
  const { actor, ...privateRequest } = request;
  return encryptJson(privateRequest, rawKey, "request");
}

function openRequest(encryptedRequest, rawKey, actor) {
  if (typeof encryptedRequest !== "string" || Buffer.byteLength(encryptedRequest, "utf8") > MAX_REQUEST_ENVELOPE_BYTES) fail("REQUEST_ENVELOPE_INVALID");
  const payload = decryptJson(encryptedRequest, rawKey, "request");
  if (!isRecord(payload) || typeof payload.operation !== "string") fail("REQUEST_INVALID");
  if (payload.operation === "status") {
    if (!hasExactKeys(payload, ["operation"])) fail("REQUEST_INVALID");
    return payload;
  }
  const request = { ...payload, actor };
  return strictRequest(request);
}

function addReceipt(receipts, receipt) {
  return [...receipts, receipt];
}

function requestHash(request) {
  const canonical = request.operation === "claim"
    ? { operation: request.operation, requestId: request.requestId, issuedAt: request.issuedAt, actor: request.actor, workItem: request.workItem, branch: request.branch, conflictKeys: [...request.conflictKeys].sort() }
    : { operation: request.operation, requestId: request.requestId, issuedAt: request.issuedAt, actor: request.actor, leaseId: request.leaseId };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function applyOperation(state, input, now, expectedOwner) {
  validateState(state, now);
  const request = strictRequest(input);
  if (request.actor !== expectedOwner) fail("OWNER_ONLY");
  if (typeof expectedOwner !== "string" || !/^[A-Za-z0-9-]{1,39}$/.test(expectedOwner)) fail("OWNER_INVALID");
  if (request.issuedAt > now + REQUEST_MAX_FUTURE_SKEW_MS) fail("REQUEST_ISSUED_AT_IN_FUTURE");
  if (now - request.issuedAt > REQUEST_MAX_AGE_MS) fail("REQUEST_EXPIRED");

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

  let retainedReceipts = state.receipts;
  let compactedReceipts = state.compactedReceipts;
  const receiptLimit = request.operation === "claim" ? CLAIM_RECEIPT_LIMIT : MAX_RECEIPTS;
  if (retainedReceipts.length >= receiptLimit) {
    const required = retainedReceipts.length - receiptLimit + 1;
    const compaction = compactExpiredReceipts(retainedReceipts, now, required);
    if (compaction.evicted < required) fail("RECEIPT_CAPACITY_REACHED");
    retainedReceipts = compaction.receipts;
    compactedReceipts += compaction.evicted;
    if (!Number.isSafeInteger(compactedReceipts)) fail("STATE_SCHEMA_INVALID");
  }

  let nextLeases = activeLeases;
  let result = "REFUSED_EXPIRED_OR_UNKNOWN";
  const leaseId = request.operation === "claim" ? request.requestId : request.leaseId;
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
    schemaVersion: state.schemaVersion,
    ...(state.schemaVersion === KEY_LOSS_RECOVERY_SCHEMA_VERSION ? { epoch: state.epoch } : {}),
    generation: state.generation + 1,
    updatedAt: now,
    activeLeases: nextLeases,
    receipts: addReceipt(retainedReceipts, receipt),
    compactedReceipts,
    ...(state.schemaVersion === KEY_LOSS_RECOVERY_SCHEMA_VERSION ? { recovery: state.recovery } : {}),
  };
  validateState(next, now);
  if (Buffer.byteLength(serializeState(next), "utf8") > MAX_STATE_BYTES) fail("STATE_TOO_LARGE_OR_INVALID");
  return { changed: true, state: next, receipt, replayed: false };
}

function compactExpiredReceipts(receipts, now, required) {
  if (!Number.isSafeInteger(required) || required < 0) fail("RECEIPT_COMPACTION_INVALID");
  if (required === 0) return { receipts, evicted: 0 };
  const cutoff = now - RECEIPT_COMPACTION_MIN_AGE_MS;
  const kept = [];
  let evicted = 0;
  for (const receipt of receipts) {
    if (evicted < required && receipt.recordedAt < cutoff) evicted += 1;
    else kept.push(receipt);
  }
  return { receipts: kept, evicted };
}

async function mutateWithCompareAndSwap(store, input, expectedOwner, { allowUninitialized = false } = {}) {
  const request = strictRequest(input);
  for (let attempt = 1; attempt <= MAX_CAS_ATTEMPTS; attempt += 1) {
    const snapshot = await store.read({ allowUninitialized });
    if (!snapshot || (snapshot.sha !== null && !SHA.test(snapshot.sha))) fail("STATE_REF_INVALID");
    const transition = applyOperation(snapshot.state, request, snapshot.serverNow, expectedOwner);
    if (!transition.changed) return { ...transition, attempts: attempt, serverNow: snapshot.serverNow };
    const committed = await store.compareAndSwap(snapshot.sha, snapshot.treeSha ?? null, transition.state);
    if (committed) return { ...transition, attempts: attempt, serverNow: snapshot.serverNow };
  }
  fail("STATE_CONTENTION_RETRY_LIMIT");
}

module.exports = {
  ENCRYPTION_SECRET_NAME,
  MAX_ENCRYPTED_TEXT_BYTES,
  MAX_REQUEST_ENVELOPE_BYTES,
  LEASE_TTL_MS,
  MAX_ACTIVE_CLAIMS,
  MAX_CAS_ATTEMPTS,
  MAX_RECEIPTS,
  CLAIM_RECEIPT_LIMIT,
  RECEIPT_RESERVED_SLOTS,
  RECEIPT_WARNING_THRESHOLD,
  REQUEST_MAX_AGE_MS,
  REQUEST_MAX_FUTURE_SKEW_MS,
  RECEIPT_COMPACTION_MIN_AGE_MS,
  MAX_STATE_BYTES,
  STATE_BRANCH,
  STATE_PATH,
  BOOTSTRAP_MARKER_BRANCH,
  STATE_SCHEMA_VERSION,
  KEY_LOSS_RECOVERY_SCHEMA_VERSION,
  applyOperation,
  compactExpiredReceipts,
  decryptJson,
  encryptJson,
  emptyState,
  keyLossRecoveryState,
  mutateWithCompareAndSwap,
  openRequest,
  parseEnvelope,
  parseEncryptedState,
  parseEncryptionKey,
  parseState,
  prepareRequest,
  serializeEncryptedState,
  serializeState,
  stateView,
  validateState,
};
