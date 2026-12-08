#!/usr/bin/env node
"use strict";

const {
  STATE_BRANCH,
  STATE_PATH,
  MAX_STATE_BYTES,
  emptyState,
  mutateWithCompareAndSwap,
  parseState,
  serializeState,
  stateView,
} = require("./lib/github-wip-lease");

const API_VERSION = "2022-11-28";
const EXPECTED_REPOSITORY = "cinamoncandy/NUSA";
const API_BASE = "https://api.github.com";

function fail(code) {
  throw new Error(code);
}

function parseServerTime(response) {
  const raw = response.headers.get("date");
  const parsed = raw ? Date.parse(raw) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < Date.UTC(2020, 0, 1)) fail("TRUSTED_CLOCK_UNAVAILABLE");
  return parsed;
}

function parseConflictKeys(raw) {
  if (typeof raw !== "string" || raw.trim() === "") fail("CONFLICT_KEYS_INVALID");
  return raw.split(",").map((key) => key.trim());
}

function parseJsonBody(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    fail("GITHUB_RESPONSE_INVALID");
  }
}

function makeGithubStore({ token, repository, fetchImpl = fetch }) {
  if (typeof token !== "string" || token.length < 20) fail("GITHUB_TOKEN_MISSING");
  if (repository !== EXPECTED_REPOSITORY) fail("REPOSITORY_NOT_ALLOWED");
  const [owner, repo] = repository.split("/");

  async function call(path, method = "GET", body) {
    const response = await fetchImpl(`${API_BASE}/repos/${owner}/${repo}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": API_VERSION,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    const value = text ? parseJsonBody(text) : null;
    return { response, value };
  }

  async function requiredJson(path) {
    const { response, value } = await call(path);
    if (!response.ok || !value) fail(`GITHUB_READ_FAILED_${response.status}`);
    return value;
  }

  return {
    async read() {
      const { response, value } = await call(`/git/ref/heads/${STATE_BRANCH}`);
      const serverNow = parseServerTime(response);
      if (response.status === 404) return { sha: null, treeSha: null, state: emptyState(), serverNow };
      if (!response.ok || !value?.object?.sha || !/^[a-f0-9]{40}$/.test(value.object.sha)) fail(`STATE_REF_READ_FAILED_${response.status}`);
      if (value.ref !== `refs/heads/${STATE_BRANCH}`) fail("STATE_REF_IDENTITY_INVALID");
      const sha = value.object.sha;
      const commit = await requiredJson(`/git/commits/${sha}`);
      const treeSha = commit?.tree?.sha;
      if (commit?.sha !== sha || typeof treeSha !== "string" || !/^[a-f0-9]{40}$/.test(treeSha)) fail("STATE_TREE_INVALID");
      const tree = await requiredJson(`/git/trees/${treeSha}?recursive=1`);
      if (!Array.isArray(tree.tree) || tree.truncated === true) fail("STATE_TREE_INVALID");
      const stateEntries = tree.tree.filter((entry) => entry.path === STATE_PATH);
      if (tree.tree.length !== 1 || stateEntries.length !== 1 || stateEntries[0].type !== "blob"
        || stateEntries[0].mode !== "100644" || !/^[a-f0-9]{40}$/.test(stateEntries[0].sha)) fail("STATE_BLOB_MISSING_OR_AMBIGUOUS");
      const blob = await requiredJson(`/git/blobs/${stateEntries[0].sha}`);
      if (blob.encoding !== "base64" || typeof blob.content !== "string" || blob.content.length > MAX_STATE_BYTES * 2) fail("STATE_BLOB_INVALID");
      const encoded = blob.content.replace(/\s+/g, "");
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) fail("STATE_BLOB_INVALID");
      const bytes = Buffer.from(encoded, "base64");
      if (bytes.toString("base64") !== encoded || bytes.byteLength > MAX_STATE_BYTES) fail("STATE_BLOB_INVALID");
      const text = bytes.toString("utf8");
      const state = parseState(text, serverNow);
      return { sha, treeSha, state, serverNow };
    },
    async compareAndSwap(expectedSha, treeSha, nextState) {
      if (expectedSha !== null && (!/^[a-f0-9]{40}$/.test(expectedSha) || !/^[a-f0-9]{40}$/.test(treeSha ?? ""))) fail("STATE_COMPARE_SHA_INVALID");
      const serialized = serializeState(nextState);
      const { response: blobResponse, value: blob } = await call("/git/blobs", "POST", { content: serialized, encoding: "utf-8" });
      if (!blobResponse.ok || !/^[a-f0-9]{40}$/.test(blob?.sha ?? "")) fail(`STATE_BLOB_WRITE_FAILED_${blobResponse.status}`);

      const treeBody = {
        tree: [{ path: STATE_PATH, mode: "100644", type: "blob", sha: blob.sha }],
        ...(expectedSha === null ? {} : { base_tree: treeSha }),
      };
      const { response: treeResponse, value: tree } = await call("/git/trees", "POST", treeBody);
      if (!treeResponse.ok || !/^[a-f0-9]{40}$/.test(tree?.sha ?? "")) fail(`STATE_TREE_WRITE_FAILED_${treeResponse.status}`);

      const commitBody = { message: `WIP lease state generation ${nextState.generation}`, tree: tree.sha, parents: expectedSha === null ? [] : [expectedSha] };
      const { response: commitResponse, value: commit } = await call("/git/commits", "POST", commitBody);
      if (!commitResponse.ok || !/^[a-f0-9]{40}$/.test(commit?.sha ?? "")) fail(`STATE_COMMIT_WRITE_FAILED_${commitResponse.status}`);

      if (expectedSha === null) {
        const { response, value } = await call("/git/refs", "POST", { ref: `refs/heads/${STATE_BRANCH}`, sha: commit.sha });
        if (response.status === 422) return false;
        if (!response.ok || value?.object?.sha !== commit.sha) fail(`STATE_REF_CREATE_FAILED_${response.status}`);
        return true;
      }

      const { response, value } = await call(`/git/refs/heads/${STATE_BRANCH}`, "PATCH", { sha: commit.sha, force: false });
      if (response.status === 409 || response.status === 422) return false;
      if (!response.ok || value?.object?.sha !== commit.sha) fail(`STATE_REF_UPDATE_FAILED_${response.status}`);
      return true;
    },
  };
}

function assertInvocation(env) {
  if (env.GITHUB_REPOSITORY !== EXPECTED_REPOSITORY) fail("REPOSITORY_NOT_ALLOWED");
  if (!env.GITHUB_ACTOR || env.GITHUB_ACTOR !== env.GITHUB_REPOSITORY_OWNER) fail("OWNER_ONLY");
  if (env.GITHUB_REF !== "refs/heads/main") fail("MAIN_REF_REQUIRED");
  if (!/^[1-9][0-9]{0,19}$/.test(env.GITHUB_RUN_ID ?? "")) fail("WORKFLOW_RUN_ID_INVALID");
  if (!["status", "claim", "renew", "release"].includes(env.INPUT_OPERATION)) fail("OPERATION_INVALID");
  if (env.INPUT_OPERATION !== "status" && env.NUSA_GITHUB_WIP_LEASE_ENABLED !== "true") fail("MUTATION_DISABLED");
}

async function run(env = process.env, fetchImpl = fetch) {
  assertInvocation(env);
  const store = makeGithubStore({ token: env.GITHUB_TOKEN, repository: env.GITHUB_REPOSITORY, fetchImpl });
  if (env.INPUT_OPERATION === "status") {
    const snapshot = await store.read();
    return { operation: "status", stateBranchInitialized: snapshot.sha !== null, ...stateView(snapshot.state, snapshot.serverNow) };
  }

  const request = {
    operation: env.INPUT_OPERATION,
    requestId: env.GITHUB_RUN_ID,
    actor: env.GITHUB_ACTOR,
    ...(env.INPUT_OPERATION === "claim" ? {
      workItem: env.INPUT_WORK_ITEM,
      branch: env.INPUT_BRANCH,
      conflictKeys: parseConflictKeys(env.INPUT_CONFLICT_KEYS),
    } : { leaseId: env.INPUT_LEASE_ID }),
  };
  const result = await mutateWithCompareAndSwap(store, request, env.GITHUB_REPOSITORY_OWNER);
  const view = stateView(result.state, result.serverNow);
  const active = view.leases.some((lease) => lease.leaseId === result.receipt.leaseId);
  const resultCode = ["CLAIMED", "RENEWED"].includes(result.receipt.result) && !active
    ? "REPLAYED_NOT_ACTIVE"
    : result.receipt.result;
  return {
    operation: request.operation,
    stateBranchInitialized: true,
    result: resultCode,
    leaseId: result.receipt.leaseId,
    replayed: result.replayed,
    compareAndSwapAttempts: result.attempts,
    state: view,
  };
}

if (require.main === module) {
  run().then((result) => {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (result.result && !["CLAIMED", "RENEWED", "RELEASED"].includes(result.result)) process.exitCode = 1;
  }).catch((error) => {
    const code = typeof error?.message === "string" && /^[A-Z0-9_]+$/.test(error.message) ? error.message : "WIP_LEASE_FAILED";
    process.stderr.write(`::error::GitHub WIP/Lease refused: ${code}\n`);
    process.exitCode = 1;
  });
}

module.exports = { assertInvocation, makeGithubStore, parseServerTime, run };
