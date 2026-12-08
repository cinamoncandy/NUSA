"use strict";

const { canonicalHash } = require("./canonical-hash.js");

const REQUIRED_ATTESTATIONS = Object.freeze([
  "ALPHA_BUDGET_RECONCILED",
  "EXPLORATION_LEDGER_VERIFIED",
  "NET_R_PROVIDER_VERIFIED",
  "SAME_BAR_OHLC_VERIFIED",
  "RESOURCE_LIMITS_VERIFIED",
  "FULL_VALIDATION_EXACT_HEAD",
  "INDEPENDENT_EXACT_HEAD_REVIEW"
]);

const SHA256_RE = /^[a-f0-9]{64}$/;
const COMMIT_RE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function validString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function candidateIdentity(candidate) {
  return canonicalHash({
    schemaVersion: 1,
    sourceCommit: candidate.sourceCommit,
    sourceTreeSha256: candidate.sourceTreeSha256,
    preregistrationSha256: candidate.preregistrationSha256,
    developmentResultSha256: candidate.developmentResultSha256,
    candidateSetSha256: candidate.candidateSetSha256,
    selectedCandidateSha256: candidate.selectedCandidateSha256
  });
}

/**
 * Checks a metadata-only terminal-audit handoff manifest.
 * This is not an execution authorization and deliberately accepts no candles,
 * price rows, OHLC values, or result payloads. A successful check only means
 * the manifest is ready for external custodian verification.
 */
function assessTerminalHoldoutReadiness(manifest) {
  const blockers = [];
  if (manifest == null || typeof manifest !== "object" || Array.isArray(manifest)) {
    return {
      status: "BLOCKED",
      blockers: ["MANIFEST_INVALID"],
      executionAuthorized: false,
      holdoutRead: false
    };
  }

  if (manifest.schemaVersion !== 1) blockers.push("SCHEMA_VERSION_INVALID");

  const candidate = manifest.candidate;
  let expectedCandidateIdentity = null;
  if (candidate == null || typeof candidate !== "object" || Array.isArray(candidate)) {
    blockers.push("CANDIDATE_IDENTITY_MISSING");
  } else {
    if (!COMMIT_RE.test(candidate.sourceCommit ?? "")) blockers.push("CANDIDATE_SOURCE_COMMIT_INVALID");
    for (const key of ["sourceTreeSha256", "preregistrationSha256", "developmentResultSha256", "candidateSetSha256", "selectedCandidateSha256"]) {
      if (!SHA256_RE.test(candidate[key] ?? "")) blockers.push(`CANDIDATE_${key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()}_INVALID`);
    }
    if (blockers.every((code) => !code.startsWith("CANDIDATE_"))) {
      expectedCandidateIdentity = candidateIdentity(candidate);
      if (manifest.reviewedCandidateIdentitySha256 !== expectedCandidateIdentity) blockers.push("REVIEWED_CANDIDATE_IDENTITY_MISMATCH");
    }
  }

  const attestations = manifest.attestations;
  if (attestations == null || typeof attestations !== "object" || Array.isArray(attestations)) {
    blockers.push("ATTESTATIONS_MISSING");
  } else {
    for (const name of REQUIRED_ATTESTATIONS) {
      const attestation = attestations[name];
      if (attestation == null || typeof attestation !== "object" || attestation.status !== "PASS" || !SHA256_RE.test(attestation.evidenceSha256 ?? "")) {
        blockers.push(`ATTESTATION_${name}_MISSING_OR_INVALID`);
      }
    }
  }

  const custody = manifest.custody;
  if (custody == null || typeof custody !== "object" || Array.isArray(custody)) {
    blockers.push("CUSTODY_APPROVAL_MISSING");
  } else {
    if (custody.status !== "APPROVED") blockers.push("CUSTODY_NOT_APPROVED");
    if (custody.scope !== "ONE_TERMINAL_HOLDOUT_EVALUATION") blockers.push("CUSTODY_SCOPE_INVALID");
    if (!validString(custody.custodianId) || !validString(custody.candidateOwnerId) || custody.custodianId === custody.candidateOwnerId) blockers.push("CUSTODIAN_NOT_DISTINCT_FROM_CANDIDATE_OWNER");
    if (!SHA256_RE.test(custody.identityProofSha256 ?? "")) blockers.push("CUSTODIAN_IDENTITY_PROOF_MISSING");
    if (!SHA256_RE.test(custody.approvalEvidenceSha256 ?? "")) blockers.push("CUSTODY_APPROVAL_EVIDENCE_MISSING");
    if (expectedCandidateIdentity == null || custody.candidateIdentitySha256 !== expectedCandidateIdentity) blockers.push("CUSTODY_CANDIDATE_IDENTITY_MISMATCH");
    if (!SHA256_RE.test(custody.allowedOutputManifestSha256 ?? "")) blockers.push("ALLOWED_OUTPUT_MANIFEST_MISSING");
    if (custody.failedAttemptConsumesClaim !== true) blockers.push("FAILED_ATTEMPT_MUST_CONSUME_SINGLE_USE_CLAIM");
    if (custody.durableClaimBeforeRead !== true) blockers.push("DURABLE_CLAIM_BEFORE_READ_REQUIRED");
  }

  return {
    status: blockers.length === 0 ? "READY_FOR_EXTERNAL_CUSTODIAN_VERIFICATION" : "BLOCKED",
    blockers,
    executionAuthorized: false,
    holdoutRead: false
  };
}

module.exports = {
  REQUIRED_ATTESTATIONS,
  candidateIdentity,
  assessTerminalHoldoutReadiness
};
