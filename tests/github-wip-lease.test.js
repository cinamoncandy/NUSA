"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const {
  BOOTSTRAP_MARKER_BRANCH,
  CLAIM_RECEIPT_LIMIT,
  ENCRYPTION_SECRET_NAME,
  LEASE_TTL_MS,
  MAX_ACTIVE_CLAIMS,
  MAX_ENCRYPTED_TEXT_BYTES,
  MAX_RECEIPTS,
  REQUEST_MAX_AGE_MS,
  REQUEST_MAX_FUTURE_SKEW_MS,
  RECEIPT_COMPACTION_MIN_AGE_MS,
  RECEIPT_RESERVED_SLOTS,
  RECEIPT_WARNING_THRESHOLD,
  STATE_BRANCH,
  STATE_PATH,
  STATE_SCHEMA_VERSION,
  applyOperation,
  decryptJson,
  encryptJson,
  emptyState,
  mutateWithCompareAndSwap,
  openRequest,
  parseEncryptedState,
  parseEncryptionKey,
  parseState,
  prepareRequest: prepareRequestImpl,
  serializeEncryptedState,
  serializeState,
  stateView,
  validateState,
} = require("../scripts/lib/github-wip-lease");
const { assertInvocation, makeGithubStore, parseServerTime, readRequestEnvelopeFromEvent, run } = require("../scripts/github-wip-lease");

const OWNER = "cinamoncandy";
const BASE_TIME = Date.UTC(2026, 11, 8, 12, 0, 0);
const fakeAuthValue = "fake-token-for-test-only-123456";
const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

function prepareRequest(input, key, requestId, issuedAt = BASE_TIME) {
  return prepareRequestImpl(input, key, requestId, issuedAt);
}

function claim(requestId, workItem, branch, conflictKeys = [`task:${workItem}`]) {
  return { operation: "claim", requestId: String(requestId), issuedAt: BASE_TIME, actor: OWNER, workItem, branch, conflictKeys };
}

function terminalReceipts(count, leaseIdFor = (index) => String(index + 1), recordedAt = BASE_TIME) {
  return Array.from({ length: count }, (_, index) => ({
    requestId: String(index + 1),
    requestHash: "a".repeat(64),
    operation: "release",
    leaseId: leaseIdFor(index),
    result: "REFUSED_EXPIRED_OR_UNKNOWN",
    recordedAt,
  }));
}

function oldTerminalReceipts(count, leaseIdFor = (index) => String(index + 1)) {
  const olderThanSevenDays = BASE_TIME - 8 * 24 * 60 * 60 * 1000;
  return terminalReceipts(count, leaseIdFor, olderThanSevenDays);
}

function capacityState(receipts) {
  const state = emptyState();
  state.updatedAt = BASE_TIME;
  state.activeLeases = [{
    leaseId: "90000",
    workItem: "WO-OPS-CAPACITY",
    branch: "codex/capacity",
    conflictKeys: ["task:capacity"],
    owner: OWNER,
    acquiredAt: BASE_TIME,
    lastTouchedAt: BASE_TIME,
    expiresAt: BASE_TIME + LEASE_TTL_MS,
  }];
  state.receipts = receipts;
  return state;
}

function memoryStore(initial = emptyState(), now = BASE_TIME) {
  let state = structuredClone(initial);
  let sha = "a".repeat(40);
  return {
    async read() {
      await new Promise((resolve) => setImmediate(resolve));
      return { sha, treeSha: "b".repeat(40), state: structuredClone(state), serverNow: now };
    },
    async compareAndSwap(expectedSha, _treeSha, nextState) {
      await new Promise((resolve) => setImmediate(resolve));
      if (expectedSha !== sha) return false;
      state = structuredClone(nextState);
      sha = (Number.parseInt(sha.slice(0, 2), 16) + 1).toString(16).padStart(2, "0") + sha.slice(2);
      return true;
    },
    snapshot() { return structuredClone(state); },
  };
}

test("fixed policy is two active claims with a one-hour lease", () => {
  assert.equal(MAX_ACTIVE_CLAIMS, 2);
  assert.equal(LEASE_TTL_MS, 3_600_000);
});

test("AES-256-GCM envelope authenticates purpose, key, and ciphertext", () => {
  const privateValue = { workItem: "WO-PRIVATE-SENTINEL", conflictKeys: ["path:private-sentinel"] };
  const envelope = encryptJson(privateValue, TEST_ENCRYPTION_KEY, "request");
  assert.equal(decryptJson(envelope, TEST_ENCRYPTION_KEY, "request").workItem, privateValue.workItem);
  assert.doesNotMatch(envelope, /WO-PRIVATE-SENTINEL|private-sentinel/);
  assert.throws(() => decryptJson(envelope, Buffer.alloc(32, 8).toString("base64"), "request"), /ENCRYPTED_PAYLOAD_INVALID/);
  assert.throws(() => decryptJson(envelope, TEST_ENCRYPTION_KEY, "receipt"), /ENCRYPTED_PAYLOAD_INVALID/);
  const parsed = JSON.parse(envelope);
  parsed.tag = Buffer.alloc(16, 0).toString("base64");
  assert.throws(() => decryptJson(`${JSON.stringify(parsed)}\n`, TEST_ENCRYPTION_KEY, "request"), /ENCRYPTED_PAYLOAD_INVALID/);
  assert.throws(() => parseEncryptionKey("not-a-key"), /ENCRYPTION_KEY_INVALID/);
});

test("encrypted state round-trips while plaintext WIP details stay absent", () => {
  const state = applyOperation(emptyState(), claim(98101, "WO-PRIVATE-STATE-SENTINEL", "codex/private-sentinel", ["path:private-state"]), BASE_TIME, OWNER).state;
  const encrypted = serializeEncryptedState(state, TEST_ENCRYPTION_KEY);
  assert.ok(Buffer.byteLength(encrypted, "utf8") <= MAX_ENCRYPTED_TEXT_BYTES);
  assert.doesNotMatch(encrypted, /WO-PRIVATE-STATE-SENTINEL|codex\/private-sentinel|path:private-state|CLAIMED/);
  assert.deepEqual(parseEncryptedState(encrypted, BASE_TIME, TEST_ENCRYPTION_KEY), state);
  assert.throws(() => parseEncryptedState(encrypted, BASE_TIME, Buffer.alloc(32, 8).toString("base64")), /ENCRYPTED_PAYLOAD_INVALID/);
});

test("request preparation encrypts work details and binds the owner only at execution", () => {
  const envelope = prepareRequest({
    operation: "claim",
    workItem: "WO-PRIVATE-REQUEST-SENTINEL",
    branch: "codex/private-request",
    conflictKeys: ["path:private-request"],
  }, TEST_ENCRYPTION_KEY);
  assert.doesNotMatch(envelope, /WO-PRIVATE-REQUEST-SENTINEL|codex\/private-request|path:private-request/);
  const request = openRequest(envelope, TEST_ENCRYPTION_KEY, OWNER);
  assert.equal(request.actor, OWNER);
  assert.match(request.requestId, /^[1-9][0-9]{0,19}$/);
  assert.equal(request.issuedAt, BASE_TIME);
  assert.equal(request.workItem, "WO-PRIVATE-REQUEST-SENTINEL");
  assert.throws(() => prepareRequest({ operation: "claim", actor: "spoofed", workItem: "WO-OPS-SPOOF", branch: "codex/spoof", conflictKeys: ["path:spoof"] }, TEST_ENCRYPTION_KEY), /REQUEST_INVALID/);
  assert.throws(() => prepareRequest({ operation: "claim", requestId: "123", workItem: "WO-OPS-SPOOF", branch: "codex/spoof", conflictKeys: ["path:spoof"] }, TEST_ENCRYPTION_KEY), /REQUEST_INVALID/);
  assert.throws(() => prepareRequest({ operation: "claim", issuedAt: BASE_TIME - 1, workItem: "WO-OPS-SPOOF", branch: "codex/spoof", conflictKeys: ["path:spoof"] }, TEST_ENCRYPTION_KEY), /REQUEST_INVALID/);
  assert.throws(() => openRequest(envelope, Buffer.alloc(32, 8).toString("base64"), OWNER), /ENCRYPTED_PAYLOAD_INVALID/);
  assert.throws(() => openRequest(`${envelope}x`, TEST_ENCRYPTION_KEY, OWNER), /ENCRYPTED_PAYLOAD_INVALID|REQUEST_ENVELOPE_INVALID/);
  const status = openRequest(prepareRequest({ operation: "status" }, TEST_ENCRYPTION_KEY), TEST_ENCRYPTION_KEY, OWNER);
  assert.deepEqual(status, { operation: "status" });
});

test("claim is idempotent for the same request ID and never extends its lease", () => {
  const first = applyOperation(emptyState(), claim(1001, "WO-OPS-1", "codex/one"), BASE_TIME, OWNER);
  const replay = applyOperation(first.state, claim(1001, "WO-OPS-1", "codex/one"), BASE_TIME + 120_000, OWNER);
  assert.equal(first.receipt.result, "CLAIMED");
  assert.equal(replay.replayed, true);
  assert.equal(replay.changed, false);
  assert.equal(replay.state.activeLeases[0].expiresAt, BASE_TIME + LEASE_TTL_MS);
  assert.equal(replay.state.activeLeases.length, 1);
  assert.throws(() => applyOperation(first.state, claim(1001, "WO-OPS-CHANGED", "codex/changed"), BASE_TIME, OWNER), /IDEMPOTENCY_KEY_REUSE/);
});

test("same work item, branch, or conflict key is refused", () => {
  const first = applyOperation(emptyState(), claim(1002, "WO-OPS-2", "codex/two", ["path:lease"]), BASE_TIME, OWNER);
  assert.equal(applyOperation(first.state, claim(1003, "WO-OPS-2", "codex/other", ["path:other"]), BASE_TIME, OWNER).receipt.result, "REFUSED_DUPLICATE");
  assert.equal(applyOperation(first.state, claim(1004, "WO-OPS-3", "codex/two", ["path:other"]), BASE_TIME, OWNER).receipt.result, "REFUSED_DUPLICATE");
  assert.equal(applyOperation(first.state, claim(1005, "WO-OPS-4", "codex/four", ["path:lease"]), BASE_TIME, OWNER).receipt.result, "REFUSED_CONFLICT");
});

test("two-slot cap is enforced by the state transition", () => {
  let state = emptyState();
  state = applyOperation(state, claim(1101, "WO-OPS-11", "codex/eleven"), BASE_TIME, OWNER).state;
  state = applyOperation(state, claim(1102, "WO-OPS-12", "codex/twelve"), BASE_TIME, OWNER).state;
  const refused = applyOperation(state, claim(1103, "WO-OPS-13", "codex/thirteen"), BASE_TIME, OWNER);
  assert.equal(refused.receipt.result, "REFUSED_CAPACITY");
  assert.equal(refused.state.activeLeases.length, 2);
});

test("expired lease is omitted, pruned on mutation, and cannot be renewed or released", () => {
  const first = applyOperation(emptyState(), claim(1201, "WO-OPS-21", "codex/twenty-one"), BASE_TIME, OWNER);
  const now = BASE_TIME + LEASE_TTL_MS;
  assert.equal(stateView(first.state, now).activeCount, 0);
  const renewed = applyOperation(first.state, {
    operation: "renew", requestId: "1202", issuedAt: BASE_TIME, actor: OWNER, leaseId: "1201",
  }, now, OWNER);
  assert.equal(renewed.receipt.result, "REFUSED_EXPIRED_OR_UNKNOWN");
  assert.equal(renewed.state.activeLeases.length, 0);
  const released = applyOperation(first.state, {
    operation: "release", requestId: "1203", issuedAt: BASE_TIME, actor: OWNER, leaseId: "1201",
  }, now, OWNER);
  assert.equal(released.receipt.result, "REFUSED_EXPIRED_OR_UNKNOWN");
  assert.equal(released.state.activeLeases.length, 0);
});

test("renew retry is idempotent and only one hour from the trusted renewal time", () => {
  const first = applyOperation(emptyState(), claim(1301, "WO-OPS-31", "codex/thirty-one"), BASE_TIME, OWNER);
  const renewed = applyOperation(first.state, {
    operation: "renew", requestId: "1302", issuedAt: BASE_TIME, actor: OWNER, leaseId: "1301",
  }, BASE_TIME + 500_000, OWNER);
  const replay = applyOperation(renewed.state, {
    operation: "renew", requestId: "1302", issuedAt: BASE_TIME, actor: OWNER, leaseId: "1301",
  }, BASE_TIME + 900_000, OWNER);
  assert.equal(renewed.receipt.result, "RENEWED");
  assert.equal(replay.replayed, true);
  assert.equal(replay.state.activeLeases[0].expiresAt, BASE_TIME + 500_000 + LEASE_TTL_MS);
});

test("competing claims for the final slot cannot both win", async () => {
  const store = memoryStore();
  const results = await Promise.all([
    mutateWithCompareAndSwap(store, claim(1401, "WO-OPS-41", "codex/forty-one"), OWNER),
    mutateWithCompareAndSwap(store, claim(1402, "WO-OPS-42", "codex/forty-two"), OWNER),
    mutateWithCompareAndSwap(store, claim(1403, "WO-OPS-43", "codex/forty-three"), OWNER),
  ]);
  assert.equal(results.filter((item) => item.receipt.result === "CLAIMED").length, 2);
  assert.equal(results.filter((item) => item.receipt.result === "REFUSED_CAPACITY").length, 1);
  assert.equal(store.snapshot().activeLeases.length, 2);
});

test("compare-and-swap contention stops after the fixed retry budget", async () => {
  const store = {
    reads: 0,
    writes: 0,
    async read() {
      this.reads += 1;
      return { sha: "a".repeat(40), treeSha: "b".repeat(40), state: emptyState(), serverNow: BASE_TIME };
    },
    async compareAndSwap() {
      this.writes += 1;
      return false;
    },
  };
  await assert.rejects(mutateWithCompareAndSwap(store, claim(1451, "WO-OPS-45", "codex/forty-five"), OWNER), /STATE_CONTENTION_RETRY_LIMIT/);
  assert.equal(store.reads, 5);
  assert.equal(store.writes, 5);
});

test("state schema rejects extra fields, invalid timestamps, and more than the cap", () => {
  const extra = { ...emptyState(), surprise: true };
  assert.throws(() => validateState(extra, BASE_TIME), /STATE_SCHEMA_INVALID/);
  assert.throws(() => validateState({ ...emptyState(), updatedAt: BASE_TIME + 1 }, BASE_TIME), /STATE_SCHEMA_INVALID/);
  assert.throws(() => parseState("{\"schemaVersion\":1,}", BASE_TIME), /STATE_JSON_INVALID/);
  const duplicateKeyState = serializeState(emptyState()).replace('"schemaVersion": 2,', '"schemaVersion": 2,\n  "schemaVersion": 2,');
  assert.throws(() => parseState(duplicateKeyState, BASE_TIME), /STATE_JSON_NONCANONICAL/);
  const overCap = emptyState();
  overCap.updatedAt = BASE_TIME;
  for (let i = 1; i <= 3; i += 1) {
    overCap.activeLeases.push({ leaseId: String(i), workItem: `WO-OPS-${i}`, branch: `codex/${i}`, conflictKeys: [`task:${i}`], owner: OWNER, acquiredAt: BASE_TIME, lastTouchedAt: BASE_TIME, expiresAt: BASE_TIME + LEASE_TTL_MS });
  }
  assert.throws(() => validateState(overCap, BASE_TIME), /STATE_CAPACITY_EXCEEDED/);
  const futureLease = applyOperation(emptyState(), claim(1551, "WO-OPS-55", "codex/fifty-five"), BASE_TIME + 1_000, OWNER).state;
  futureLease.updatedAt = BASE_TIME;
  assert.throws(() => validateState(futureLease, BASE_TIME + 1_000), /STATE_LEASE_INVALID/);
  const wrongOwner = applyOperation(emptyState(), claim(1552, "WO-OPS-56", "codex/fifty-six"), BASE_TIME, OWNER).state;
  wrongOwner.activeLeases[0].owner = "someone-else";
  assert.throws(() => validateState(wrongOwner, BASE_TIME), /STATE_LEASE_INVALID/);
});

test("claims never borrow the receipt slots reserved for renew and release", () => {
  const state = capacityState(terminalReceipts(CLAIM_RECEIPT_LIMIT));
  assert.equal(RECEIPT_RESERVED_SLOTS, MAX_RECEIPTS - CLAIM_RECEIPT_LIMIT);
  assert.throws(() => applyOperation(state, claim(90001, "WO-OPS-NEW", "codex/new", ["task:new"]), BASE_TIME, OWNER), /RECEIPT_CAPACITY_REACHED/);
  const renewed = applyOperation(state, { operation: "renew", requestId: "90002", issuedAt: BASE_TIME, actor: OWNER, leaseId: "90000" }, BASE_TIME, OWNER);
  assert.equal(renewed.receipt.result, "RENEWED");
  assert.equal(renewed.state.receipts.length, CLAIM_RECEIPT_LIMIT + 1);
  assert.equal(renewed.state.compactedReceipts, 0);
  const released = applyOperation(renewed.state, { operation: "release", requestId: "90003", issuedAt: BASE_TIME, actor: OWNER, leaseId: "90000" }, BASE_TIME + 1, OWNER);
  assert.equal(released.receipt.result, "RELEASED");
  assert.equal(released.state.activeLeases.length, 0);
});

test("claim at the reserve boundary reclaims only receipts past the replay window", () => {
  const claimBoundary = capacityState(oldTerminalReceipts(CLAIM_RECEIPT_LIMIT));
  assert.equal(RECEIPT_RESERVED_SLOTS, MAX_RECEIPTS - CLAIM_RECEIPT_LIMIT);
  const claimed = applyOperation(claimBoundary, claim(90004, "WO-OPS-BOUNDARY", "codex/boundary", ["task:boundary"]), BASE_TIME, OWNER);
  assert.equal(claimed.receipt.result, "CLAIMED");
  assert.equal(claimed.state.compactedReceipts, 1);
  assert.equal(claimed.state.receipts.length, CLAIM_RECEIPT_LIMIT);
  assert.equal(claimed.state.receipts[0].requestId, "2");
  assert.equal(claimed.state.receipts.at(-1).requestId, "90004");
  assert.equal(MAX_RECEIPTS - claimed.state.receipts.length, RECEIPT_RESERVED_SLOTS);
});

test("renew and release reclaim receipts only after the maximum request replay window", () => {
  const hardCap = capacityState(oldTerminalReceipts(MAX_RECEIPTS));
  const renewed = applyOperation(hardCap, { operation: "renew", requestId: "90002", issuedAt: BASE_TIME, actor: OWNER, leaseId: "90000" }, BASE_TIME, OWNER);
  assert.equal(renewed.receipt.result, "RENEWED");
  assert.equal(renewed.state.receipts.length, MAX_RECEIPTS);
  assert.equal(renewed.state.compactedReceipts, 1);
  const released = applyOperation(renewed.state, { operation: "release", requestId: "90003", issuedAt: BASE_TIME + 1, actor: OWNER, leaseId: "90000" }, BASE_TIME + 1, OWNER);
  assert.equal(released.receipt.result, "RELEASED");
  assert.equal(released.state.receipts.length, MAX_RECEIPTS);
  assert.equal(released.state.compactedReceipts, 2);
});

test("hard-cap mutation fails closed while receipts are still inside the replay window", () => {
  const state = capacityState(terminalReceipts(MAX_RECEIPTS, () => "90000"));
  assert.throws(() => applyOperation(state, { operation: "renew", requestId: "90002", issuedAt: BASE_TIME, actor: OWNER, leaseId: "90000" }, BASE_TIME, OWNER), /RECEIPT_CAPACITY_REACHED/);
  assert.throws(() => applyOperation(state, { operation: "release", requestId: "90003", issuedAt: BASE_TIME, actor: OWNER, leaseId: "90000" }, BASE_TIME, OWNER), /RECEIPT_CAPACITY_REACHED/);
});

test("expired encrypted request cannot be replayed after its receipt is compacted", () => {
  const staleIssuedAt = BASE_TIME - RECEIPT_COMPACTION_MIN_AGE_MS - 1;
  const original = { operation: "renew", requestId: "90500", issuedAt: staleIssuedAt, actor: OWNER, leaseId: "90000" };
  const state = capacityState(oldTerminalReceipts(CLAIM_RECEIPT_LIMIT));
  state.receipts[0] = { ...state.receipts[0], requestId: "90500", operation: "renew", leaseId: "90000" };
  const current = applyOperation(state, claim(90501, "WO-OPS-CURRENT", "codex/current"), BASE_TIME, OWNER);
  assert.equal(current.state.receipts.some((receipt) => receipt.requestId === "90500"), false);
  assert.throws(() => applyOperation(current.state, original, BASE_TIME, OWNER), /REQUEST_EXPIRED/);
  assert.equal(current.state.activeLeases.some((lease) => lease.leaseId === "90000"), true);
  assert.equal(current.state.activeLeases.some((lease) => lease.leaseId === "90501"), true);
});

test("request timestamp bounds reject future and stale envelopes", () => {
  const future = { ...claim(90510, "WO-OPS-FUTURE", "codex/future"), issuedAt: BASE_TIME + REQUEST_MAX_FUTURE_SKEW_MS + 1 };
  assert.throws(() => applyOperation(emptyState(), future, BASE_TIME, OWNER), /REQUEST_ISSUED_AT_IN_FUTURE/);
  const stale = { ...claim(90511, "WO-OPS-STALE", "codex/stale"), issuedAt: BASE_TIME - REQUEST_MAX_AGE_MS - 1 };
  assert.throws(() => applyOperation(emptyState(), stale, BASE_TIME, OWNER), /REQUEST_EXPIRED/);
});

test("receipt retention exceeds every still-valid request envelope", () => {
  assert.equal(RECEIPT_COMPACTION_MIN_AGE_MS, REQUEST_MAX_AGE_MS + REQUEST_MAX_FUTURE_SKEW_MS);
  const request = claim(90512, "WO-OPS-REPLAY-WINDOW", "codex/replay-window");
  const first = applyOperation(emptyState(), request, BASE_TIME, OWNER);
  const replay = applyOperation(first.state, request, BASE_TIME + REQUEST_MAX_AGE_MS, OWNER);
  assert.equal(replay.replayed, true);
  assert.throws(() => applyOperation(first.state, request, BASE_TIME + RECEIPT_COMPACTION_MIN_AGE_MS + 1, OWNER), /REQUEST_EXPIRED/);
});

test("receipt compaction waits one millisecond beyond the latest allowed request expiry", () => {
  const exactBoundary = capacityState(terminalReceipts(CLAIM_RECEIPT_LIMIT, undefined, BASE_TIME - RECEIPT_COMPACTION_MIN_AGE_MS));
  assert.throws(
    () => applyOperation(exactBoundary, claim(90513, "WO-OPS-BOUNDARY-EXACT", "codex/boundary-exact"), BASE_TIME, OWNER),
    /RECEIPT_CAPACITY_REACHED/,
  );
  const afterExpiry = applyOperation(exactBoundary, claim(90514, "WO-OPS-BOUNDARY-PAST", "codex/boundary-past"), BASE_TIME + 1, OWNER);
  assert.equal(afterExpiry.receipt.result, "CLAIMED");
  assert.equal(afterExpiry.state.compactedReceipts, 1);
});

test("state schema keeps the compaction compatibility counter and non-decreasing receipt time", () => {
  const state = applyOperation(emptyState(), claim(90501, "WO-OPS-SCHEMA", "codex/schema"), BASE_TIME, OWNER).state;
  assert.equal(state.schemaVersion, STATE_SCHEMA_VERSION);
  assert.equal(state.compactedReceipts, 0);
  const { compactedReceipts, ...withoutCounter } = state;
  assert.throws(() => validateState(withoutCounter, BASE_TIME), /STATE_SCHEMA_INVALID/);
  assert.throws(() => validateState({ ...state, compactedReceipts: -1 }, BASE_TIME), /STATE_SCHEMA_INVALID/);
  const outOfOrder = structuredClone(state);
  outOfOrder.receipts = [
    { ...state.receipts[0], requestId: "90502", recordedAt: BASE_TIME },
    { ...state.receipts[0], requestId: "90503", recordedAt: BASE_TIME - 1 },
  ];
  assert.throws(() => validateState(outOfOrder, BASE_TIME), /STATE_RECEIPT_INVALID/);
});

test("status warns before receipt capacity and reports the exact count", () => {
  const state = emptyState();
  state.updatedAt = BASE_TIME;
  state.receipts = Array.from({ length: RECEIPT_WARNING_THRESHOLD - 1 }, (_, index) => ({
    requestId: String(index + 1),
    requestHash: "a".repeat(64),
    operation: "release",
    leaseId: String(index + 1),
    result: "REFUSED_EXPIRED_OR_UNKNOWN",
    recordedAt: BASE_TIME,
  }));
  assert.deepEqual(stateView(state, BASE_TIME), {
    generation: 0,
    activeCount: 0,
    maximumActiveClaims: MAX_ACTIVE_CLAIMS,
    receiptCount: RECEIPT_WARNING_THRESHOLD - 1,
    receiptCapacity: MAX_RECEIPTS,
    claimReceiptLimit: CLAIM_RECEIPT_LIMIT,
    reservedRenewReleaseSlots: RECEIPT_RESERVED_SLOTS,
    receiptsCompacted: 0,
    receiptCapacityWarning: false,
    leases: [],
    observedAt: BASE_TIME,
  });
  state.receipts.push({
    requestId: String(RECEIPT_WARNING_THRESHOLD),
    requestHash: "a".repeat(64),
    operation: "release",
    leaseId: String(RECEIPT_WARNING_THRESHOLD),
    result: "REFUSED_EXPIRED_OR_UNKNOWN",
    recordedAt: BASE_TIME,
  });
  assert.equal(stateView(state, BASE_TIME).receiptCapacityWarning, true);
});

test("invalid owner, branch, request ID, and conflict data fail before admission", () => {
  assert.throws(() => applyOperation(emptyState(), { ...claim(1501, "WO-OPS-51", "codex/fifty-one"), actor: "someone-else" }, BASE_TIME, OWNER), /OWNER_ONLY/);
  assert.throws(() => applyOperation(emptyState(), claim("../x", "WO-OPS-52", "codex/fifty-two"), BASE_TIME, OWNER), /REQUEST_ID_INVALID/);
  assert.throws(() => applyOperation(emptyState(), claim(1502, "WO-OPS-53", "main"), BASE_TIME, OWNER), /BRANCH_INVALID/);
  assert.throws(() => applyOperation(emptyState(), claim(1503, "WO-OPS-54", "codex/fifty-four", ["bad key"]), BASE_TIME, OWNER), /CONFLICT_KEYS_INVALID/);
});

test("workflow invocation and mutation gate fail closed outside the owner, repository, or main ref", async () => {
  const valid = {
    GITHUB_REPOSITORY: "cinamoncandy/NUSA",
    GITHUB_REPOSITORY_OWNER: OWNER,
    GITHUB_ACTOR: OWNER,
    GITHUB_TRIGGERING_ACTOR: OWNER,
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ID: "1601",
    INPUT_REQUEST_ENVELOPE: prepareRequest({ operation: "status" }, TEST_ENCRYPTION_KEY),
    [ENCRYPTION_SECRET_NAME]: TEST_ENCRYPTION_KEY,
  };
  assert.doesNotThrow(() => assertInvocation(valid));
  assert.throws(() => assertInvocation({ ...valid, GITHUB_ACTOR: "other" }), /OWNER_ONLY/);
  assert.throws(() => assertInvocation({ ...valid, GITHUB_TRIGGERING_ACTOR: "other" }), /OWNER_ONLY/);
  assert.throws(() => assertInvocation({ ...valid, GITHUB_REPOSITORY: "other/NUSA" }), /REPOSITORY_NOT_ALLOWED/);
  assert.throws(() => assertInvocation({ ...valid, GITHUB_REF: "refs/heads/topic" }), /MAIN_REF_REQUIRED/);
  assert.throws(() => assertInvocation({ ...valid, INPUT_REQUEST_ENVELOPE: "" }), /REQUEST_ENVELOPE_REQUIRED/);
  assert.throws(() => assertInvocation({ ...valid, [ENCRYPTION_SECRET_NAME]: "" }), /ENCRYPTION_KEY_INVALID/);
  const privateClaim = prepareRequest({ operation: "claim", workItem: "WO-OPS-PRIVATE", branch: "codex/private", conflictKeys: ["path:private"] }, TEST_ENCRYPTION_KEY);
  await assert.rejects(run({ ...valid, GITHUB_TOKEN: fakeAuthValue, INPUT_REQUEST_ENVELOPE: privateClaim, NUSA_GITHUB_WIP_LEASE_ENABLED: "false" }, async () => {
    throw new Error("network must not be called when mutations are disabled");
  }), /MUTATION_DISABLED/);
  await assert.rejects(run({ ...valid, GITHUB_TOKEN: fakeAuthValue, INPUT_REQUEST_ENVELOPE: privateClaim, NUSA_GITHUB_WIP_LEASE_ENABLED: "true", NUSA_GITHUB_WIP_LEASE_PREFLIGHT: "false" }, async () => {
    throw new Error("network must not be called before the activation preflight is recorded");
  }), /ACTIVATION_PREFLIGHT_REQUIRED/);
});

test("encrypted status request is read intact from the Actions event file with mutations disabled", async () => {
  const eventDirectory = mkdtempSync(path.join(os.tmpdir(), "nusa-wip-event-"));
  const eventPath = path.join(eventDirectory, "event.json");
  const encryptedRequest = prepareRequest({ operation: "status" }, TEST_ENCRYPTION_KEY);
  writeFileSync(eventPath, JSON.stringify({ inputs: { request_envelope: encryptedRequest } }), { mode: 0o600 });
  const calls = [];
  try {
    assert.equal(readRequestEnvelopeFromEvent(eventPath), encryptedRequest);
    const result = await run({
      GITHUB_REPOSITORY: "cinamoncandy/NUSA",
      GITHUB_REPOSITORY_OWNER: OWNER,
      GITHUB_ACTOR: OWNER,
      GITHUB_TRIGGERING_ACTOR: OWNER,
      GITHUB_REF: "refs/heads/main",
      GITHUB_RUN_ID: "1602",
      GITHUB_EVENT_PATH: eventPath,
      NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
      NUSA_GITHUB_WIP_LEASE_ENABLED: "false",
      NUSA_GITHUB_WIP_LEASE_PREFLIGHT: "false",
      GITHUB_TOKEN: fakeAuthValue,
    }, async (url, init) => {
      calls.push({ url: new URL(url), method: init.method });
      return new Response("{}", { status: 404, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
    });
    assert.equal(result.success, true);
    assert.ok(calls.length > 0);
    assert.ok(calls.every(({ method }) => method === "GET"));
    assert.doesNotMatch(result.envelope, /status|stateBranchInitialized|activeCount/);
    assert.deepEqual(decryptJson(result.envelope, TEST_ENCRYPTION_KEY, "receipt"), {
      operation: "status",
      stateBranchInitialized: false,
      generation: 0,
      activeCount: 0,
      maximumActiveClaims: MAX_ACTIVE_CLAIMS,
      receiptCount: 0,
      receiptCapacity: MAX_RECEIPTS,
      claimReceiptLimit: CLAIM_RECEIPT_LIMIT,
      reservedRenewReleaseSlots: RECEIPT_RESERVED_SLOTS,
      receiptsCompacted: 0,
      receiptCapacityWarning: false,
      leases: [],
      observedAt: BASE_TIME,
    });
  } finally {
    rmSync(eventDirectory, { recursive: true, force: true });
  }
});

test("Actions event request reader refuses malformed, missing, and oversized inputs", () => {
  const eventDirectory = mkdtempSync(path.join(os.tmpdir(), "nusa-wip-event-invalid-"));
  const eventPath = path.join(eventDirectory, "event.json");
  try {
    assert.throws(() => readRequestEnvelopeFromEvent(undefined), /EVENT_PATH_REQUIRED/);
    writeFileSync(eventPath, "{", { mode: 0o600 });
    assert.throws(() => readRequestEnvelopeFromEvent(eventPath), /WORKFLOW_EVENT_INVALID/);
    writeFileSync(eventPath, JSON.stringify({ inputs: {} }), { mode: 0o600 });
    assert.throws(() => readRequestEnvelopeFromEvent(eventPath), /REQUEST_ENVELOPE_REQUIRED/);
    writeFileSync(eventPath, JSON.stringify({ inputs: { request_envelope: "" } }), { mode: 0o600 });
    assert.throws(() => readRequestEnvelopeFromEvent(eventPath), /REQUEST_ENVELOPE_REQUIRED/);
    writeFileSync(eventPath, JSON.stringify({ inputs: { request_envelope: "x".repeat(64 * 1024 + 1) } }), { mode: 0o600 });
    assert.throws(() => readRequestEnvelopeFromEvent(eventPath), /REQUEST_ENVELOPE_REQUIRED/);
  } finally {
    rmSync(eventDirectory, { recursive: true, force: true });
  }
});

test("missing state ref refuses mutation unless the owner explicitly bootstraps a first claim", async () => {
  const valid = {
    GITHUB_REPOSITORY: "cinamoncandy/NUSA",
    GITHUB_REPOSITORY_OWNER: OWNER,
    GITHUB_ACTOR: OWNER,
    GITHUB_TRIGGERING_ACTOR: OWNER,
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ID: "1610",
    NUSA_GITHUB_WIP_LEASE_ENABLED: "true",
    NUSA_GITHUB_WIP_LEASE_PREFLIGHT: "true",
    NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    GITHUB_TOKEN: fakeAuthValue,
  };
  const claimEnvelope = prepareRequest({
    operation: "claim", workItem: "WO-OPS-BOOTSTRAP", branch: "codex/bootstrap", conflictKeys: ["task:bootstrap"],
  }, TEST_ENCRYPTION_KEY, "1611");
  const missingRef = async () => new Response("{}", { status: 404, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
  const calls = [];
  await assert.rejects(run({ ...valid, INPUT_REQUEST_ENVELOPE: claimEnvelope }, async (url) => {
    calls.push(new URL(url));
    return missingRef();
  }), /STATE_REF_MISSING/);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].pathname.endsWith(`/git/ref/heads/${STATE_BRANCH}`));
  assert.ok(calls[1].pathname.endsWith(`/git/ref/heads/${BOOTSTRAP_MARKER_BRANCH}`));

  const releaseEnvelope = prepareRequest({ operation: "release", leaseId: "1612" }, TEST_ENCRYPTION_KEY, "1613");
  await assert.rejects(run({
    ...valid,
    INPUT_REQUEST_ENVELOPE: releaseEnvelope,
    NUSA_GITHUB_WIP_LEASE_BOOTSTRAP: "true",
  }, missingRef), /STATE_REF_MISSING/);
});

test("a deleted state ref with an existing bootstrap marker never reopens bootstrap", async () => {
  const deletionFetch = async (url) => {
    const pathname = new URL(url).pathname;
    if (pathname.endsWith(`/git/ref/heads/${BOOTSTRAP_MARKER_BRANCH}`)) {
      return new Response(JSON.stringify({ ref: `refs/heads/${BOOTSTRAP_MARKER_BRANCH}`, object: { sha: "f".repeat(40) } }), {
        status: 200, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" },
      });
    }
    return new Response("{}", { status: 404, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
  };
  const bootstrapEnv = {
    GITHUB_REPOSITORY: "cinamoncandy/NUSA",
    GITHUB_REPOSITORY_OWNER: OWNER,
    GITHUB_ACTOR: OWNER,
    GITHUB_TRIGGERING_ACTOR: OWNER,
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ID: "1614",
    INPUT_REQUEST_ENVELOPE: prepareRequest({
      operation: "claim", workItem: "WO-OPS-REENTRY", branch: "codex/reentry", conflictKeys: ["task:reentry"],
    }, TEST_ENCRYPTION_KEY, "1615"),
    NUSA_GITHUB_WIP_LEASE_ENABLED: "true",
    NUSA_GITHUB_WIP_LEASE_PREFLIGHT: "true",
    NUSA_GITHUB_WIP_LEASE_BOOTSTRAP: "true",
    NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    GITHUB_TOKEN: fakeAuthValue,
  };
  await assert.rejects(run(bootstrapEnv, deletionFetch), /STATE_REF_MISSING_AFTER_BOOTSTRAP/);
  await assert.rejects(run({
    ...bootstrapEnv,
    GITHUB_RUN_ID: "1616",
    INPUT_REQUEST_ENVELOPE: prepareRequest({ operation: "status" }, TEST_ENCRYPTION_KEY, "1617"),
    NUSA_GITHUB_WIP_LEASE_BOOTSTRAP: undefined,
  }, deletionFetch), /STATE_REF_MISSING_AFTER_BOOTSTRAP/);
});

test("an existing state ref without its bootstrap marker fails closed before reading commits", async () => {
  const calls = [];
  await assert.rejects(run({
    GITHUB_REPOSITORY: "cinamoncandy/NUSA",
    GITHUB_REPOSITORY_OWNER: OWNER,
    GITHUB_ACTOR: OWNER,
    GITHUB_TRIGGERING_ACTOR: OWNER,
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ID: "1618",
    INPUT_REQUEST_ENVELOPE: prepareRequest({ operation: "status" }, TEST_ENCRYPTION_KEY, "1619"),
    NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    GITHUB_TOKEN: fakeAuthValue,
  }, async (url) => {
    const pathname = new URL(url).pathname;
    calls.push(pathname);
    if (pathname.endsWith(`/git/ref/heads/${STATE_BRANCH}`)) {
      return new Response(JSON.stringify({ ref: `refs/heads/${STATE_BRANCH}`, object: { sha: "a".repeat(40) } }), {
        status: 200, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" },
      });
    }
    return new Response("{}", { status: 404, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
  }), /STATE_BOOTSTRAP_MARKER_MISSING/);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].endsWith(`/git/ref/heads/${STATE_BRANCH}`));
  assert.ok(calls[1].endsWith(`/git/ref/heads/${BOOTSTRAP_MARKER_BRANCH}`));
});

test("explicit bootstrap creates only the initial state for a first claim", async () => {
  const requestEnvelope = prepareRequest({
    operation: "claim", workItem: "WO-OPS-BOOTSTRAP-INIT", branch: "codex/bootstrap-init", conflictKeys: ["task:bootstrap-init"],
  }, TEST_ENCRYPTION_KEY, "1620");
  const calls = [];
  const env = {
    GITHUB_REPOSITORY: "cinamoncandy/NUSA",
    GITHUB_REPOSITORY_OWNER: OWNER,
    GITHUB_ACTOR: OWNER,
    GITHUB_TRIGGERING_ACTOR: OWNER,
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ID: "1621",
    INPUT_REQUEST_ENVELOPE: requestEnvelope,
    NUSA_GITHUB_WIP_LEASE_ENABLED: "true",
    NUSA_GITHUB_WIP_LEASE_PREFLIGHT: "true",
    NUSA_GITHUB_WIP_LEASE_BOOTSTRAP: "true",
    NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    GITHUB_TOKEN: fakeAuthValue,
  };
  const result = await run(env, async (url, init) => {
    const parsed = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    const key = `${init.method} ${parsed.pathname}`;
    calls.push({ key, body });
    if (key.endsWith(`/git/ref/heads/${STATE_BRANCH}`) || key.endsWith(`/git/ref/heads/${BOOTSTRAP_MARKER_BRANCH}`)) {
      return new Response("{}", { status: 404, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
    }
    const value = key.endsWith("/git/blobs") ? { sha: "d".repeat(40) }
      : key.endsWith("/git/trees") ? { sha: "e".repeat(40) }
        : key.endsWith("/git/commits") ? { sha: "f".repeat(40) }
          : key.endsWith("/git/refs") ? { ref: body.ref, object: { sha: "f".repeat(40) } }
            : {};
    const status = init.method === "POST" ? 201 : 200;
    return new Response(JSON.stringify(value), { status, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
  });
  const receipt = decryptJson(result.envelope, TEST_ENCRYPTION_KEY, "receipt");
  assert.equal(result.success, true);
  assert.equal(receipt.result, "CLAIMED");
  assert.equal(receipt.stateBranchInitialized, true);
  assert.equal(receipt.state.generation, 1);
  assert.equal(receipt.state.activeCount, 1);
  const refCreates = calls.filter(({ key }) => key === "POST /repos/cinamoncandy/NUSA/git/refs");
  assert.deepEqual(refCreates.map(({ body }) => body.ref), [
    `refs/heads/${STATE_BRANCH}`,
    `refs/heads/${BOOTSTRAP_MARKER_BRANCH}`,
  ]);
  assert.ok(refCreates.every(({ body }) => body.sha === "f".repeat(40)));

  const replayCalls = [];
  await assert.rejects(run({ ...env, NUSA_GITHUB_WIP_LEASE_BOOTSTRAP: undefined }, async (url, init) => {
    replayCalls.push({ url: new URL(url), init });
    return new Response("{}", { status: 404, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
  }), /STATE_REF_MISSING/);
  assert.equal(replayCalls.length, 2);
  assert.ok(replayCalls.every(({ init }) => init.method === "GET"));
});

test("a failed bootstrap marker write rolls back the new state ref and fails closed", async () => {
  const calls = [];
  const env = {
    GITHUB_REPOSITORY: "cinamoncandy/NUSA",
    GITHUB_REPOSITORY_OWNER: OWNER,
    GITHUB_ACTOR: OWNER,
    GITHUB_TRIGGERING_ACTOR: OWNER,
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ID: "1622",
    INPUT_REQUEST_ENVELOPE: prepareRequest({
      operation: "claim", workItem: "WO-OPS-MARKER-FAIL", branch: "codex/marker-fail", conflictKeys: ["task:marker-fail"],
    }, TEST_ENCRYPTION_KEY, "1623"),
    NUSA_GITHUB_WIP_LEASE_ENABLED: "true",
    NUSA_GITHUB_WIP_LEASE_PREFLIGHT: "true",
    NUSA_GITHUB_WIP_LEASE_BOOTSTRAP: "true",
    NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    GITHUB_TOKEN: fakeAuthValue,
  };
  await assert.rejects(run(env, async (url, init) => {
    const parsed = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    const key = `${init.method} ${parsed.pathname}`;
    calls.push({ key, body });
    if (key.endsWith(`/git/ref/heads/${STATE_BRANCH}`) || key.endsWith(`/git/ref/heads/${BOOTSTRAP_MARKER_BRANCH}`)) {
      return new Response("{}", { status: 404, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
    }
    if (key.endsWith("/git/blobs")) return new Response(JSON.stringify({ sha: "d".repeat(40) }), { status: 201, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
    if (key.endsWith("/git/trees")) return new Response(JSON.stringify({ sha: "e".repeat(40) }), { status: 201, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
    if (key.endsWith("/git/commits")) return new Response(JSON.stringify({ sha: "f".repeat(40) }), { status: 201, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
    if (key.endsWith("/git/refs") && body.ref === `refs/heads/${STATE_BRANCH}`) {
      return new Response(JSON.stringify({ ref: body.ref, object: { sha: "f".repeat(40) } }), { status: 201, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
    }
    if (key.endsWith("/git/refs")) return new Response("{}", { status: 500, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
    if (init.method === "DELETE") return new Response(null, { status: 204, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
    return new Response("{}", { status: 404, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
  }), /BOOTSTRAP_MARKER_WRITE_FAILED_500/);
  const rollback = calls.find(({ key }) => key === `DELETE /repos/cinamoncandy/NUSA/git/refs/heads/${STATE_BRANCH}`);
  assert.ok(rollback);
});

test("workflow exposes only an encrypted request input and an environment-scoped key", () => {
  const workflow = readFileSync(path.join(__dirname, "../.github/workflows/github-wip-lease.yml"), "utf8");
  assert.match(workflow, /request_envelope:/);
  assert.match(workflow, /environment: nusa-wip-lease-state/);
  assert.ok(workflow.includes("github.triggering_actor == github.repository_owner"));
  assert.match(workflow, /NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY: \$\{\{ secrets\.NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY \}\}/);
  assert.match(workflow, /NUSA_GITHUB_WIP_LEASE_BOOTSTRAP: \$\{\{ vars\.NUSA_GITHUB_WIP_LEASE_BOOTSTRAP \}\}/);
  assert.match(workflow, /NUSA_GITHUB_WIP_LEASE_PREFLIGHT: \$\{\{ vars\.NUSA_GITHUB_WIP_LEASE_PREFLIGHT \}\}/);
  assert.match(workflow, /nusa-wip-lease-bootstrap/);
  assert.doesNotMatch(workflow, /inputs\.(?:operation|work_item|branch|lease_id|conflict_keys)/);
  assert.doesNotMatch(workflow, /INPUT_REQUEST_ENVELOPE:\s*\$\{\{\s*inputs\.request_envelope\s*\}\}/);
  assert.match(workflow, /run: node scripts\/github-wip-lease\.js/);
  const script = readFileSync(path.join(__dirname, "../scripts/github-wip-lease.js"), "utf8");
  assert.match(script, /event\?\.inputs\?\.request_envelope/);
});

test("local CLI prepares requests and decrypts receipts without involving workflow logs", () => {
  const script = path.join(__dirname, "../scripts/github-wip-lease.js");
  const env = { [ENCRYPTION_SECRET_NAME]: TEST_ENCRYPTION_KEY };
  const input = JSON.stringify({
    operation: "claim",
    workItem: "WO-LOCAL-CLI-SENTINEL",
    branch: "codex/local-cli",
    conflictKeys: ["path:local-cli"],
  });
  const encryptedRequest = execFileSync(process.execPath, [script, "prepare-request"], { input, encoding: "utf8", env });
  assert.doesNotMatch(encryptedRequest, /WO-LOCAL-CLI-SENTINEL|codex\/local-cli|path:local-cli/);
  assert.equal(openRequest(encryptedRequest, TEST_ENCRYPTION_KEY, OWNER).workItem, "WO-LOCAL-CLI-SENTINEL");
  const encryptedReceipt = encryptJson({ operation: "claim", leaseId: "LOCAL-RECEIPT-SENTINEL" }, TEST_ENCRYPTION_KEY, "receipt");
  const decryptedReceipt = execFileSync(process.execPath, [script, "decrypt-response"], { input: encryptedReceipt, encoding: "utf8", env });
  assert.match(decryptedReceipt, /LOCAL-RECEIPT-SENTINEL/);
});

test("missing or malformed GitHub Date response refuses the trusted clock", () => {
  const valid = parseServerTime({ headers: { get: () => "Tue, 08 Dec 2026 12:00:00 GMT" } });
  assert.equal(valid, BASE_TIME);
  assert.throws(() => parseServerTime({ headers: { get: () => null } }), /TRUSTED_CLOCK_UNAVAILABLE/);
  assert.throws(() => parseServerTime({ headers: { get: () => "invalid" } }), /TRUSTED_CLOCK_UNAVAILABLE/);
});

test("GitHub adapter reads only encrypted state from the exact state branch", async () => {
  const empty = serializeEncryptedState(emptyState(), TEST_ENCRYPTION_KEY);
  const routes = new Map([
    [`GET /repos/cinamoncandy/NUSA/git/ref/heads/${STATE_BRANCH}`, { ref: `refs/heads/${STATE_BRANCH}`, object: { sha: "a".repeat(40) } }],
    [`GET /repos/cinamoncandy/NUSA/git/ref/heads/${BOOTSTRAP_MARKER_BRANCH}`, { ref: `refs/heads/${BOOTSTRAP_MARKER_BRANCH}`, object: { sha: "a".repeat(40) } }],
    [`GET /repos/cinamoncandy/NUSA/git/commits/${"a".repeat(40)}`, { sha: "a".repeat(40), tree: { sha: "b".repeat(40) } }],
    [`GET /repos/cinamoncandy/NUSA/git/trees/${"b".repeat(40)}?recursive=1`, { tree: [{ path: STATE_PATH, type: "blob", mode: "100644", sha: "c".repeat(40) }] }],
    [`GET /repos/cinamoncandy/NUSA/git/blobs/${"c".repeat(40)}`, { encoding: "base64", content: Buffer.from(empty).toString("base64") }],
  ]);
  const calls = [];
  const store = makeGithubStore({
    token: fakeAuthValue,
    repository: "cinamoncandy/NUSA",
    encryptionKey: TEST_ENCRYPTION_KEY,
    fetchImpl: async (url, init) => {
      calls.push({ url: new URL(url), init });
      const path = `${init.method} ${new URL(url).pathname}${new URL(url).search}`;
      const body = routes.get(path);
      return new Response(JSON.stringify(body), { status: body ? 200 : 404, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
    },
  });
  const snapshot = await store.read();
  assert.equal(snapshot.sha, "a".repeat(40));
  assert.equal(snapshot.serverNow, BASE_TIME);
  assert.equal(snapshot.state.generation, 0);
  assert.equal(calls.length, 5);
  assert.ok(calls.every((call) => call.init.headers.authorization === "Bearer fake-token-for-test-only-123456"));
});

test("GitHub adapter updates only the fixed state ref without force", async () => {
  const responses = new Map([
    ["POST /repos/cinamoncandy/NUSA/git/blobs", { sha: "d".repeat(40) }],
    ["POST /repos/cinamoncandy/NUSA/git/trees", { sha: "e".repeat(40) }],
    ["POST /repos/cinamoncandy/NUSA/git/commits", { sha: "f".repeat(40) }],
    [`PATCH /repos/cinamoncandy/NUSA/git/refs/heads/${STATE_BRANCH}`, { ref: `refs/heads/${STATE_BRANCH}`, object: { sha: "f".repeat(40) } }],
  ]);
  const calls = [];
  const store = makeGithubStore({
    token: fakeAuthValue,
    repository: "cinamoncandy/NUSA",
    encryptionKey: TEST_ENCRYPTION_KEY,
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      const key = `${init.method} ${parsed.pathname}`;
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ key, body });
      const value = responses.get(key);
      return new Response(JSON.stringify(value ?? {}), { status: value ? (init.method === "POST" ? 201 : 200) : 404, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
    },
  });
  const nextState = applyOperation(emptyState(), claim(1701, "WO-OPS-71", "codex/seventy-one"), BASE_TIME, OWNER).state;
  assert.equal(await store.compareAndSwap("a".repeat(40), "b".repeat(40), nextState), true);
  const refUpdate = calls.find((call) => call.key.startsWith("PATCH "));
  assert.deepEqual(refUpdate.body, { sha: "f".repeat(40), force: false });
  assert.equal(refUpdate.key, `PATCH /repos/cinamoncandy/NUSA/git/refs/heads/${STATE_BRANCH}`);
  const blobBody = calls.find((call) => call.key === "POST /repos/cinamoncandy/NUSA/git/blobs").body;
  assert.equal(blobBody.encoding, "utf-8");
  assert.doesNotMatch(blobBody.content, /WO-OPS-71|codex\/seventy-one|CLAIMED/);
  assert.deepEqual(parseEncryptedState(blobBody.content, BASE_TIME, TEST_ENCRYPTION_KEY), nextState);
});

test("initial state creates only an orphaned dedicated branch, never a main commit", async () => {
  const calls = [];
  const store = makeGithubStore({
    token: fakeAuthValue,
    repository: "cinamoncandy/NUSA",
    encryptionKey: TEST_ENCRYPTION_KEY,
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      const key = `${init.method} ${parsed.pathname}`;
      const body = init.body ? JSON.parse(init.body) : null;
      calls.push({ key, body });
      const value = key.endsWith("/git/blobs") ? { sha: "d".repeat(40) }
        : key.endsWith("/git/trees") ? { sha: "e".repeat(40) }
          : key.endsWith("/git/commits") ? { sha: "f".repeat(40) }
            : key.endsWith("/git/refs") ? { ref: body.ref, object: { sha: "f".repeat(40) } }
              : null;
      return new Response(JSON.stringify(value ?? {}), { status: value ? (init.method === "POST" ? 201 : 200) : 404, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
    },
  });
  const nextState = applyOperation(emptyState(), claim(1751, "WO-OPS-75", "codex/seventy-five"), BASE_TIME, OWNER).state;
  assert.equal(await store.compareAndSwap(null, null, nextState), true);
  const commit = calls.find((call) => call.key === "POST /repos/cinamoncandy/NUSA/git/commits");
  assert.deepEqual(commit.body.parents, []);
  const refs = calls.filter((call) => call.key === "POST /repos/cinamoncandy/NUSA/git/refs");
  assert.deepEqual(refs.map((call) => call.body.ref), [
    `refs/heads/${STATE_BRANCH}`,
    `refs/heads/${BOOTSTRAP_MARKER_BRANCH}`,
  ]);
  assert.ok(refs.every((call) => call.body.sha === "f".repeat(40)));
  assert.ok(calls.every((call) => !call.key.includes("refs/heads/main")));
});

test("a non-fast-forward GitHub ref response is a CAS miss, not a successful claim", async () => {
  const store = makeGithubStore({
    token: fakeAuthValue,
    repository: "cinamoncandy/NUSA",
    encryptionKey: TEST_ENCRYPTION_KEY,
    fetchImpl: async (url, init) => {
      const path = new URL(url).pathname;
      const values = path.endsWith("/git/blobs") ? { sha: "d".repeat(40) }
        : path.endsWith("/git/trees") ? { sha: "e".repeat(40) }
          : path.endsWith("/git/commits") ? { sha: "f".repeat(40) }
            : { message: "Update is not a fast forward" };
      return new Response(JSON.stringify(values), { status: init.method === "PATCH" ? 422 : 201, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
    },
  });
  const nextState = applyOperation(emptyState(), claim(1702, "WO-OPS-72", "codex/seventy-two"), BASE_TIME, OWNER).state;
  assert.equal(await store.compareAndSwap("a".repeat(40), "b".repeat(40), nextState), false);
});
