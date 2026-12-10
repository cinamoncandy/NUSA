#!/usr/bin/env node
"use strict";

// S3b reversed Worker shadow. Only a validated explicit refusal may block the file gate;
// clear, unreachable, malformed, unauthorized, and untrusted replies never grant authority.
const fs = require("node:fs");

const SHA = /^[0-9a-f]{40}$/i;
const BLOCK_ERRORS = new Set([
  "GLOBAL_RELEASE_FREEZE_ACTIVE",
  "CONTROL_PLANE_HOLD_READ_FAILED",
  "CONTROL_PLANE_HOLD_ACTIVE"
]);

function sameIdentity(body, expected) {
  return body && body.repository === expected.repository && body.prNumber === expected.prNumber &&
    typeof body.headSha === "string" && body.headSha.toLowerCase() === expected.headSha.toLowerCase() &&
    typeof body.baseSha === "string" && body.baseSha.toLowerCase() === expected.baseSha.toLowerCase();
}

function classifyWorkerResponse(status, body, expected) {
  if (!expected || typeof expected.repository !== "string" || !Number.isSafeInteger(expected.prNumber) || expected.prNumber <= 0 ||
      !SHA.test(String(expected.headSha || "")) || !SHA.test(String(expected.baseSha || "")) || !body || typeof body !== "object" || Array.isArray(body)) {
    return "UNAVAILABLE";
  }
  if (status === 200 && body.accepted === true && body.status === "RELEASE_CONTROL_CLEAR" && sameIdentity(body, expected) &&
      body.globalReleaseFreeze === false && ["NONE", "CLEARED"].includes(body.holdState) && body.liveAuthority === "NONE" &&
      body.productionMutationAllowed === false && body.aiAuthority === "ZERO_AUTHORITY") return "CLEAR";
  if (status === 409 && body.accepted === false && body.status === "RELEASE_CONTROL_FAILED_CLOSED" && sameIdentity(body, expected) &&
      BLOCK_ERRORS.has(body.error) && body.liveAuthority === "NONE" && body.productionMutationAllowed === false && body.aiAuthority === "ZERO_AUTHORITY") {
    if (body.error === "GLOBAL_RELEASE_FREEZE_ACTIVE" && body.globalReleaseFreeze === true) return "BLOCK";
    if (body.error === "CONTROL_PLANE_HOLD_READ_FAILED" && body.globalReleaseFreeze === false) return "BLOCK";
    if (body.error === "CONTROL_PLANE_HOLD_ACTIVE" && body.globalReleaseFreeze === false && body.holdState === "ACTIVE") return "BLOCK";
  }
  return "UNAVAILABLE";
}

async function queryWorker(env = process.env, fetchImpl = fetch) {
  const expected = {
    repository: env.GITHUB_REPOSITORY,
    prNumber: Number(env.PR_NUMBER),
    headSha: env.EXPECTED_HEAD,
    baseSha: env.AUDITED_BASE
  };
  try {
    const oidcUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
    const oidcRequestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
    if (!oidcUrl || !oidcRequestToken || !env.NUSA_RELEASE_CONTROL_URL) return "UNAVAILABLE";
    const tokenUrl = new URL(oidcUrl);
    tokenUrl.searchParams.set("audience", "nusa-autopilot");
    const oidcResponse = await fetchImpl(tokenUrl, {
      headers: { authorization: `Bearer ${oidcRequestToken}`, accept: "application/json" },
      signal: AbortSignal.timeout(15000)
    });
    if (!oidcResponse.ok) return "UNAVAILABLE";
    const oidcBody = await oidcResponse.json();
    if (!oidcBody || typeof oidcBody.value !== "string" || !oidcBody.value) return "UNAVAILABLE";
    const response = await fetchImpl(env.NUSA_RELEASE_CONTROL_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${oidcBody.value}`, "content-type": "application/json" },
      body: JSON.stringify(expected),
      signal: AbortSignal.timeout(15000)
    });
    const body = await response.json().catch(() => null);
    return classifyWorkerResponse(response.status, body, expected);
  } catch {
    return "UNAVAILABLE";
  }
}

async function main() {
  const decision = await queryWorker();
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `decision=${decision}\n`);
  process.stdout.write(`RELEASE_CONTROL_WORKER_SHADOW decision=${decision}\n`);
}

module.exports = { classifyWorkerResponse, queryWorker };
if (require.main === module) main().catch(() => {
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, "decision=UNAVAILABLE\n");
  process.stdout.write("RELEASE_CONTROL_WORKER_SHADOW decision=UNAVAILABLE\n");
});
