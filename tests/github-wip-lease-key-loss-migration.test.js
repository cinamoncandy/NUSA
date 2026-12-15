"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  LEASE_TTL_MS,
  applyOperation,
  emptyState,
  keyLossRecoveryState,
  parseEncryptedState,
  serializeEncryptedState,
} = require("../scripts/lib/github-wip-lease");
const {
  APPROVAL_ID,
  CLOCK_SAFETY_MARGIN_MS,
  applyMigration,
  makeApi,
  parseArgs,
  validateSnapshot,
} = require("../scripts/github-wip-lease-key-loss-migration");

const BASE_TIME = Date.UTC(2026, 11, 13, 23, 0, 0);
const SERVER_NOW = BASE_TIME + LEASE_TTL_MS + CLOCK_SAFETY_MARGIN_MS + 1;
const OLD_KEY = Buffer.alloc(32, 4).toString("base64");
const NEW_KEY = Buffer.alloc(32, 9).toString("base64");
const STATE_SHA = "a".repeat(40);
const MARKER_SHA = "b".repeat(40);
const TREE_SHA = "c".repeat(40);
const BLOB_SHA = "d".repeat(40);
const MIGRATED_BLOB_SHA = "e".repeat(40);
const MIGRATED_TREE_SHA = "f".repeat(40);
const MIGRATED_SHA = "1".repeat(40);
const PRIVATE_WORK_ITEM = "NUSA-PRIVATE-WORK-SENTINEL";

function oldCiphertext() {
  const state = emptyState();
  state.updatedAt = BASE_TIME;
  state.activeLeases = [{
    leaseId: "9001",
    workItem: PRIVATE_WORK_ITEM,
    branch: "codex/private-work",
    conflictKeys: ["task:private"],
    owner: "cinamoncandy",
    acquiredAt: BASE_TIME,
    lastTouchedAt: BASE_TIME,
    expiresAt: BASE_TIME + LEASE_TTL_MS,
  }];
  return serializeEncryptedState(state, OLD_KEY);
}

function makeSnapshot(ciphertext = oldCiphertext()) {
  return {
    stateRef: { ref: "refs/heads/nusa-wip-lease-state", object: { sha: STATE_SHA } },
    markerRef: { ref: "refs/heads/nusa-wip-lease-bootstrap", object: { sha: MARKER_SHA } },
    commit: {
      sha: STATE_SHA,
      tree: { sha: TREE_SHA },
      parents: [],
      author: { date: new Date(BASE_TIME).toISOString() },
      committer: { date: new Date(BASE_TIME).toISOString() },
      verification: { verified: true, reason: "valid", verified_at: new Date(BASE_TIME).toISOString() },
    },
    tree: { sha: TREE_SHA, truncated: false, tree: [{ path: "state.json", type: "blob", mode: "100644", sha: BLOB_SHA }] },
    blob: { encoding: "base64", content: Buffer.from(ciphertext).toString("base64") },
    stateBlobSha: BLOB_SHA,
    markerIsAncestor: true,
    serverNow: SERVER_NOW,
  };
}

function response(value, status = 200, date = new Date(SERVER_NOW).toUTCString()) {
  return new Response(status === 204 || status === 304 ? null : value === null ? "" : JSON.stringify(value), { status, headers: { date, "content-type": "application/json" } });
}

function fakeGithub({ conflictOnPatch = false, preflightStatus = "PASS" } = {}) {
  const initialCiphertext = oldCiphertext();
  const calls = [];
  const variables = new Map([
    ["NUSA_GITHUB_WIP_LEASE_ENABLED", "true"],
    ["NUSA_GITHUB_WIP_LEASE_PREFLIGHT", "true"],
  ]);
  let refSha = STATE_SHA;
  const markerSha = MARKER_SHA;
  let currentBlob = initialCiphertext;
  let currentBlobSha = BLOB_SHA;
  let currentTreeSha = TREE_SHA;
  let migrationCommit = null;
  let markerDiverged = false;

  const fetchImpl = async (url, init = {}) => {
    const path = url.replace("https://api.github.com/repos/cinamoncandy/NUSA", "");
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path, method, body });

    if (path === "/environments/nusa-wip-lease-state") return response({ name: "nusa-wip-lease-state" });
    if (path.startsWith("/environments/nusa-wip-lease-state/variables/")) {
      const name = path.split("/").at(-1);
      if (method === "PUT") {
        variables.set(name, body.value);
        return response(method === "PUT" ? { name, value: body.value } : null, 204);
      }
      if (!variables.has(name)) return response({ message: "Not Found" }, 404);
      return response({ name, value: variables.get(name) });
    }
    if (path === "/git/ref/heads/nusa-wip-lease-state") {
      return response({ ref: "refs/heads/nusa-wip-lease-state", object: { sha: refSha } });
    }
    if (path === "/git/ref/heads/nusa-wip-lease-bootstrap") {
      return response({ ref: "refs/heads/nusa-wip-lease-bootstrap", object: { sha: markerSha } });
    }
    if (path === `/git/commits/${refSha}`) {
      if (migrationCommit) return response(migrationCommit);
      return response(makeSnapshot().commit);
    }
    if (path === `/git/trees/${currentTreeSha}?recursive=1`) {
      return response({ sha: currentTreeSha, truncated: false, tree: [{ path: "state.json", type: "blob", mode: "100644", sha: currentBlobSha }] });
    }
    if (path === `/git/blobs/${currentBlobSha}`) {
      return response({ encoding: "base64", content: Buffer.from(currentBlob).toString("base64") });
    }
    if (path === `/compare/${markerSha}...${refSha}`) return response({ status: markerDiverged ? "diverged" : markerSha === refSha ? "identical" : "ahead" });
    if (path === "/git/blobs" && method === "POST") {
      assert.equal(body.encoding, "utf-8");
      assert.doesNotMatch(body.content, new RegExp(PRIVATE_WORK_ITEM));
      currentBlob = body.content;
      currentBlobSha = MIGRATED_BLOB_SHA;
      return response({ sha: MIGRATED_BLOB_SHA }, 201);
    }
    if (path === "/git/trees" && method === "POST") {
      assert.equal(body.base_tree, TREE_SHA);
      assert.deepEqual(body.tree, [{ path: "state.json", mode: "100644", type: "blob", sha: MIGRATED_BLOB_SHA }]);
      currentTreeSha = MIGRATED_TREE_SHA;
      return response({ sha: MIGRATED_TREE_SHA }, 201);
    }
    if (path === "/git/commits" && method === "POST") {
      assert.deepEqual(body.parents, [STATE_SHA]);
      assert.equal(body.tree, MIGRATED_TREE_SHA);
      migrationCommit = {
        sha: MIGRATED_SHA,
        tree: { sha: MIGRATED_TREE_SHA },
        parents: [{ sha: STATE_SHA }],
        author: { date: new Date(SERVER_NOW).toISOString() },
        committer: { date: new Date(SERVER_NOW).toISOString() },
      };
      return response({ sha: MIGRATED_SHA }, 201);
    }
    if (path === "/git/refs/heads/nusa-wip-lease-state" && method === "PATCH") {
      if (conflictOnPatch) return response({ message: "Reference update failed" }, 422);
      assert.equal(body.sha, MIGRATED_SHA);
      assert.equal(body.force, false);
      refSha = MIGRATED_SHA;
      return response({ ref: "refs/heads/nusa-wip-lease-state", object: { sha: refSha } });
    }
    return response({ message: `Unexpected ${method} ${path}` }, 500);
  };

  return {
    api: makeApi({ token: Buffer.alloc(32, 1).toString("hex"), fetchImpl, preflightImpl: async () => ({ status: preflightStatus }) }),
    calls,
    variables,
    get refSha() { return refSha; },
    get markerSha() { return markerSha; },
    setMarkerDiverged(value) { markerDiverged = value; },
  };
}

test("recovery command requires exact approval ID, head SHA, and one mode", () => {
  assert.deepEqual(parseArgs(["node", "script", "--plan", "--expected-head", STATE_SHA, "--approval", APPROVAL_ID]), {
    mode: "plan", expectedHead: STATE_SHA, approval: APPROVAL_ID,
  });
  assert.throws(() => parseArgs(["node", "script", "--apply", "--expected-head", STATE_SHA]), /MIGRATION_ARGUMENT_INVALID/);
  assert.throws(() => parseArgs(["node", "script", "--plan", "--apply", "--expected-head", STATE_SHA, "--approval", APPROVAL_ID]), /MIGRATION_MODE_INVALID/);
  assert.throws(() => parseArgs(["node", "script", "--plan", "--expected-head", STATE_SHA, "--approval", "OTHER"]), /MIGRATION_ARGUMENT_INVALID/);
});

test("recovered schema carries a distinct epoch through ordinary operations", () => {
  const recovered = keyLossRecoveryState({ previousStateSha: STATE_SHA, migrationId: "2".repeat(32), epoch: "3".repeat(32), migratedAt: SERVER_NOW });
  const claimed = applyOperation(recovered, {
    operation: "claim",
    requestId: "9002",
    issuedAt: SERVER_NOW,
    actor: "cinamoncandy",
    workItem: "WO-OPS-RECOVERY-TEST",
    branch: "codex/recovery-test",
    conflictKeys: ["task:recovery-test"],
  }, SERVER_NOW, "cinamoncandy");
  assert.equal(claimed.state.schemaVersion, 3);
  assert.equal(claimed.state.epoch, recovered.epoch);
  assert.deepEqual(claimed.state.recovery, recovered.recovery);
  const roundTrip = parseEncryptedState(serializeEncryptedState(claimed.state, NEW_KEY), SERVER_NOW, NEW_KEY);
  assert.equal(roundTrip.activeLeases.length, 1);
  assert.equal(roundTrip.recovery.previousStateSha, STATE_SHA);
});

test("key-loss migration requires a fully expired lease window and canonical ciphertext tree", () => {
  const snapshot = makeSnapshot();
  const result = validateSnapshot(snapshot, STATE_SHA);
  assert.equal(result.createdAt, BASE_TIME);
  assert.equal(result.serverNow, SERVER_NOW);
  assert.equal(validateSnapshot({ ...snapshot, serverNow: BASE_TIME + LEASE_TTL_MS + CLOCK_SAFETY_MARGIN_MS }, STATE_SHA).createdAt, BASE_TIME);
  assert.throws(() => validateSnapshot({ ...snapshot, serverNow: BASE_TIME + LEASE_TTL_MS + CLOCK_SAFETY_MARGIN_MS - 1 }, STATE_SHA), /STATE_LEASE_WINDOW_NOT_ELAPSED/);
  assert.throws(() => validateSnapshot({ ...snapshot, markerIsAncestor: false }, STATE_SHA), /STATE_BOOTSTRAP_MARKER_NOT_ANCESTOR/);
  assert.throws(() => validateSnapshot({ ...snapshot, tree: { ...snapshot.tree, tree: [...snapshot.tree.tree, { path: "extra", type: "blob", mode: "100644", sha: "0".repeat(40) }] } }, STATE_SHA), /STATE_TREE_INVALID/);
  assert.throws(() => validateSnapshot(snapshot, "0".repeat(40)), /STATE_REF_IDENTITY_INVALID/);
});

test("backdated Git author and committer dates cannot make a recently verified commit appear expired", () => {
  const snapshot = makeSnapshot();
  const recentGitDates = new Date(SERVER_NOW - 1_000).toISOString();
  const oldVerified = {
    ...snapshot,
    commit: {
      ...snapshot.commit,
      author: { date: recentGitDates },
      committer: { date: recentGitDates },
    },
  };
  assert.equal(validateSnapshot(oldVerified, STATE_SHA).createdAt, BASE_TIME);

  const recentVerifiedAt = new Date(SERVER_NOW - 1_000).toISOString();
  const backdated = {
    ...snapshot,
    commit: {
      ...snapshot.commit,
      author: { date: new Date(BASE_TIME - 10 * LEASE_TTL_MS).toISOString() },
      committer: { date: new Date(BASE_TIME - 10 * LEASE_TTL_MS).toISOString() },
      verification: { verified: true, reason: "valid", verified_at: recentVerifiedAt },
    },
  };
  assert.throws(() => validateSnapshot(backdated, STATE_SHA), /STATE_LEASE_WINDOW_NOT_ELAPSED/);
});

test("lease age requires GitHub verified signature metadata with a valid server timestamp", () => {
  const snapshot = makeSnapshot();
  assert.throws(() => validateSnapshot({
    ...snapshot,
    commit: { ...snapshot.commit, verification: { ...snapshot.commit.verification, verified: false } },
  }, STATE_SHA), /STATE_COMMIT_VERIFICATION_INVALID/);
  assert.throws(() => validateSnapshot({
    ...snapshot,
    commit: { ...snapshot.commit, verification: { ...snapshot.commit.verification, reason: "unsigned" } },
  }, STATE_SHA), /STATE_COMMIT_VERIFICATION_INVALID/);
  assert.throws(() => validateSnapshot({
    ...snapshot,
    commit: { ...snapshot.commit, verification: { ...snapshot.commit.verification, verified_at: "invalid" } },
  }, STATE_SHA), /STATE_COMMIT_VERIFICATION_TIME_INVALID/);
  assert.throws(() => validateSnapshot({
    ...snapshot,
    commit: { ...snapshot.commit, verification: { ...snapshot.commit.verification, verified_at: new Date(SERVER_NOW + 1).toISOString() } },
  }, STATE_SHA), /STATE_COMMIT_VERIFICATION_TIME_INVALID/);
});

test("migration disables the mutation variable, appends one encrypted recovery commit, and preserves marker", async () => {
  const github = fakeGithub();
  const result = await applyMigration({ expectedHead: STATE_SHA, newKey: NEW_KEY, api: github.api, mode: "apply" });
  assert.equal(result.status, "MIGRATED");
  assert.equal(result.previousStateSha, STATE_SHA);
  assert.equal(result.stateSha, MIGRATED_SHA);
  assert.equal(result.mutationDisabled, true);
  assert.equal(result.activeClaims, 0);
  assert.equal(result.receipts, 0);
  assert.equal(github.refSha, MIGRATED_SHA);
  assert.equal(github.markerSha, MARKER_SHA);
  assert.equal(github.variables.get("NUSA_GITHUB_WIP_LEASE_ENABLED"), "false");
  const disableIndex = github.calls.findIndex((call) => call.method === "PUT" && call.path.endsWith("/NUSA_GITHUB_WIP_LEASE_ENABLED"));
  const refUpdateIndex = github.calls.findIndex((call) => call.method === "PATCH" && call.path === "/git/refs/heads/nusa-wip-lease-state");
  assert.ok(disableIndex >= 0 && refUpdateIndex > disableIndex);
  const newBlob = github.calls.find((call) => call.path === "/git/blobs" && call.method === "POST").body.content;
  assert.doesNotMatch(newBlob, /NUSA-PRIVATE-WORK-SENTINEL|codex\/private-work/);
  assert.throws(() => parseEncryptedState(newBlob, SERVER_NOW, OLD_KEY), /ENCRYPTED_PAYLOAD_INVALID/);
});

test("plan mode reads and validates without disabling mutation or writing Git objects", async () => {
  const github = fakeGithub();
  const result = await applyMigration({ expectedHead: STATE_SHA, newKey: NEW_KEY, api: github.api, mode: "plan" });
  assert.equal(result.status, "PLAN_VALID");
  assert.equal(result.mutationCurrentlyEnabled, true);
  assert.equal(result.mutationWillBeDisabledBeforeWrite, true);
  assert.equal(github.variables.get("NUSA_GITHUB_WIP_LEASE_ENABLED"), "true");
  assert.equal(github.calls.some((call) => ["POST", "PATCH", "PUT"].includes(call.method)), false);
});

test("failed non-fast-forward CAS leaves the marker intact and mutation disabled", async () => {
  const github = fakeGithub({ conflictOnPatch: true });
  await assert.rejects(applyMigration({ expectedHead: STATE_SHA, newKey: NEW_KEY, api: github.api, mode: "apply" }), /STATE_REF_UPDATE_FAILED_422/);
  assert.equal(github.refSha, STATE_SHA);
  assert.equal(github.markerSha, MARKER_SHA);
  assert.equal(github.variables.get("NUSA_GITHUB_WIP_LEASE_ENABLED"), "false");
});

test("migration stops before any write when read-only preflight fails", async () => {
  const github = fakeGithub({ preflightStatus: "FAIL" });
  await assert.rejects(applyMigration({ expectedHead: STATE_SHA, newKey: NEW_KEY, api: github.api, mode: "apply" }), /ACTIVATION_PREFLIGHT_REQUIRED/);
  assert.equal(github.refSha, STATE_SHA);
  assert.equal(github.variables.get("NUSA_GITHUB_WIP_LEASE_ENABLED"), "true");
  assert.equal(github.calls.some((call) => call.method === "POST" || call.method === "PATCH" || call.method === "PUT"), false);
});

test("migration rerun is idempotent only for the exact parent and recovery provenance", async () => {
  const github = fakeGithub();
  const first = await applyMigration({ expectedHead: STATE_SHA, newKey: NEW_KEY, api: github.api, mode: "apply" });
  const second = await applyMigration({ expectedHead: STATE_SHA, newKey: NEW_KEY, api: github.api, mode: "apply" });
  assert.equal(first.status, "MIGRATED");
  assert.equal(second.status, "ALREADY_APPLIED");
  assert.equal(second.stateSha, MIGRATED_SHA);
  assert.equal(github.calls.filter((call) => call.path === "/git/commits" && call.method === "POST").length, 1);
});

test("migration retry refuses an existing child when the bootstrap marker is no longer its ancestor", async () => {
  const github = fakeGithub();
  await applyMigration({ expectedHead: STATE_SHA, newKey: NEW_KEY, api: github.api, mode: "apply" });
  github.setMarkerDiverged(true);
  await assert.rejects(applyMigration({ expectedHead: STATE_SHA, newKey: NEW_KEY, api: github.api, mode: "apply" }), /STATE_HEAD_CHANGED/);
});
