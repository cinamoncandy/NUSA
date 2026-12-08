"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { canonicalHash } = require("../scripts/lib/canonical-hash.js");
const { REQUIRED_ATTESTATIONS, candidateIdentity, assessTerminalHoldoutReadiness } = require("../scripts/lib/terminal-holdout-readiness.js");

const digest = (value) => canonicalHash(value);

function manifest() {
  const candidate = {
    sourceCommit: "a".repeat(40),
    sourceTreeSha256: "1".repeat(64),
    preregistrationSha256: "2".repeat(64),
    developmentResultSha256: "3".repeat(64),
    candidateSetSha256: "4".repeat(64),
    selectedCandidateSha256: "5".repeat(64)
  };
  const identity = candidateIdentity(candidate);
  return {
    schemaVersion: 1,
    candidate,
    reviewedCandidateIdentitySha256: identity,
    attestations: Object.fromEntries(REQUIRED_ATTESTATIONS.map((name) => [name, { status: "PASS", evidenceSha256: digest(name) }])),
    custody: {
      status: "APPROVED",
      scope: "ONE_TERMINAL_HOLDOUT_EVALUATION",
      custodianId: "synthetic-independent-custodian",
      candidateOwnerId: "synthetic-candidate-owner",
      identityProofSha256: digest("identity-proof"),
      approvalEvidenceSha256: digest("approval-evidence"),
      candidateIdentitySha256: identity,
      allowedOutputManifestSha256: digest("allowed-output-manifest"),
      durableClaimBeforeRead: true,
      failedAttemptConsumesClaim: true
    }
  };
}

test("missing manifest and missing prerequisite attestations fail closed", () => {
  assert.deepEqual(assessTerminalHoldoutReadiness(null), {
    status: "BLOCKED", blockers: ["MANIFEST_INVALID"], executionAuthorized: false, holdoutRead: false
  });
  const input = manifest();
  delete input.attestations.SAME_BAR_OHLC_VERIFIED;
  const decision = assessTerminalHoldoutReadiness(input);
  assert.equal(decision.status, "BLOCKED");
  assert.ok(decision.blockers.includes("ATTESTATION_SAME_BAR_OHLC_VERIFIED_MISSING_OR_INVALID"));
  assert.equal(decision.executionAuthorized, false);
});

test("candidate changes after independent review invalidate the pinned identity", () => {
  const input = manifest();
  input.candidate.sourceCommit = "b".repeat(40);
  const decision = assessTerminalHoldoutReadiness(input);
  assert.equal(decision.status, "BLOCKED");
  assert.ok(decision.blockers.includes("REVIEWED_CANDIDATE_IDENTITY_MISMATCH"));
  assert.ok(decision.blockers.includes("CUSTODY_CANDIDATE_IDENTITY_MISMATCH"));
});

test("single-use approval requires distinct custodian, fixed outputs, and claim-before-read failure consumption", () => {
  const input = manifest();
  input.custody.custodianId = input.custody.candidateOwnerId;
  input.custody.allowedOutputManifestSha256 = "bad";
  input.custody.durableClaimBeforeRead = false;
  input.custody.failedAttemptConsumesClaim = false;
  const decision = assessTerminalHoldoutReadiness(input);
  assert.equal(decision.status, "BLOCKED");
  assert.ok(decision.blockers.includes("CUSTODIAN_NOT_DISTINCT_FROM_CANDIDATE_OWNER"));
  assert.ok(decision.blockers.includes("ALLOWED_OUTPUT_MANIFEST_MISSING"));
  assert.ok(decision.blockers.includes("DURABLE_CLAIM_BEFORE_READ_REQUIRED"));
  assert.ok(decision.blockers.includes("FAILED_ATTEMPT_MUST_CONSUME_SINGLE_USE_CLAIM"));
});

test("a complete synthetic manifest only permits external custodian verification, never execution", () => {
  const decision = assessTerminalHoldoutReadiness(manifest());
  assert.deepEqual(decision, {
    status: "READY_FOR_EXTERNAL_CUSTODIAN_VERIFICATION",
    blockers: [],
    executionAuthorized: false,
    holdoutRead: false
  });
});

test("the readiness helper does not access OOS rows or arbitrary data-bearing properties", () => {
  const input = manifest();
  Object.defineProperty(input, "holdoutCandles", { enumerable: true, get() { throw new Error("sealed holdout accessed"); } });
  Object.defineProperty(input, "marketRows", { enumerable: true, get() { throw new Error("market data accessed"); } });
  assert.doesNotThrow(() => assessTerminalHoldoutReadiness(input));
});
