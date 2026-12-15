#!/usr/bin/env node
"use strict";

const { randomBytes } = require("node:crypto");
const {
  BOOTSTRAP_MARKER_BRANCH,
  KEY_LOSS_RECOVERY_SCHEMA_VERSION,
  LEASE_TTL_MS,
  MAX_ENCRYPTED_TEXT_BYTES,
  STATE_BRANCH,
  STATE_PATH,
  keyLossRecoveryState,
  parseEncryptedState,
  parseEncryptionKey,
  parseEnvelope,
  serializeEncryptedState,
  validateState,
} = require("./lib/github-wip-lease");
const { runPreflight } = require("./github-wip-lease-preflight");

const API_BASE = "https://api.github.com";
const API_VERSION = "2022-11-28";
const REPOSITORY = "cinamoncandy/NUSA";
const ENVIRONMENT = "nusa-wip-lease-state";
const MUTATION_VARIABLE = "NUSA_GITHUB_WIP_LEASE_ENABLED";
const PREFLIGHT_VARIABLE = "NUSA_GITHUB_WIP_LEASE_PREFLIGHT";
const BOOTSTRAP_VARIABLE = "NUSA_GITHUB_WIP_LEASE_BOOTSTRAP";
const APPROVAL_ID = "WO-OPS-20261214-GITHUB-WIP-KEY-LOSS-RECOVERY";
const RECOVERY_KEY_ENV = "NUSA_GITHUB_WIP_LEASE_NEW_ENCRYPTION_KEY";
const CLOCK_SAFETY_MARGIN_MS = 5 * 60 * 1000;

function fail(code) {
  throw new Error(code);
}

function parseArgs(argv) {
  let mode;
  let expectedHead;
  let approval;
  for (let index = 2; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--plan" || arg === "--apply") {
      if (mode) fail("MIGRATION_MODE_INVALID");
      mode = arg.slice(2);
    } else if (arg === "--expected-head") {
      expectedHead = argv[++index];
    } else if (arg === "--approval") {
      approval = argv[++index];
    } else fail("MIGRATION_ARGUMENT_INVALID");
  }
  if (!mode || !/^[a-f0-9]{40}$/.test(expectedHead ?? "") || approval !== APPROVAL_ID) fail("MIGRATION_ARGUMENT_INVALID");
  return { mode, expectedHead, approval };
}

function parseApiDate(response) {
  const value = Date.parse(response.headers.get("date") ?? "");
  if (!Number.isSafeInteger(value) || value < Date.UTC(2020, 0, 1)) fail("TRUSTED_CLOCK_UNAVAILABLE");
  return value;
}

function exactStateBlob(tree, blob, expectedBlobSha) {
  if (!Array.isArray(tree?.tree) || tree.truncated === true || tree.tree.length !== 1) fail("STATE_TREE_INVALID");
  const [entry] = tree.tree;
  if (entry.path !== STATE_PATH || entry.type !== "blob" || entry.mode !== "100644"
    || entry.sha !== expectedBlobSha || !/^[a-f0-9]{40}$/.test(entry.sha ?? "")) fail("STATE_BLOB_INVALID");
  if (blob?.encoding !== "base64" || typeof blob.content !== "string" || blob.content.length > MAX_ENCRYPTED_TEXT_BYTES * 2) fail("STATE_BLOB_INVALID");
  const encoded = blob.content.replace(/\s+/g, "");
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) fail("STATE_BLOB_INVALID");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded || bytes.byteLength > MAX_ENCRYPTED_TEXT_BYTES) fail("STATE_BLOB_INVALID");
  const ciphertext = bytes.toString("utf8");
  if (!Buffer.from(ciphertext, "utf8").equals(bytes)) fail("STATE_BLOB_INVALID");
  parseEnvelope(ciphertext, "state");
  return ciphertext;
}

function validateSnapshot(snapshot, expectedHead, safetyMarginMs = CLOCK_SAFETY_MARGIN_MS) {
  if (!/^[a-f0-9]{40}$/.test(expectedHead ?? "")
    || snapshot.stateRef?.ref !== `refs/heads/${STATE_BRANCH}`
    || snapshot.stateRef.object?.sha !== expectedHead
    || snapshot.markerRef?.ref !== `refs/heads/${BOOTSTRAP_MARKER_BRANCH}`
    || !/^[a-f0-9]{40}$/.test(snapshot.markerRef.object?.sha ?? "")) fail("STATE_REF_IDENTITY_INVALID");
  const stateCommit = snapshot.commit;
  if (stateCommit?.sha !== expectedHead || stateCommit.tree?.sha !== snapshot.tree?.sha
    || !Array.isArray(stateCommit.parents) || stateCommit.parents.length > 1) fail("STATE_COMMIT_INVALID");
  // Git author/committer dates are supplied by the commit creator and can be backdated.
  // Only use GitHub's server-side verification timestamp from a valid signed commit.
  const verification = stateCommit.verification;
  const createdAt = Date.parse(verification?.verified_at ?? "");
  if (verification?.verified !== true || verification.reason !== "valid") fail("STATE_COMMIT_VERIFICATION_INVALID");
  if (!Number.isSafeInteger(createdAt) || createdAt < Date.UTC(2020, 0, 1) || createdAt > snapshot.serverNow) fail("STATE_COMMIT_VERIFICATION_TIME_INVALID");
  if (snapshot.serverNow - createdAt < LEASE_TTL_MS + safetyMarginMs) fail("STATE_LEASE_WINDOW_NOT_ELAPSED");
  if (!snapshot.markerIsAncestor) fail("STATE_BOOTSTRAP_MARKER_NOT_ANCESTOR");
  const ciphertext = exactStateBlob(snapshot.tree, snapshot.blob, snapshot.stateBlobSha);
  return { ciphertext, createdAt, serverNow: snapshot.serverNow };
}

function readRecoveryState(ciphertext, key, now) {
  const state = parseEncryptedState(ciphertext, now, key);
  if (state.schemaVersion !== KEY_LOSS_RECOVERY_SCHEMA_VERSION
    || state.activeLeases.length !== 0 || state.receipts.length !== 0) fail("RECOVERY_STATE_INVALID");
  return state;
}

function makeApi({ token, fetchImpl = fetch, preflightImpl = runPreflight }) {
  if (typeof token !== "string" || token.length < 20) fail("GITHUB_TOKEN_MISSING");

  async function call(path, method = "GET", body) {
    const response = await fetchImpl(`${API_BASE}/repos/${REPOSITORY}${path}`, {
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
    let value = null;
    if (text) {
      try { value = JSON.parse(text); }
      catch { fail("GITHUB_RESPONSE_INVALID"); }
    }
    return { response, value };
  }

  async function required(path) {
    const result = await call(path);
    if (!result.response.ok || !result.value) fail(`GITHUB_READ_FAILED_${result.response.status}`);
    return result;
  }

  async function environmentVariable(name) {
    const result = await call(`/environments/${ENVIRONMENT}/variables/${name}`);
    if (result.response.status === 404) return null;
    if (!result.response.ok || result.value?.name !== name || typeof result.value?.value !== "string") fail(`ENVIRONMENT_VARIABLE_READ_FAILED_${result.response.status}`);
    return result.value.value;
  }

  async function ensureMutationDisabled() {
    const environment = await call(`/environments/${ENVIRONMENT}`);
    if (!environment.response.ok || environment.value?.name !== ENVIRONMENT) fail("PROTECTED_ENVIRONMENT_REQUIRED");
    if (await environmentVariable(PREFLIGHT_VARIABLE) !== "true") fail("ACTIVATION_PREFLIGHT_REQUIRED");
    const bootstrap = await environmentVariable(BOOTSTRAP_VARIABLE);
    if (bootstrap !== null && bootstrap !== "false") fail("BOOTSTRAP_VARIABLE_MUST_BE_ABSENT");
    const value = await environmentVariable(MUTATION_VARIABLE);
    if (value === null || value === "false") return;
    if (value !== "true") fail("MUTATION_VARIABLE_INVALID");
    const updated = await call(`/environments/${ENVIRONMENT}/variables/${MUTATION_VARIABLE}`, "PUT", { name: MUTATION_VARIABLE, value: "false" });
    if (!updated.response.ok || (updated.response.status !== 204
      && (updated.value?.name !== MUTATION_VARIABLE || updated.value?.value !== "false"))) fail(`MUTATION_DISABLE_FAILED_${updated.response.status}`);
    if (await environmentVariable(MUTATION_VARIABLE) !== "false") fail("MUTATION_DISABLE_UNVERIFIED");
  }

  async function snapshot(expectedHead) {
    const refResult = await call(`/git/ref/heads/${STATE_BRANCH}`);
    const serverNow = parseApiDate(refResult.response);
    if (!refResult.response.ok || refResult.value?.ref !== `refs/heads/${STATE_BRANCH}`) fail(`STATE_REF_READ_FAILED_${refResult.response.status}`);
    const stateSha = refResult.value.object?.sha;
    if (!/^[a-f0-9]{40}$/.test(stateSha ?? "")) fail("STATE_REF_IDENTITY_INVALID");
    const marker = await required(`/git/ref/heads/${BOOTSTRAP_MARKER_BRANCH}`);
    if (marker.value?.ref !== `refs/heads/${BOOTSTRAP_MARKER_BRANCH}` || !/^[a-f0-9]{40}$/.test(marker.value.object?.sha ?? "")) fail("STATE_MARKER_READ_FAILED");

    const commitResult = await required(`/git/commits/${stateSha}`);
    const commit = commitResult.value;
    if (commit?.sha !== stateSha || !/^[a-f0-9]{40}$/.test(commit.tree?.sha ?? "")) fail("STATE_COMMIT_INVALID");
    const treeResult = await required(`/git/trees/${commit.tree.sha}?recursive=1`);
    const stateEntry = Array.isArray(treeResult.value.tree) ? treeResult.value.tree.find((entry) => entry.path === STATE_PATH) : null;
    if (!stateEntry || treeResult.value.tree.length !== 1) fail("STATE_TREE_INVALID");
    const blobResult = await required(`/git/blobs/${stateEntry.sha}`);
    const markerAncestor = await required(`/compare/${marker.value.object.sha}...${stateSha}`);
    const markerIsAncestor = markerAncestor.value?.status === "ahead" || markerAncestor.value?.status === "identical";
    const result = {
      stateRef: refResult.value,
      markerRef: marker.value,
      commit,
      tree: treeResult.value,
      blob: blobResult.value,
      stateBlobSha: stateEntry.sha,
      markerIsAncestor,
      serverNow,
    };
    if (expectedHead && stateSha !== expectedHead) {
      return { ...result, headMismatch: true };
    }
    return result;
  }

  async function verifyPreflight() {
    const result = await preflightImpl({ token, repository: REPOSITORY, environment: ENVIRONMENT, fetchImpl });
    if (result?.status !== "PASS") fail("ACTIVATION_PREFLIGHT_REQUIRED");
    return result;
  }

  return { call, required, environmentVariable, ensureMutationDisabled, snapshot, verifyPreflight };
}

async function applyMigration({ expectedHead, newKey, api, mode }) {
  parseEncryptionKey(newKey);
  await api.verifyPreflight();
  let before = await api.snapshot(expectedHead);
  if (before.headMismatch) {
    const currentSha = before.stateRef.object.sha;
    const commit = before.commit;
    if (before.markerIsAncestor && commit.sha === currentSha && commit.parents?.length === 1 && commit.parents[0].sha === expectedHead) {
      const ciphertext = exactStateBlob(before.tree, before.blob, before.stateBlobSha);
      const state = readRecoveryState(ciphertext, newKey, before.serverNow);
      if (state.recovery.previousStateSha === expectedHead) {
        await api.ensureMutationDisabled();
        return { status: "ALREADY_APPLIED", stateSha: currentSha, mutationDisabled: true };
      }
    }
    fail("STATE_HEAD_CHANGED");
  }
  const checked = validateSnapshot(before, expectedHead);
  if (mode === "plan") {
    const mutationValue = await api.environmentVariable(MUTATION_VARIABLE);
    if (mutationValue !== null && mutationValue !== "true" && mutationValue !== "false") fail("MUTATION_VARIABLE_INVALID");
    return {
      status: "PLAN_VALID",
      expectedHead,
      stateCreatedAt: new Date(checked.createdAt).toISOString(),
      observedAt: new Date(checked.serverNow).toISOString(),
      leaseExpiryWindowElapsed: true,
      mutationCurrentlyEnabled: mutationValue === "true",
      mutationWillBeDisabledBeforeWrite: true,
    };
  }

  await api.ensureMutationDisabled();
  before = await api.snapshot(expectedHead);
  const verified = validateSnapshot(before, expectedHead);
  if (await api.environmentVariable(MUTATION_VARIABLE) === "true") fail("MUTATION_DISABLE_UNVERIFIED");
  const migrationId = randomBytes(16).toString("hex");
  const epoch = randomBytes(16).toString("hex");
  const state = keyLossRecoveryState({ previousStateSha: expectedHead, migrationId, epoch, migratedAt: verified.serverNow });
  validateState(state, verified.serverNow);
  const serialized = serializeEncryptedState(state, newKey);
  const blobResult = await api.call("/git/blobs", "POST", { content: serialized, encoding: "utf-8" });
  if (!blobResult.response.ok || !/^[a-f0-9]{40}$/.test(blobResult.value?.sha ?? "")) fail(`STATE_BLOB_WRITE_FAILED_${blobResult.response.status}`);
  const treeResult = await api.call("/git/trees", "POST", {
    base_tree: before.tree.sha,
    tree: [{ path: STATE_PATH, mode: "100644", type: "blob", sha: blobResult.value.sha }],
  });
  if (!treeResult.response.ok || !/^[a-f0-9]{40}$/.test(treeResult.value?.sha ?? "")) fail(`STATE_TREE_WRITE_FAILED_${treeResult.response.status}`);
  const commitResult = await api.call("/git/commits", "POST", {
    message: "Migrate encrypted WIP lease state after key loss",
    tree: treeResult.value.sha,
    parents: [expectedHead],
  });
  if (!commitResult.response.ok || !/^[a-f0-9]{40}$/.test(commitResult.value?.sha ?? "")) fail(`STATE_COMMIT_WRITE_FAILED_${commitResult.response.status}`);
  const updated = await api.call(`/git/refs/heads/${STATE_BRANCH}`, "PATCH", { sha: commitResult.value.sha, force: false });
  if (!updated.response.ok || updated.value?.object?.sha !== commitResult.value.sha) fail(`STATE_REF_UPDATE_FAILED_${updated.response.status}`);

  const after = await api.snapshot(commitResult.value.sha);
  if (after.headMismatch || after.markerRef.object.sha !== before.markerRef.object.sha
    || after.commit.parents?.length !== 1 || after.commit.parents[0].sha !== expectedHead) fail("MIGRATED_STATE_REF_VERIFY_FAILED");
  const migratedCiphertext = exactStateBlob(after.tree, after.blob, after.stateBlobSha);
  const migratedState = readRecoveryState(migratedCiphertext, newKey, after.serverNow);
  if (migratedState.recovery.previousStateSha !== expectedHead
    || migratedState.recovery.migrationId !== migrationId
    || migratedState.epoch !== epoch
    || migratedState.updatedAt !== verified.serverNow) fail("MIGRATED_STATE_VERIFY_FAILED");
  if (await api.environmentVariable(MUTATION_VARIABLE) !== "false") fail("MUTATION_DISABLE_UNVERIFIED");
  return {
    status: "MIGRATED",
    previousStateSha: expectedHead,
    stateSha: commitResult.value.sha,
    mutationDisabled: true,
    secretReplacementRequired: true,
    activeClaims: migratedState.activeLeases.length,
    receipts: migratedState.receipts.length,
  };
}

async function main(argv = process.argv, env = process.env, fetchImpl = fetch) {
  const args = parseArgs(argv);
  if (env.GITHUB_REPOSITORY !== REPOSITORY) fail("REPOSITORY_NOT_ALLOWED");
  const newKey = env[RECOVERY_KEY_ENV];
  if (typeof newKey !== "string") fail("RECOVERY_KEY_MISSING");
  const api = makeApi({ token: env.GITHUB_TOKEN, fetchImpl });
  const result = await applyMigration({ expectedHead: args.expectedHead, newKey, api, mode: args.mode });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (require.main === module) {
  main().catch((error) => {
    const code = typeof error?.message === "string" && /^[A-Z0-9_]+$/.test(error.message) ? error.message : "WIP_LEASE_MIGRATION_FAILED";
    process.stderr.write(`::error::GitHub WIP/Lease key-loss migration refused: ${code}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  APPROVAL_ID,
  CLOCK_SAFETY_MARGIN_MS,
  applyMigration,
  exactStateBlob,
  main,
  makeApi,
  parseArgs,
  readRecoveryState,
  validateSnapshot,
};
