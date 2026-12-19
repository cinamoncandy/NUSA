"use strict";

const {
  BOOTSTRAP_MARKER_BRANCH,
  ENCRYPTION_SECRET_NAME,
  MAX_ENCRYPTED_TEXT_BYTES,
  STATE_BRANCH,
  STATE_PATH,
  parseEncryptedState,
  parseEncryptionKey,
} = require("./lib/github-wip-lease");

const API_BASE = "https://api.github.com";
const API_VERSION = "2022-11-28";
const REPOSITORY = "cinamoncandy/NUSA";
const REPOSITORY_ID = "1296492411";
const OWNER = "cinamoncandy";
const MAX_API_RESPONSE_BYTES = Math.ceil(MAX_ENCRYPTED_TEXT_BYTES * 4 / 3) + 256 * 1024;
const ALLOWED_RESULTS = new Set(["STATE_DECRYPTABLE", "STATE_UNREADABLE", "FAIL_CLOSED"]);
const SHA = /^[a-f0-9]{40}$/;

function failClosed() {
  throw new Error("FAIL_CLOSED");
}

function assertInvocation(env) {
  if (env.GITHUB_REPOSITORY !== REPOSITORY
    || env.GITHUB_REPOSITORY_ID !== REPOSITORY_ID
    || env.GITHUB_REPOSITORY_OWNER !== OWNER
    || env.GITHUB_EVENT_NAME !== "workflow_dispatch"
    || env.GITHUB_REF !== "refs/heads/main"
    || env.GITHUB_ACTOR !== OWNER
    || env.GITHUB_TRIGGERING_ACTOR !== OWNER
    || env.NUSA_GITHUB_WIP_LEASE_ENABLED !== "false"
    || !/^[1-9][0-9]{0,19}$/.test(env.GITHUB_RUN_ID ?? "")
    || typeof env.GITHUB_TOKEN !== "string"
    || env.GITHUB_TOKEN.length < 20) failClosed();

  parseEncryptionKey(env[ENCRYPTION_SECRET_NAME]);
}

function trustedServerTime(response) {
  const value = Date.parse(response.headers.get("date") ?? "");
  if (!Number.isSafeInteger(value) || value < Date.UTC(2020, 0, 1)) failClosed();
  return value;
}

async function readJsonBody(response) {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_API_RESPONSE_BYTES) failClosed();
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_API_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        failClosed();
      }
      chunks.push(Buffer.from(value));
    }
  } catch {
    failClosed();
  }
  const bytes = Buffer.concat(chunks, totalBytes);
  const raw = bytes.toString("utf8");
  if (!Buffer.from(raw, "utf8").equals(bytes)) failClosed();
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    failClosed();
  }
}

function createReadOnlyApi({ token, fetchImpl }) {
  async function get(path) {
    if (typeof path !== "string" || !path.startsWith("/")) failClosed();
    const response = await fetchImpl(`${API_BASE}/repos/${REPOSITORY}${path}`, {
      method: "GET",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "x-github-api-version": API_VERSION,
      },
      signal: AbortSignal.timeout(15_000),
    });
    const value = await readJsonBody(response);
    return { response, value };
  }

  async function requiredJson(path) {
    const result = await get(path);
    if (!result.response.ok || !result.value || typeof result.value !== "object") failClosed();
    return result;
  }

  return { get, requiredJson };
}

async function readRef(api, branch) {
  const expectedRef = `refs/heads/${branch}`;
  const { response, value } = await api.get(`/git/ref/heads/${branch}`);
  if (!response.ok || value?.ref !== expectedRef || value.object?.type !== "commit" || !SHA.test(value.object?.sha ?? "")) failClosed();
  return value.object.sha;
}

function decodeStateBlob(blob) {
  if (blob?.encoding !== "base64" || typeof blob.content !== "string"
    || blob.content.length > MAX_ENCRYPTED_TEXT_BYTES * 2) failClosed();
  const encoded = blob.content.replace(/\s+/g, "");
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    throw new Error("STATE_UNREADABLE");
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded || bytes.byteLength > MAX_ENCRYPTED_TEXT_BYTES) {
    throw new Error("STATE_UNREADABLE");
  }
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw new Error("STATE_UNREADABLE");
  return text;
}

async function readAndValidateState(api, stateSha, markerSha, key, serverNow) {
  const commitResult = await api.requiredJson(`/git/commits/${stateSha}`);
  const commit = commitResult.value;
  if (commit.sha !== stateSha || !SHA.test(commit.tree?.sha ?? "")
    || !Array.isArray(commit.parents) || commit.parents.length > 1
    || commit.parents.some((parent) => !SHA.test(parent?.sha ?? ""))) failClosed();

  const treeResult = await api.requiredJson(`/git/trees/${commit.tree.sha}?recursive=1`);
  const entries = treeResult.value.tree;
  if (treeResult.value.sha !== commit.tree.sha || !Array.isArray(entries)
    || treeResult.value.truncated !== false || entries.length !== 1) failClosed();
  const [entry] = entries;
  if (entry.path !== STATE_PATH || entry.type !== "blob" || entry.mode !== "100644" || !SHA.test(entry.sha ?? "")) failClosed();

  const blobResult = await api.requiredJson(`/git/blobs/${entry.sha}`);
  if (blobResult.value.sha !== entry.sha) failClosed();

  const compareResult = await api.requiredJson(`/compare/${markerSha}...${stateSha}`);
  const comparison = compareResult.value;
  if (!(["ahead", "identical"].includes(comparison.status)
    && comparison.base_commit?.sha === markerSha
    && comparison.merge_base_commit?.sha === markerSha)) failClosed();

  let ciphertext;
  try {
    ciphertext = decodeStateBlob(blobResult.value);
  } catch (error) {
    if (error?.message === "STATE_UNREADABLE") throw error;
    failClosed();
  }
  try {
    parseEncryptedState(ciphertext, serverNow, key);
  } catch {
    throw new Error("STATE_UNREADABLE");
  }
}

async function probe(env = process.env, fetchImpl = fetch) {
  try {
    assertInvocation(env);
    const key = env[ENCRYPTION_SECRET_NAME];
    const api = createReadOnlyApi({ token: env.GITHUB_TOKEN, fetchImpl });

    const stateRefPath = `/git/ref/heads/${STATE_BRANCH}`;
    const initialState = await api.get(stateRefPath);
    const serverNow = trustedServerTime(initialState.response);
    if (!initialState.response.ok
      || initialState.value?.ref !== `refs/heads/${STATE_BRANCH}`
      || initialState.value.object?.type !== "commit"
      || !SHA.test(initialState.value.object?.sha ?? "")) failClosed();
    const stateSha = initialState.value.object.sha;
    const markerSha = await readRef(api, BOOTSTRAP_MARKER_BRANCH);

    await readAndValidateState(api, stateSha, markerSha, key, serverNow);

    const [stateShaAfter, markerShaAfter] = await Promise.all([
      readRef(api, STATE_BRANCH),
      readRef(api, BOOTSTRAP_MARKER_BRANCH),
    ]);
    if (stateShaAfter !== stateSha || markerShaAfter !== markerSha) failClosed();
    return "STATE_DECRYPTABLE";
  } catch (error) {
    return error?.message === "STATE_UNREADABLE" ? "STATE_UNREADABLE" : "FAIL_CLOSED";
  }
}

async function main(env = process.env, fetchImpl = fetch, output = process.stdout) {
  const result = await probe(env, fetchImpl);
  output.write(`${ALLOWED_RESULTS.has(result) ? result : "FAIL_CLOSED"}\n`);
  return result === "FAIL_CLOSED" ? 1 : 0;
}

if (require.main === module) {
  main().then((exitCode) => { process.exitCode = exitCode; }).catch(() => {
    process.stdout.write("FAIL_CLOSED\n");
    process.exitCode = 1;
  });
}

module.exports = { MAX_API_RESPONSE_BYTES, main, probe };
