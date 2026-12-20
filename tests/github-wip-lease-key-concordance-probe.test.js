"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  BOOTSTRAP_MARKER_BRANCH,
  MAX_ENCRYPTED_TEXT_BYTES,
  STATE_BRANCH,
  STATE_PATH,
  emptyState,
  serializeEncryptedState,
} = require("../scripts/lib/github-wip-lease.js");
const {
  MAX_API_RESPONSE_BYTES,
  main,
  probe,
} = require("../scripts/github-wip-lease-key-concordance-probe.js");

const KEY = Buffer.alloc(32, 0x11).toString("base64");
const WRONG_KEY = Buffer.alloc(32, 0x22).toString("base64");
const STATE_SHA = "a".repeat(40);
const MARKER_SHA = "b".repeat(40);
const PARENT_SHA = "c".repeat(40);
const TREE_SHA = "d".repeat(40);
const BLOB_SHA = "e".repeat(40);
const SERVER_NOW = Date.parse("2026-12-19T12:00:00.000Z");
const ENCRYPTED_EMPTY_STATE = serializeEncryptedState(emptyState(), KEY);

function invocation(overrides = {}) {
  return {
    GITHUB_REPOSITORY: "cinamoncandy/NUSA",
    GITHUB_REPOSITORY_ID: "1296492411",
    GITHUB_REPOSITORY_OWNER: "cinamoncandy",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_ACTOR: "cinamoncandy",
    GITHUB_TRIGGERING_ACTOR: "cinamoncandy",
    GITHUB_RUN_ID: "50700000001",
    GITHUB_TOKEN: `ghs_${"t".repeat(40)}`,
    NUSA_GITHUB_WIP_LEASE_ENABLED: "false",
    NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY: KEY,
    ...overrides,
  };
}

function apiResponse(value, status = 200, includeDate = true) {
  const headers = { "content-type": "application/json" };
  if (includeDate) headers.date = new Date(SERVER_NOW).toUTCString();
  return new Response(JSON.stringify(value), { status, headers });
}

function fakeGitHub(options = {}) {
  const calls = [];
  const stateBlobText = options.stateBlobText ?? ENCRYPTED_EMPTY_STATE;
  const blobContent = options.blobContent ?? Buffer.from(stateBlobText, "utf8").toString("base64");
  const reply = (value, status = 200) => {
    const result = apiResponse(value, status, !options.missingDate);
    if (!options.invalidDate) return result;
    const headers = new Headers(result.headers);
    headers.set("date", "not-a-date");
    return new Response(result.body, { status: result.status, headers });
  };
  let stateRefReads = 0;
  let markerRefReads = 0;
  const fetchImpl = async (url, request = {}) => {
    calls.push({ url: String(url), ...request });
    const pathAndQuery = new URL(String(url)).pathname + new URL(String(url)).search;
    if (pathAndQuery === `/repos/cinamoncandy/NUSA/git/ref/heads/${STATE_BRANCH}`) {
      stateRefReads += 1;
      if (options.deniedApi) return reply({ message: "SYNTHETIC_DENIAL_BODY_SENTINEL" }, 403);
      if (options.missingState) return reply({ message: "not found" }, 404);
      if (options.oversizedResponse) {
        return new Response(" ".repeat(MAX_API_RESPONSE_BYTES + 1), {
          headers: { date: new Date(SERVER_NOW).toUTCString() },
        });
      }
      const sha = options.driftState && stateRefReads > 1 ? "f".repeat(40) : STATE_SHA;
      return reply({ ref: `refs/heads/${STATE_BRANCH}`, object: { type: "commit", sha } });
    }
    if (pathAndQuery === `/repos/cinamoncandy/NUSA/git/ref/heads/${BOOTSTRAP_MARKER_BRANCH}`) {
      markerRefReads += 1;
      if (options.missingMarker) return reply({ message: "not found" }, 404);
      const sha = options.driftMarker && markerRefReads > 1 ? "0".repeat(40) : MARKER_SHA;
      return reply({ ref: `refs/heads/${BOOTSTRAP_MARKER_BRANCH}`, object: { type: "commit", sha } });
    }
    if (pathAndQuery === `/repos/cinamoncandy/NUSA/git/commits/${STATE_SHA}`) {
      return reply({ sha: STATE_SHA, tree: { sha: TREE_SHA }, parents: [{ sha: PARENT_SHA }] });
    }
    if (pathAndQuery === `/repos/cinamoncandy/NUSA/git/trees/${TREE_SHA}?recursive=1`) {
      const tree = options.malformedTree ? [] : [{ path: STATE_PATH, type: "blob", mode: "100644", sha: BLOB_SHA }];
      return reply({
        sha: options.missingTreeSha ? undefined : options.treeSha ?? TREE_SHA,
        tree,
        truncated: options.missingTruncated ? undefined : options.truncatedTree === true,
      });
    }
    if (pathAndQuery === `/repos/cinamoncandy/NUSA/git/blobs/${BLOB_SHA}`) {
      return reply({ sha: BLOB_SHA, encoding: options.blobEncoding ?? "base64", content: blobContent });
    }
    if (pathAndQuery === `/repos/cinamoncandy/NUSA/compare/${MARKER_SHA}...${STATE_SHA}`) {
      const status = options.nonAncestor ? "behind" : "ahead";
      const mergeBaseSha = options.nonAncestor ? PARENT_SHA : MARKER_SHA;
      return reply({
        status,
        base_commit: { sha: MARKER_SHA },
        merge_base_commit: { sha: mergeBaseSha },
      });
    }
    throw new Error("UNEXPECTED_GITHUB_REQUEST");
  };
  return { calls, fetchImpl };
}

test("matching key emits only STATE_DECRYPTABLE after stable state and marker reads", async () => {
  const github = fakeGitHub();
  assert.equal(await probe(invocation(), github.fetchImpl), "STATE_DECRYPTABLE");
  assert.equal(github.calls.filter((call) => call.url.includes(`/git/ref/heads/${STATE_BRANCH}`)).length, 2);
  assert.equal(github.calls.filter((call) => call.url.includes(`/git/ref/heads/${BOOTSTRAP_MARKER_BRANCH}`)).length, 2);
  assert.ok(github.calls.every((call) => call.method === "GET" && call.body === undefined));
});

test("main prints only the bounded enum and never leaks key or state data", async () => {
  const github = fakeGitHub();
  const output = [];
  const exitCode = await main(invocation(), github.fetchImpl, { write: (value) => { output.push(value); return true; } });
  const text = output.join("");
  assert.equal(exitCode, 0);
  assert.equal(text, "STATE_DECRYPTABLE\n");
  assert.equal(text.includes(KEY), false);
  assert.equal(text.includes(STATE_SHA), false);
  assert.equal(text.includes("activeLeases"), false);
  assert.equal(github.calls.every((call) => call.method === "GET" && call.body === undefined), true);
});

test("wrong key, invalid ciphertext, and invalid base64 all map to STATE_UNREADABLE", async (t) => {
  await t.test("wrong key", async () => {
    const github = fakeGitHub();
    assert.equal(await probe(invocation({ NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY: WRONG_KEY }), github.fetchImpl), "STATE_UNREADABLE");
  });
  await t.test("corrupt encrypted payload", async () => {
    const github = fakeGitHub({ stateBlobText: "not-an-encrypted-state" });
    assert.equal(await probe(invocation(), github.fetchImpl), "STATE_UNREADABLE");
  });
  await t.test("malformed base64", async () => {
    const github = fakeGitHub({ blobContent: "***" });
    assert.equal(await probe(invocation(), github.fetchImpl), "STATE_UNREADABLE");
  });
});

test("missing refs, invalid ancestry, ref movement, and malformed trees fail closed", async (t) => {
  for (const [name, options] of [
    ["missing state", { missingState: true }],
    ["missing marker", { missingMarker: true }],
    ["marker is not an ancestor", { nonAncestor: true }],
    ["state ref changes during probe", { driftState: true }],
    ["marker ref changes during probe", { driftMarker: true }],
    ["noncanonical tree", { malformedTree: true }],
    ["tree response SHA mismatch", { treeSha: "0".repeat(40) }],
    ["missing tree response SHA", { missingTreeSha: true }],
    ["truncated tree", { truncatedTree: true }],
    ["missing tree completeness flag", { missingTruncated: true }],
    ["invalid blob encoding", { blobEncoding: "utf-8" }],
    ["oversized blob content", { blobContent: "x".repeat(MAX_ENCRYPTED_TEXT_BYTES * 2 + 1) }],
    ["oversized API response", { oversizedResponse: true }],
  ]) {
    await t.test(name, async () => {
      const github = fakeGitHub(options);
      assert.equal(await probe(invocation(), github.fetchImpl), "FAIL_CLOSED");
    });
  }
});

test("bounded response reader rejects oversized and invalid UTF-8 API bodies", async (t) => {
  await t.test("oversized response without Content-Length", async () => {
    const github = fakeGitHub({ oversizedResponse: true });
    assert.equal(await probe(invocation(), github.fetchImpl), "FAIL_CLOSED");
  });
  await t.test("invalid UTF-8 response", async () => {
    const github = fakeGitHub();
    const invalidUtf8Fetch = async (url, request) => {
      const response = await github.fetchImpl(url, request);
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/git/ref/heads/nusa-wip-lease-state")) {
        return new Response(new Uint8Array([0xff, 0xfe]), {
          status: 200,
          headers: { date: new Date(SERVER_NOW).toUTCString() },
        });
      }
      return response;
    };
    assert.equal(await probe(invocation(), invalidUtf8Fetch), "FAIL_CLOSED");
  });
});

test("invalid invocation and missing environment gates stop before GitHub reads", async (t) => {
  for (const [name, override] of [
    ["non-owner actor", { GITHUB_ACTOR: "other" }],
    ["non-owner rerun", { GITHUB_TRIGGERING_ACTOR: "other" }],
    ["wrong repository", { GITHUB_REPOSITORY: "fork/NUSA" }],
    ["wrong repository id", { GITHUB_REPOSITORY_ID: "1" }],
    ["wrong owner", { GITHUB_REPOSITORY_OWNER: "other" }],
    ["wrong event", { GITHUB_EVENT_NAME: "push" }],
    ["wrong ref", { GITHUB_REF: "refs/heads/feature" }],
    ["mutation enabled", { NUSA_GITHUB_WIP_LEASE_ENABLED: "true" }],
    ["mutation variable missing", { NUSA_GITHUB_WIP_LEASE_ENABLED: undefined }],
    ["missing key", { NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY: undefined }],
    ["missing token", { GITHUB_TOKEN: undefined }],
  ]) {
    await t.test(name, async () => {
      const github = fakeGitHub();
      assert.equal(await probe(invocation(override), github.fetchImpl), "FAIL_CLOSED");
      assert.equal(github.calls.length, 0);
    });
  }
});

test("timeouts and API failures produce no raw error output", async () => {
  const output = [];
  const throwingFetch = async () => { throw new Error("SENSITIVE_TOKEN_OR_STATE_SENTINEL"); };
  const exitCode = await main(invocation(), throwingFetch, { write: (value) => { output.push(value); return true; } });
  assert.equal(exitCode, 1);
  assert.equal(output.join(""), "FAIL_CLOSED\n");
});

test("missing or invalid trusted Date headers and HTTP denial fail closed without exposing response details", async (t) => {
  for (const [name, options] of [
    ["missing Date header", { missingDate: true }],
    ["invalid Date header", { invalidDate: true }],
    ["GitHub API denial", { deniedApi: true }],
  ]) {
    await t.test(name, async () => {
      const github = fakeGitHub(options);
      const output = [];
      const exitCode = await main(invocation(), github.fetchImpl, {
        write: (value) => { output.push(value); return true; },
      });
      const text = output.join("");
      assert.equal(exitCode, 1);
      assert.equal(text, "FAIL_CLOSED\n");
      assert.equal(text.includes("SYNTHETIC_DENIAL_BODY_SENTINEL"), false);
      assert.equal(text.includes(KEY), false);
      assert.ok(github.calls.length > 0);
      assert.ok(github.calls.every((call) => call.method === "GET" && call.body === undefined));
    });
  }
});

test("workflow has no inputs, uses read-only permissions, and scopes the key to the final probe step", () => {
  const workflowPath = path.join(__dirname, "..", ".github", "workflows", "github-wip-lease-key-concordance-probe.yml");
  const workflow = fs.readFileSync(workflowPath, "utf8").replace(/\r\n/g, "\n");
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts", "github-wip-lease-key-concordance-probe.js"), "utf8");
  assert.match(workflow, /^permissions:\n  contents: read$/m);
  assert.match(workflow, /^  workflow_dispatch:\s*$/m);
  assert.match(workflow, /github\.repository_id == '1296492411'/);
  assert.match(workflow, /github\.actor == 'cinamoncandy'/);
  assert.match(workflow, /github\.triggering_actor == 'cinamoncandy'/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /name: nusa-wip-lease-state/);
  assert.match(workflow, /ref: \$\{\{ github\.sha \}\}/);
  assert.doesNotMatch(workflow, /^\s+inputs:/m);
  assert.doesNotMatch(workflow, /contents:\s*write|actions:\s*write|upload-artifact|request_envelope/);
  assert.equal((workflow.match(/NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY:/g) ?? []).length, 1);
  assert.equal((workflow.match(/GITHUB_TOKEN:/g) ?? []).length, 1);
  const uses = [...workflow.matchAll(/^\s+uses: [^@]+@([a-f0-9]{40})/gm)];
  assert.equal(uses.length, 2);
  assert.ok(uses.every(([, sha]) => sha.length === 40));
  assert.ok(workflow.slice(workflow.indexOf("NUSA_GITHUB_WIP_LEASE_ENCRYPTION_KEY:")).trimEnd()
    .endsWith("run: node scripts/github-wip-lease-key-concordance-probe.js"));
  assert.equal((script.match(/method: "GET"/g) ?? []).length, 1);
  assert.doesNotMatch(script, /method: "(?:POST|PATCH|PUT|DELETE)"/);
  assert.doesNotMatch(script, /process\.argv|GITHUB_EVENT_PATH|INPUT_REQUEST_ENVELOPE|stateView|encryptJson/);
});
