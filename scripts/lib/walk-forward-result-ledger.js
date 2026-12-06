"use strict";

// Reuse Alpha Lab's existing append-only, hash-chained trial log. This adapter
// records an immutable digest of each exploration result; it does not promote it.
const { appendTrial, verifyTrialLog, readVerifiedTrials } = require("../alpha-lab/trial-controls.js");
const { canonicalHash } = require("./canonical-hash.js");

const ZERO_HASH = "0".repeat(64);
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function validateEnvelope(request, record) {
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
  return { result, verification };
}

function buildLedgerTrial(request, record, metadataFor) {
  const { result, verification } = validateEnvelope(request, record);
  const metadata = metadataFor(request, result);
  const requestSha256 = canonicalHash(request);
  if (result.hashes?.requestSha256 != null && result.hashes.requestSha256 !== requestSha256) {
    throw new Error("WALK_FORWARD_LEDGER_REQUEST_HASH_MISMATCH");
  }
  const outputSha256 = canonicalHash({ result, verification });
  const requestedId = typeof request.id === "string" && SAFE_ID.test(request.id) ? request.id : null;
  const candidateGridSha256 = metadata.candidateGridSha256 ?? canonicalHash(null);
  const windowPlanSha256 = metadata.windowPlanSha256 ?? canonicalHash(null);
  if (!Number.isSafeInteger(metadata.declaredLookCount) || metadata.declaredLookCount < 0) {
    throw new Error("WALK_FORWARD_LEDGER_LOOK_COUNT_INVALID");
  }
  if (metadata.observedLookCount !== undefined
    && (!Number.isSafeInteger(metadata.observedLookCount) || metadata.observedLookCount < 0)) {
    throw new Error("WALK_FORWARD_LEDGER_OBSERVED_LOOK_COUNT_INVALID");
  }
  if (!Number.isSafeInteger(metadata.familywiseLookCount) || metadata.familywiseLookCount < 0) {
    throw new Error("WALK_FORWARD_LEDGER_FAMILYWISE_LOOK_COUNT_INVALID");
  }

  return {
    ideaId: requestedId ?? `WF-${requestSha256.slice(0, 32)}`,
    variantId: requestSha256,
    // Every search result remains exploration-only and cannot be kept for adoption.
    kept: false,
    parameters: {
      candidateGridSha256,
      datasetContentSha256: result.dataset?.datasetContentSha256 ?? null,
      declaredLookCount: metadata.declaredLookCount,
      familywiseLookCount: metadata.familywiseLookCount,
      ...(metadata.observedLookCount === undefined ? {} : { observedLookCount: metadata.observedLookCount }),
      experimentKind: metadata.experimentKind,
      outputSha256,
      requestSha256,
      resultStatus: typeof result.status === "string" ? result.status : "UNKNOWN",
      verificationStatus: typeof verification.status === "string" ? verification.status : "UNKNOWN",
      windowPlanSha256
    }
  };
}

function buildWalkForwardLedgerTrial(request, record) {
  return buildLedgerTrial(request, record, (input, result) => {
    const candidateGrid = Array.isArray(input.parameterGrid) ? input.parameterGrid : [];
    return {
      candidateGridSha256: result.hashes?.candidateGridSha256 ?? canonicalHash(candidateGrid),
      declaredLookCount: result.aggregate?.lookAccounting?.declaredLookCount ?? 0,
      observedLookCount: result.aggregate?.lookAccounting?.observedLookCount ?? 0,
      familywiseLookCount: result.searchAdjustment?.familywise?.currentDeclaredLookCount ?? result.aggregate?.lookAccounting?.candidateCount ?? candidateGrid.length,
      experimentKind: "WALK_FORWARD",
      windowPlanSha256: result.hashes?.windowPlanSha256 ?? canonicalHash(result.windowPlan ?? null)
    };
  });
}

function buildParameterRobustnessLedgerTrial(request, record) {
  return buildLedgerTrial(request, record, (input, result) => {
    const declaredLookCount = Array.isArray(input.candidateGrid)
      ? input.candidateGrid.length
      : Array.isArray(result.candidates) ? result.candidates.length : 0;
    const declaredGrid = Array.isArray(input.candidateGrid)
      ? input.candidateGrid
      : { referenceParameters: input.referenceParameters ?? null, neighborhood: input.neighborhood ?? null };
    return {
      candidateGridSha256: result.hashes?.candidateGridSha256
        ?? result.hashes?.neighborhoodGridSha256
        ?? canonicalHash(declaredGrid),
      declaredLookCount,
      familywiseLookCount: result.searchAdjustment?.familywise?.currentDeclaredLookCount ?? declaredLookCount,
      experimentKind: "PARAMETER_ROBUSTNESS",
      windowPlanSha256: result.hashes?.oosWindowPlanSha256 ?? canonicalHash(result.oosWindowPlan ?? null)
    };
  });
}

function appendWalkForwardResult(file, request, record, recordedAt, anchor) {
  return appendTrial(file, buildWalkForwardLedgerTrial(request, record), recordedAt, anchor, true);
}

function appendParameterRobustnessResult(file, request, record, recordedAt, anchor) {
  return appendTrial(file, buildParameterRobustnessLedgerTrial(request, record), recordedAt, anchor, true);
}

function verifyWalkForwardResultLedger(file, anchor) {
  if (anchor == null) throw new Error("WALK_FORWARD_LEDGER_ANCHOR_REQUIRED");
  const verified = verifyTrialLog(file, anchor);
  if (verified.trials !== anchor.trials || verified.tip !== anchor.tip) {
    throw new Error("WALK_FORWARD_LEDGER_ANCHOR_NOT_CURRENT");
  }
  return verified;
}

function countVerifiedFamilywiseLooks(file, anchor) {
  if (anchor == null) throw new Error("WALK_FORWARD_LEDGER_ANCHOR_REQUIRED");
  const rows = readVerifiedTrials(file, anchor);
  if (rows.length !== anchor.trials || (rows.length > 0 ? rows[rows.length - 1].hash : ZERO_HASH) !== anchor.tip) {
    throw new Error("WALK_FORWARD_LEDGER_ANCHOR_NOT_CURRENT");
  }
  let priorDeclaredLookCount = 0;
  let priorLookCountFallbackRows = 0;
  let countedRows = 0;
  for (const row of rows) {
    const parameters = row.parameters;
    if (parameters?.experimentKind !== "WALK_FORWARD" && parameters?.experimentKind !== "PARAMETER_ROBUSTNESS") continue;
    const count = parameters.familywiseLookCount ?? parameters.declaredLookCount;
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("WALK_FORWARD_LEDGER_FAMILYWISE_LOOK_COUNT_INVALID");
    priorDeclaredLookCount += count;
    if (!Number.isSafeInteger(priorDeclaredLookCount)) throw new Error("WALK_FORWARD_LEDGER_FAMILYWISE_CUMULATIVE_COUNT_INVALID");
    if (parameters.familywiseLookCount === undefined) priorLookCountFallbackRows += 1;
    countedRows += 1;
  }
  return { priorDeclaredLookCount, priorLookCountFallbackRows, countedRows, verifiedLedgerRows: rows.length };
}

module.exports = {
  ZERO_HASH,
  appendParameterRobustnessResult,
  appendWalkForwardResult,
  buildParameterRobustnessLedgerTrial,
  buildWalkForwardLedgerTrial,
  countVerifiedFamilywiseLooks,
  verifyWalkForwardResultLedger,
  verifyParameterRobustnessResultLedger: verifyWalkForwardResultLedger
};
