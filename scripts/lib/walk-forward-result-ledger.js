"use strict";

// Reuse Alpha Lab's existing append-only, hash-chained trial log. This adapter
// records an immutable digest of each exploration result; it does not promote it.
const { appendTrial, verifyTrialLog } = require("../alpha-lab/trial-controls.js");
const { canonicalHash } = require("./canonical-hash.js");

const ZERO_HASH = "0".repeat(64);
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function buildWalkForwardLedgerTrial(request, record) {
  if (request === null || typeof request !== "object" || Array.isArray(request)) {
    throw new Error("WALK_FORWARD_LEDGER_REQUEST_INVALID");
  }
  if (record === null || typeof record !== "object" || Array.isArray(record)
    || record.result === null || typeof record.result !== "object" || Array.isArray(record.result)
    || record.verification === null || typeof record.verification !== "object" || Array.isArray(record.verification)) {
    throw new Error("WALK_FORWARD_LEDGER_RESULT_INVALID");
  }
  const { result, verification } = record;
  if (result.researchConclusion !== "EXPLORATION_ONLY" || result.promotionEligible !== false) {
    throw new Error("WALK_FORWARD_LEDGER_PROMOTION_CONTRACT_INVALID");
  }

  const requestSha256 = canonicalHash(request);
  if (result.hashes?.requestSha256 != null && result.hashes.requestSha256 !== requestSha256) {
    throw new Error("WALK_FORWARD_LEDGER_REQUEST_HASH_MISMATCH");
  }
  const outputSha256 = canonicalHash({ result, verification });
  const candidateGrid = Array.isArray(request.parameterGrid) ? request.parameterGrid : [];
  const requestedId = typeof request.id === "string" && SAFE_ID.test(request.id) ? request.id : null;

  return {
    ideaId: requestedId ?? `WF-${requestSha256.slice(0, 32)}`,
    variantId: requestSha256,
    // The Gauntlet is exploration-only and non-promotable, so no ledger row can
    // mark a result as kept for strategy adoption.
    kept: false,
    parameters: {
      candidateGridSha256: result.hashes?.candidateGridSha256 ?? canonicalHash(candidateGrid),
      datasetContentSha256: result.dataset?.datasetContentSha256 ?? null,
      declaredLookCount: candidateGrid.length,
      outputSha256,
      requestSha256,
      resultStatus: typeof result.status === "string" ? result.status : "UNKNOWN",
      verificationStatus: typeof verification.status === "string" ? verification.status : "UNKNOWN",
      windowPlanSha256: result.hashes?.windowPlanSha256 ?? canonicalHash(result.windowPlan ?? null)
    }
  };
}

function appendWalkForwardResult(file, request, record, recordedAt, anchor) {
  return appendTrial(file, buildWalkForwardLedgerTrial(request, record), recordedAt, anchor, true);
}

function verifyWalkForwardResultLedger(file, anchor) {
  if (anchor == null) throw new Error("WALK_FORWARD_LEDGER_ANCHOR_REQUIRED");
  const verified = verifyTrialLog(file, anchor);
  if (verified.trials !== anchor.trials || verified.tip !== anchor.tip) {
    throw new Error("WALK_FORWARD_LEDGER_ANCHOR_NOT_CURRENT");
  }
  return verified;
}

module.exports = {
  ZERO_HASH,
  appendWalkForwardResult,
  buildWalkForwardLedgerTrial,
  verifyWalkForwardResultLedger
};
