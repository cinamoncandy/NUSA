"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  LEASE_TTL_MS,
  MAX_ACTIVE_CLAIMS,
  STATE_BRANCH,
  STATE_PATH,
  applyOperation,
  emptyState,
  mutateWithCompareAndSwap,
  parseState,
  serializeState,
  stateView,
  validateState,
} = require("../scripts/lib/github-wip-lease");
const { assertInvocation, makeGithubStore, parseServerTime } = require("../scripts/github-wip-lease");

const OWNER = "cinamoncandy";
const BASE_TIME = Date.UTC(2026, 11, 8, 12, 0, 0);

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

test("claim is idempotent for the same workflow run and never extends its lease", () => {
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

test("receipt capacity fails closed without evicting prior idempotency records", () => {
  const state = emptyState();
  state.updatedAt = BASE_TIME;
  state.receipts = Array.from({ length: 8_192 }, (_, index) => ({
    requestId: String(index + 1),
    requestHash: "a".repeat(64),
    operation: "release",
    leaseId: String(index + 1),
    result: "REFUSED_EXPIRED_OR_UNKNOWN",
    recordedAt: BASE_TIME,
  }));
  assert.throws(() => applyOperation(state, {
    operation: "release", requestId: "90000", actor: OWNER, leaseId: "90000",
  }, BASE_TIME, OWNER), /RECEIPT_CAPACITY_REACHED/);
  assert.equal(state.receipts.length, 8_192);
  assert.equal(state.receipts[0].requestId, "1");
});

test("invalid owner, branch, request ID, and conflict data fail before admission", () => {
  assert.throws(() => applyOperation(emptyState(), { ...claim(1501, "WO-OPS-51", "codex/fifty-one"), actor: "someone-else" }, BASE_TIME, OWNER), /OWNER_ONLY/);
  assert.throws(() => applyOperation(emptyState(), claim("../x", "WO-OPS-52", "codex/fifty-two"), BASE_TIME, OWNER), /REQUEST_ID_INVALID/);
  assert.throws(() => applyOperation(emptyState(), claim(1502, "WO-OPS-53", "main"), BASE_TIME, OWNER), /BRANCH_INVALID/);
  assert.throws(() => applyOperation(emptyState(), claim(1503, "WO-OPS-54", "codex/fifty-four", ["bad key"]), BASE_TIME, OWNER), /CONFLICT_KEYS_INVALID/);
});

test("workflow invocation fails closed outside the owner, repository, or main ref", () => {
  const valid = {
    GITHUB_REPOSITORY: "cinamoncandy/NUSA",
    GITHUB_REPOSITORY_OWNER: OWNER,
    GITHUB_ACTOR: OWNER,
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ID: "1601",
    INPUT_OPERATION: "status",
  };
  assert.doesNotThrow(() => assertInvocation(valid));
  assert.throws(() => assertInvocation({ ...valid, GITHUB_ACTOR: "other" }), /OWNER_ONLY/);
  assert.throws(() => assertInvocation({ ...valid, GITHUB_REPOSITORY: "other/NUSA" }), /REPOSITORY_NOT_ALLOWED/);
  assert.throws(() => assertInvocation({ ...valid, GITHUB_REF: "refs/heads/topic" }), /MAIN_REF_REQUIRED/);
  assert.throws(() => assertInvocation({ ...valid, INPUT_OPERATION: "claim", NUSA_GITHUB_WIP_LEASE_ENABLED: "false" }), /MUTATION_DISABLED/);
});

test("missing or malformed GitHub Date response refuses the trusted clock", () => {
  const valid = parseServerTime({ headers: { get: () => "Tue, 08 Dec 2026 12:00:00 GMT" } });
  assert.equal(valid, BASE_TIME);
  assert.throws(() => parseServerTime({ headers: { get: () => null } }), /TRUSTED_CLOCK_UNAVAILABLE/);
  assert.throws(() => parseServerTime({ headers: { get: () => "invalid" } }), /TRUSTED_CLOCK_UNAVAILABLE/);
});

test("GitHub adapter reads the exact state branch using the provider Date header", async () => {
  const empty = serializeState(emptyState());
  const routes = new Map([
    [`GET /repos/cinamoncandy/NUSA/git/ref/heads/${STATE_BRANCH}`, { ref: `refs/heads/${STATE_BRANCH}`, object: { sha: "a".repeat(40) } }],
    [`GET /repos/cinamoncandy/NUSA/git/commits/${"a".repeat(40)}`, { sha: "a".repeat(40), tree: { sha: "b".repeat(40) } }],
    [`GET /repos/cinamoncandy/NUSA/git/trees/${"b".repeat(40)}?recursive=1`, { tree: [{ path: STATE_PATH, type: "blob", mode: "100644", sha: "c".repeat(40) }] }],
    [`GET /repos/cinamoncandy/NUSA/git/blobs/${"c".repeat(40)}`, { encoding: "base64", content: Buffer.from(empty).toString("base64") }],
  ]);
  const calls = [];
  const store = makeGithubStore({
    token: "fake-token-for-test-only-123456",
    repository: "cinamoncandy/NUSA",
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
    token: "fake-token-for-test-only-123456",
    repository: "cinamoncandy/NUSA",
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
    token: "fake-token-for-test-only-123456",
    repository: "cinamoncandy/NUSA",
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
    token: "fake-token-for-test-only-123456",
    repository: "cinamoncandy/NUSA",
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
