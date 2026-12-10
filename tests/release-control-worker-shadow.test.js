"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { classifyWorkerResponse, queryWorker } = require("../scripts/release-control-worker-shadow.js");

const expected = { repository: "owner/repo", prNumber: 17, headSha: "a".repeat(40), baseSha: "b".repeat(40) };
const clear = { accepted: true, status: "RELEASE_CONTROL_CLEAR", ...expected, holdState: "NONE", globalReleaseFreeze: false, liveAuthority: "NONE", productionMutationAllowed: false, aiAuthority: "ZERO_AUTHORITY" };
const block = (error, over = {}) => ({ accepted: false, status: "RELEASE_CONTROL_FAILED_CLOSED", error, ...expected, liveAuthority: "NONE", productionMutationAllowed: false, aiAuthority: "ZERO_AUTHORITY", ...over });

test("only a fully bound explicit Worker clearance is CLEAR", () => {
  assert.equal(classifyWorkerResponse(200, clear, expected), "CLEAR");
  assert.equal(classifyWorkerResponse(200, { ...clear, headSha: "c".repeat(40) }, expected), "UNAVAILABLE");
  assert.equal(classifyWorkerResponse(200, { ...clear, aiAuthority: "FULL" }, expected), "UNAVAILABLE");
});

test("only the exact documented active-freeze and active-HOLD refusals are BLOCK", () => {
  assert.equal(classifyWorkerResponse(409, block("GLOBAL_RELEASE_FREEZE_ACTIVE", { globalReleaseFreeze: true }), expected), "BLOCK");
  assert.equal(classifyWorkerResponse(409, block("CONTROL_PLANE_HOLD_READ_FAILED", { globalReleaseFreeze: false }), expected), "BLOCK");
  assert.equal(classifyWorkerResponse(409, block("CONTROL_PLANE_HOLD_ACTIVE", { globalReleaseFreeze: false, holdState: "ACTIVE" }), expected), "BLOCK");
  assert.equal(classifyWorkerResponse(409, block("RELEASE_CONTROL_UNAUTHORIZED"), expected), "UNAVAILABLE");
  assert.equal(classifyWorkerResponse(503, block("CONTROL_PLANE_HOLD_ACTIVE", { globalReleaseFreeze: false, holdState: "ACTIVE" }), expected), "UNAVAILABLE");
});

test("malformed, mismatched, or untrusted Worker replies are unavailable, never clearance", () => {
  for (const [status, body] of [[500, {}], [409, null], [200, {}], [200, { ...clear, repository: "other/repo" }], [200, { ...clear, baseSha: "c".repeat(40) }], [403, clear]]) {
    assert.equal(classifyWorkerResponse(status, body, expected), "UNAVAILABLE");
  }
});

test("the Worker query sends only the exact release identity and degrades transport errors to UNAVAILABLE", async () => {
  const calls = [];
  const result = await queryWorker({
    ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.githubusercontent.com/oidc",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-secret",
    NUSA_RELEASE_CONTROL_URL: "https://worker.example.test/control-plane/release-check",
    GITHUB_REPOSITORY: expected.repository,
    PR_NUMBER: String(expected.prNumber),
    EXPECTED_HEAD: expected.headSha,
    AUDITED_BASE: expected.baseSha
  }, async (url, init) => {
    calls.push({ url: String(url), init });
    if (calls.length === 1) return new Response(JSON.stringify({ value: "oidc-secret" }), { status: 200 });
    return new Response(JSON.stringify(clear), { status: 200 });
  });
  assert.equal(result, "CLEAR");
  assert.equal(calls.length, 2);
  assert.equal(new URL(calls[0].url).searchParams.get("audience"), "nusa-autopilot");
  assert.equal(calls[1].url, "https://worker.example.test/control-plane/release-check");
  assert.equal(calls[1].init.headers.authorization, "Bearer oidc-secret");
  assert.deepEqual(JSON.parse(calls[1].init.body), expected);
  assert.equal(await queryWorker({ ACTIONS_ID_TOKEN_REQUEST_URL: "https://example.test", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "x", NUSA_RELEASE_CONTROL_URL: "https://worker.example.test", GITHUB_REPOSITORY: expected.repository, PR_NUMBER: "17", EXPECTED_HEAD: expected.headSha, AUDITED_BASE: expected.baseSha }, async () => { throw new Error("synthetic network error"); }), "UNAVAILABLE");
});
