#!/usr/bin/env node
"use strict";

const {
  STATE_BRANCH,
  STATE_PATH,
  BOOTSTRAP_MARKER_BRANCH,
  MAX_ENCRYPTED_TEXT_BYTES,
  ENCRYPTION_SECRET_NAME,
  emptyState,
  encryptJson,
  decryptJson,
  mutateWithCompareAndSwap,
  parseEncryptionKey,
  parseEncryptedState,
  prepareRequest,
  openRequest,
  serializeEncryptedState,
  stateView,
} = require("./lib/github-wip-lease");
const { readFileSync } = require("node:fs");

const API_VERSION = "2022-11-28";
const EXPECTED_REPOSITORY = "cinamoncandy/NUSA";
const API_BASE = "https://api.github.com";
const MAX_REQUEST_ENVELOPE_BYTES = 64 * 1024;

function fail(code) {
  throw new Error(code);
}

function parseServerTime(response) {
  const raw = response.headers.get("date");
  const parsed = raw ? Date.parse(raw) : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < Date.UTC(2020, 0, 1)) fail("TRUSTED_CLOCK_UNAVAILABLE");
  return parsed;
}

function parseJsonBody(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    fail("GITHUB_RESPONSE_INVALID");
  }
}

function makeGithubStore({ token, repository, encryptionKey, fetchImpl = fetch }) {
  if (typeof token !== "string" || token.length < 20) fail("GITHUB_TOKEN_MISSING");
  if (repository !== EXPECTED_REPOSITORY) fail("REPOSITORY_NOT_ALLOWED");
  parseEncryptionKey(encryptionKey);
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
    async read({ allowUninitialized = false } = {}) {
      const { response, value } = await call(`/git/ref/heads/${STATE_BRANCH}`);
      const serverNow = parseServerTime(response);
      async function markerPresent() {
        const marker = await call(`/git/ref/heads/${BOOTSTRAP_MARKER_BRANCH}`);
        if (marker.response.status === 404) return false;
        if (!marker.response.ok
          || marker.value?.ref !== `refs/heads/${BOOTSTRAP_MARKER_BRANCH}`
          || !/^[a-f0-9]{40}$/.test(marker.value?.object?.sha ?? "")) fail(`STATE_MARKER_READ_FAILED_${marker.response.status}`);
        return true;
      }
      if (response.status === 404) {
        if (await markerPresent()) fail("STATE_REF_MISSING_AFTER_BOOTSTRAP");
        if (!allowUninitialized) fail("STATE_REF_MISSING");
        return { sha: null, treeSha: null, state: emptyState(), serverNow };
      }
      if (!response.ok || !value?.object?.sha || !/^[a-f0-9]{40}$/.test(value.object.sha)) fail(`STATE_REF_READ_FAILED_${response.status}`);
      if (value.ref !== `refs/heads/${STATE_BRANCH}`) fail("STATE_REF_IDENTITY_INVALID");
      if (!(await markerPresent())) fail("STATE_BOOTSTRAP_MARKER_MISSING");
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
      if (blob.encoding !== "base64" || typeof blob.content !== "string" || blob.content.length > MAX_ENCRYPTED_TEXT_BYTES * 2) fail("STATE_BLOB_INVALID");
      const encoded = blob.content.replace(/\s+/g, "");
      if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) fail("STATE_BLOB_INVALID");
      const bytes = Buffer.from(encoded, "base64");
      if (bytes.toString("base64") !== encoded || bytes.byteLength > MAX_ENCRYPTED_TEXT_BYTES) fail("STATE_BLOB_INVALID");
      const text = bytes.toString("utf8");
      const state = parseEncryptedState(text, serverNow, encryptionKey);
      return { sha, treeSha, state, serverNow };
    },
    async compareAndSwap(expectedSha, treeSha, nextState) {
      if (expectedSha !== null && (!/^[a-f0-9]{40}$/.test(expectedSha) || !/^[a-f0-9]{40}$/.test(treeSha ?? ""))) fail("STATE_COMPARE_SHA_INVALID");
      const serialized = serializeEncryptedState(nextState, encryptionKey);
      const { response: blobResponse, value: blob } = await call("/git/blobs", "POST", { content: serialized, encoding: "utf-8" });
      if (!blobResponse.ok || !/^[a-f0-9]{40}$/.test(blob?.sha ?? "")) fail(`STATE_BLOB_WRITE_FAILED_${blobResponse.status}`);

      const treeBody = {
        tree: [{ path: STATE_PATH, mode: "100644", type: "blob", sha: blob.sha }],
        ...(expectedSha === null ? {} : { base_tree: treeSha }),
      };
      const { response: treeResponse, value: tree } = await call("/git/trees", "POST", treeBody);
      if (!treeResponse.ok || !/^[a-f0-9]{40}$/.test(tree?.sha ?? "")) fail(`STATE_TREE_WRITE_FAILED_${treeResponse.status}`);

      const commitBody = { message: "Update encrypted WIP lease state", tree: tree.sha, parents: expectedSha === null ? [] : [expectedSha] };
      const { response: commitResponse, value: commit } = await call("/git/commits", "POST", commitBody);
      if (!commitResponse.ok || !/^[a-f0-9]{40}$/.test(commit?.sha ?? "")) fail(`STATE_COMMIT_WRITE_FAILED_${commitResponse.status}`);

      if (expectedSha === null) {
        const { response, value } = await call("/git/refs", "POST", { ref: `refs/heads/${STATE_BRANCH}`, sha: commit.sha });
        if (response.status === 422) return false;
        if (!response.ok || value?.object?.sha !== commit.sha) fail(`STATE_REF_CREATE_FAILED_${response.status}`);
        const marker = await call("/git/refs", "POST", { ref: `refs/heads/${BOOTSTRAP_MARKER_BRANCH}`, sha: commit.sha });
        const markerOk = marker.response.ok
          && marker.value?.ref === `refs/heads/${BOOTSTRAP_MARKER_BRANCH}`
          && marker.value?.object?.sha === commit.sha;
        if (!markerOk) {
          const rollback = await call(`/git/refs/heads/${STATE_BRANCH}`, "DELETE");
          if (!rollback.response.ok) fail("BOOTSTRAP_MARKER_WRITE_FAILED_ROLLBACK_FAILED");
          if (marker.response.status === 422) fail("STATE_REF_MISSING_AFTER_BOOTSTRAP");
          fail(`BOOTSTRAP_MARKER_WRITE_FAILED_${marker.response.status}`);
        }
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
  if (!env.GITHUB_TRIGGERING_ACTOR || env.GITHUB_TRIGGERING_ACTOR !== env.GITHUB_REPOSITORY_OWNER) fail("OWNER_ONLY");
  if (env.GITHUB_REF !== "refs/heads/main") fail("MAIN_REF_REQUIRED");
  if (!/^[1-9][0-9]{0,19}$/.test(env.GITHUB_RUN_ID ?? "")) fail("WORKFLOW_RUN_ID_INVALID");
  if (typeof env.INPUT_REQUEST_ENVELOPE !== "string" || env.INPUT_REQUEST_ENVELOPE.length === 0) fail("REQUEST_ENVELOPE_REQUIRED");
  parseEncryptionKey(env.NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY);
}

async function run(env = process.env, fetchImpl = fetch) {
  const executionEnv = env.INPUT_REQUEST_ENVELOPE
    ? env
    : { ...env, INPUT_REQUEST_ENVELOPE: readRequestEnvelopeFromEvent(env.GITHUB_EVENT_PATH) };
  assertInvocation(executionEnv);
  const encryptionKey = executionEnv.NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY;
  const request = openRequest(executionEnv.INPUT_REQUEST_ENVELOPE, encryptionKey, executionEnv.GITHUB_ACTOR);
  if (request.operation !== "status" && executionEnv.NUSA_GITHUB_WIP_LEASE_ENABLED !== "true") fail("MUTATION_DISABLED");
  if (request.operation !== "status" && executionEnv.NUSA_GITHUB_WIP_LEASE_PREFLIGHT !== "true") fail("ACTIVATION_PREFLIGHT_REQUIRED");
  const store = makeGithubStore({ token: executionEnv.GITHUB_TOKEN, repository: executionEnv.GITHUB_REPOSITORY, encryptionKey, fetchImpl });
  if (request.operation === "status") {
    const snapshot = await store.read({ allowUninitialized: true });
    const result = { operation: "status", stateBranchInitialized: snapshot.sha !== null, ...stateView(snapshot.state, snapshot.serverNow) };
    return { envelope: encryptJson(result, encryptionKey, "receipt"), success: true };
  }

  const allowInitialStateCreation = request.operation === "claim"
    && executionEnv.NUSA_GITHUB_WIP_LEASE_BOOTSTRAP === "true";
  const result = await mutateWithCompareAndSwap(store, request, executionEnv.GITHUB_REPOSITORY_OWNER, {
    allowUninitialized: allowInitialStateCreation,
  });
  const view = stateView(result.state, result.serverNow);
  const active = view.leases.some((lease) => lease.leaseId === result.receipt.leaseId);
  const resultCode = ["CLAIMED", "RENEWED"].includes(result.receipt.result) && !active
    ? "REPLAYED_NOT_ACTIVE"
    : result.receipt.result;
  const envelope = encryptJson({
    operation: request.operation,
    stateBranchInitialized: true,
    result: resultCode,
    leaseId: result.receipt.leaseId,
    replayed: result.replayed,
    compareAndSwapAttempts: result.attempts,
    state: view,
  }, encryptionKey, "receipt");
  return { envelope, success: ["CLAIMED", "RENEWED", "RELEASED"].includes(resultCode) };
}

async function readStdin(maxBytes = MAX_ENCRYPTED_TEXT_BYTES) {
  const chunks = [];
  let byteLength = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    byteLength += bytes.byteLength;
    if (byteLength > maxBytes) fail("INPUT_TOO_LARGE");
    chunks.push(bytes);
  }
  const input = Buffer.concat(chunks).toString("utf8");
  return input.trimEnd();
}

const MAX_REQUEST_TEXT_BYTES = 32 * 1024;

function readRequestEnvelopeFromEvent(eventPath) {
  if (typeof eventPath !== "string" || eventPath.length === 0) fail("EVENT_PATH_REQUIRED");
  let event;
  try {
    event = JSON.parse(readFileSync(eventPath, "utf8"));
  } catch {
    fail("WORKFLOW_EVENT_INVALID");
  }
  const envelope = event?.inputs?.request_envelope;
  if (typeof envelope !== "string" || envelope.length === 0
    || Buffer.byteLength(envelope, "utf8") > MAX_REQUEST_ENVELOPE_BYTES) fail("REQUEST_ENVELOPE_REQUIRED");
  return envelope;
}

async function main(argv = process.argv, env = process.env) {
  const command = argv[2];
  if (command === "prepare-request") {
    let input;
    try { input = JSON.parse(await readStdin(MAX_REQUEST_TEXT_BYTES)); }
    catch { fail("REQUEST_JSON_INVALID"); }
    const envelope = prepareRequest(input, env[ENCRYPTION_SECRET_NAME]);
    process.stdout.write(envelope);
    return;
  }
  if (command === "decrypt-response") {
    const envelope = await readStdin();
    const response = decryptJson(envelope, env[ENCRYPTION_SECRET_NAME], "receipt");
    process.stdout.write(`${JSON.stringify(response, null, 2)}\n`);
    return;
  }
  if (command) fail("COMMAND_INVALID");
  const result = await run(env);
  process.stdout.write(result.envelope);
  if (!result.success) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    const code = typeof error?.message === "string" && /^[A-Z0-9_]+$/.test(error.message) ? error.message : "WIP_LEASE_FAILED";
    process.stderr.write(`::error::GitHub WIP/Lease refused: ${code}\n`);
    process.exitCode = 1;
  });
}

module.exports = { assertInvocation, makeGithubStore, main, parseServerTime, readRequestEnvelopeFromEvent, run };
