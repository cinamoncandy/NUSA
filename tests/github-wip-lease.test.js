"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const {
  ENCRYPTION_SECRET_NAME,
  LEASE_TTL_MS,
  MAX_ACTIVE_CLAIMS,
  MAX_ENCRYPTED_TEXT_BYTES,
  MAX_RECEIPTS,
  RECEIPT_WARNING_THRESHOLD,
  STATE_BRANCH,
  STATE_PATH,
  applyOperation,
  decryptJson,
  encryptJson,
  emptyState,
  mutateWithCompareAndSwap,
  openRequest,
  parseEncryptedState,
  parseEncryptionKey,
  parseState,
  prepareRequest,
  serializeEncryptedState,
  serializeState,
  stateView,
  validateState,
} = require("../scripts/lib/github-wip-lease");
const { assertInvocation, makeGithubStore, parseServerTime, run } = require("../scripts/github-wip-lease");

const OWNER = "cinamoncandy";
const BASE_TIME = Date.UTC(2026, 11, 8, 12, 0, 0);
const fakeAuthValue = "fake-token-for-test-only-123456";
const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

function claim(requestId, workItem, branch, conflictKeys = [`task:${workItem}`]) {
  return { operation: "claim", requestId: String(requestId), actor: OWNER, workItem, branch, conflictKeys };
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
  assert.equal(request.workItem, "WO-PRIVATE-REQUEST-SENTINEL");
  assert.throws(() => prepareRequest({ operation: "claim", actor: "spoofed", workItem: "WO-OPS-SPOOF", branch: "codex/spoof", conflictKeys: ["path:spoof"] }, TEST_ENCRYPTION_KEY), /REQUEST_INVALID/);
  assert.throws(() => prepareRequest({ operation: "claim", requestId: "123", workItem: "WO-OPS-SPOOF", branch: "codex/spoof", conflictKeys: ["path:spoof"] }, TEST_ENCRYPTION_KEY), /REQUEST_INVALID/);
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
    operation: "renew", requestId: "1202", actor: OWNER, leaseId: "1201",
  }, now, OWNER);
  assert.equal(renewed.receipt.result, "REFUSED_EXPIRED_OR_UNKNOWN");
  assert.equal(renewed.state.activeLeases.length, 0);
  const released = applyOperation(first.state, {
    operation: "release", requestId: "1203", actor: OWNER, leaseId: "1201",
  }, now, OWNER);
  assert.equal(released.receipt.result, "REFUSED_EXPIRED_OR_UNKNOWN");
  assert.equal(released.state.activeLeases.length, 0);
});

test("renew retry is idempotent and only one hour from the trusted renewal time", () => {
  const first = applyOperation(emptyState(), claim(1301, "WO-OPS-31", "codex/thirty-one"), BASE_TIME, OWNER);
  const renewed = applyOperation(first.state, {
    operation: "renew", requestId: "1302", actor: OWNER, leaseId: "1301",
  }, BASE_TIME + 500_000, OWNER);
  const replay = applyOperation(renewed.state, {
    operation: "renew", requestId: "1302", actor: OWNER, leaseId: "1301",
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
  const duplicateKeyState = serializeState(emptyState()).replace('"schemaVersion": 1,', '"schemaVersion": 1,\n  "schemaVersion": 1,');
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

test("receipt capacity refuses claims, renewals, and releases without evicting idempotency records", () => {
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
  state.receipts = Array.from({ length: MAX_RECEIPTS }, (_, index) => ({
    requestId: String(index + 1),
    requestHash: "a".repeat(64),
    operation: "release",
    leaseId: String(index + 1),
    result: "REFUSED_EXPIRED_OR_UNKNOWN",
    recordedAt: BASE_TIME,
  }));
  const operations = [
    { operation: "claim", requestId: "90001", actor: OWNER, workItem: "WO-OPS-NEW", branch: "codex/new", conflictKeys: ["task:new"] },
    { operation: "renew", requestId: "90002", actor: OWNER, leaseId: "90000" },
    { operation: "release", requestId: "90003", actor: OWNER, leaseId: "90000" },
  ];
  for (const request of operations) {
    assert.throws(() => applyOperation(state, request, BASE_TIME, OWNER), /RECEIPT_CAPACITY_REACHED/);
  }
  assert.equal(state.receipts.length, MAX_RECEIPTS);
  assert.equal(state.receipts[0].requestId, "1");
  assert.equal(state.activeLeases.length, 1);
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
});

test("workflow status returns only an encrypted receipt", async () => {
  const result = await run({
    GITHUB_REPOSITORY: "cinamoncandy/NUSA",
    GITHUB_REPOSITORY_OWNER: OWNER,
    GITHUB_ACTOR: OWNER,
    GITHUB_TRIGGERING_ACTOR: OWNER,
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ID: "1602",
    INPUT_REQUEST_ENVELOPE: prepareRequest({ operation: "status" }, TEST_ENCRYPTION_KEY),
    NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    GITHUB_TOKEN: fakeAuthValue,
  }, async () => new Response("{}", { status: 404, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } }));
  assert.equal(result.success, true);
  assert.doesNotMatch(result.envelope, /status|stateBranchInitialized|activeCount/);
  assert.deepEqual(decryptJson(result.envelope, TEST_ENCRYPTION_KEY, "receipt"), {
    operation: "status",
    stateBranchInitialized: false,
    generation: 0,
    activeCount: 0,
    maximumActiveClaims: MAX_ACTIVE_CLAIMS,
    receiptCount: 0,
    receiptCapacity: MAX_RECEIPTS,
    receiptCapacityWarning: false,
    leases: [],
    observedAt: BASE_TIME,
  });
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
    NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    GITHUB_TOKEN: fakeAuthValue,
  };
  const claimEnvelope = prepareRequest({
    operation: "claim", workItem: "WO-OPS-BOOTSTRAP", branch: "codex/bootstrap", conflictKeys: ["task:bootstrap"],
  }, TEST_ENCRYPTION_KEY, "1611");
  const missingRef = async () => new Response("{}", { status: 404, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
  const calls = [];
  await assert.rejects(run({ ...valid, INPUT_REQUEST_ENVELOPE: claimEnvelope }, async (url, init) => {
    calls.push({ url: new URL(url), init });
    return missingRef();
  }), /STATE_REF_MISSING/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, "GET");

  const releaseEnvelope = prepareRequest({ operation: "release", leaseId: "1612" }, TEST_ENCRYPTION_KEY, "1613");
  await assert.rejects(run({
    ...valid,
    INPUT_REQUEST_ENVELOPE: releaseEnvelope,
    NUSA_GITHUB_WIP_LEASE_BOOTSTRAP: "true",
  }, missingRef), /STATE_REF_MISSING/);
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
    NUSA_GITHUB_WIP_LEASE_BOOTSTRAP: "true",
    NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    GITHUB_TOKEN: fakeAuthValue,
  };
  const result = await run(env, async (url, init) => {
    const parsed = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    const key = `${init.method} ${parsed.pathname}`;
    calls.push({ key, body });
    const value = key.endsWith("/git/blobs") ? { sha: "d".repeat(40) }
      : key.endsWith("/git/trees") ? { sha: "e".repeat(40) }
        : key.endsWith("/git/commits") ? { sha: "f".repeat(40) }
          : key.endsWith("/git/refs") ? { ref: `refs/heads/${STATE_BRANCH}`, object: { sha: "f".repeat(40) } }
            : {};
    const status = key.endsWith(`/git/ref/heads/${STATE_BRANCH}`) ? 404
      : (init.method === "POST" ? 201 : 200);
    return new Response(JSON.stringify(value), { status, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
  });
  const receipt = decryptJson(result.envelope, TEST_ENCRYPTION_KEY, "receipt");
  assert.equal(result.success, true);
  assert.equal(receipt.result, "CLAIMED");
  assert.equal(receipt.stateBranchInitialized, true);
  assert.equal(receipt.state.generation, 1);
  assert.equal(receipt.state.activeCount, 1);
  assert.equal(calls.filter(({ key }) => key === "POST /repos/cinamoncandy/NUSA/git/refs").length, 1);

  const replayCalls = [];
  await assert.rejects(run({ ...env, NUSA_GITHUB_WIP_LEASE_BOOTSTRAP: undefined }, async (url, init) => {
    replayCalls.push({ url: new URL(url), init });
    return new Response("{}", { status: 404, headers: { date: "Tue, 08 Dec 2026 12:00:00 GMT" } });
  }), /STATE_REF_MISSING/);
  assert.equal(replayCalls.length, 1);
  assert.equal(replayCalls[0].init.method, "GET");
});

test("workflow exposes only an encrypted request input and an environment-scoped key", () => {
  const workflow = readFileSync(path.join(__dirname, "../.github/workflows/github-wip-lease.yml"), "utf8");
  assert.match(workflow, /request_envelope:/);
  assert.match(workflow, /environment: nusa-wip-lease-state/);
  assert.ok(workflow.includes("github.triggering_actor == github.repository_owner"));
  assert.match(workflow, /NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY: \$\{\{ secrets\.NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY \}\}/);
  assert.match(workflow, /NUSA_GITHUB_WIP_LEASE_BOOTSTRAP: \$\{\{ vars\.NUSA_GITHUB_WIP_LEASE_BOOTSTRAP \}\}/);
  assert.doesNotMatch(workflow, /inputs\.(?:operation|work_item|branch|lease_id|conflict_keys)/);
  assert.match(workflow, /run: node scripts\/github-wip-lease\.js/);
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
  assert.equal(calls.length, 4);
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
  const responses = new Map([
    ["POST /repos/cinamoncandy/NUSA/git/blobs", { sha: "d".repeat(40) }],
    ["POST /repos/cinamoncandy/NUSA/git/trees", { sha: "e".repeat(40) }],
    ["POST /repos/cinamoncandy/NUSA/git/commits", { sha: "f".repeat(40) }],
    ["POST /repos/cinamoncandy/NUSA/git/refs", { ref: `refs/heads/${STATE_BRANCH}`, object: { sha: "f".repeat(40) } }],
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
  const nextState = applyOperation(emptyState(), claim(1751, "WO-OPS-75", "codex/seventy-five"), BASE_TIME, OWNER).state;
  assert.equal(await store.compareAndSwap(null, null, nextState), true);
  const commit = calls.find((call) => call.key === "POST /repos/cinamoncandy/NUSA/git/commits");
  assert.deepEqual(commit.body.parents, []);
  const ref = calls.find((call) => call.key === "POST /repos/cinamoncandy/NUSA/git/refs");
  assert.deepEqual(ref.body, { ref: `refs/heads/${STATE_BRANCH}`, sha: "f".repeat(40) });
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
