"use strict";

// Reuse Alpha Lab's existing append-only, hash-chained trial log. This adapter
// records an immutable digest of each exploration result; it does not promote it.
const { appendTrial, verifyTrialLog, readVerifiedTrials } = require("../alpha-lab/trial-controls.js");
const { canonicalHash } = require("./canonical-hash.js");
const { buildCandidateGrid } = require("./parameter-robustness-runner.js");

const ZERO_HASH = "0".repeat(64);
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const FAMILYWISE_LOOK_COUNT_SOURCE = "REQUEST_GRID_V1";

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
  if (metadata.familywiseLookCountSource !== FAMILYWISE_LOOK_COUNT_SOURCE) {
    throw new Error("WALK_FORWARD_LEDGER_FAMILYWISE_LOOK_COUNT_SOURCE_INVALID");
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
      familywiseLookCountSource: metadata.familywiseLookCountSource,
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
      candidateGridSha256: canonicalHash(candidateGrid),
      declaredLookCount: result.aggregate?.lookAccounting?.declaredLookCount ?? 0,
      observedLookCount: result.aggregate?.lookAccounting?.observedLookCount ?? 0,
      familywiseLookCount: candidateGrid.length,
      familywiseLookCountSource: FAMILYWISE_LOOK_COUNT_SOURCE,
      experimentKind: "WALK_FORWARD",
      windowPlanSha256: result.hashes?.windowPlanSha256 ?? canonicalHash(result.windowPlan ?? null)
    };
  });
}

function parameterRobustnessRequestGrid(input) {
  if (Array.isArray(input.candidateGrid)) {
    return {
      candidateGridSha256: canonicalHash(input.candidateGrid),
      familywiseLookCount: input.candidateGrid.length,
      familywiseLookCountSource: FAMILYWISE_LOOK_COUNT_SOURCE
    };
  }

  const referenceParameters = Array.isArray(input.referenceParameters) ? input.referenceParameters : [];
  const neighborhood = input.neighborhood;
  const declaredGrid = {
    referenceParameters: input.referenceParameters ?? null,
    neighborhood: neighborhood ?? null
  };
  if (referenceParameters.length === 0
    || !Array.isArray(neighborhood?.shortOffsets)
    || !Array.isArray(neighborhood?.longOffsets)) {
    return {
      candidateGridSha256: canonicalHash(declaredGrid),
      familywiseLookCount: 0,
      familywiseLookCountSource: FAMILYWISE_LOOK_COUNT_SOURCE
    };
  }

  const trainingCandleBound = input.evaluation?.mode === "FULL_SAMPLE"
    ? Array.isArray(input.candles) ? input.candles.length : undefined
    : input.evaluation?.oosWindows?.trainingCandles;
  try {
    const candidateGrid = buildCandidateGrid(referenceParameters, neighborhood, trainingCandleBound)
      .map(({ shortWindow, longWindow, valid }) => ({ shortWindow, longWindow, valid }));
    return {
      candidateGridSha256: canonicalHash(candidateGrid),
      familywiseLookCount: candidateGrid.length,
      familywiseLookCountSource: FAMILYWISE_LOOK_COUNT_SOURCE
    };
  } catch {
    const upperBound = referenceParameters.length * neighborhood.shortOffsets.length * neighborhood.longOffsets.length;
    if (!Number.isSafeInteger(upperBound)) throw new Error("WALK_FORWARD_LEDGER_FAMILYWISE_LOOK_COUNT_INVALID");
    return {
      candidateGridSha256: canonicalHash(declaredGrid),
      familywiseLookCount: upperBound,
      familywiseLookCountSource: FAMILYWISE_LOOK_COUNT_SOURCE
    };
  }
}

function buildParameterRobustnessLedgerTrial(request, record) {
  return buildLedgerTrial(request, record, (input, result) => {
    const requestGrid = parameterRobustnessRequestGrid(input);
    const declaredLookCount = Array.isArray(input.candidateGrid)
      ? input.candidateGrid.length
      : Array.isArray(result.candidates) ? result.candidates.length : 0;
    return {
      candidateGridSha256: requestGrid.candidateGridSha256,
      declaredLookCount,
      familywiseLookCount: requestGrid.familywiseLookCount,
      familywiseLookCountSource: requestGrid.familywiseLookCountSource,
      experimentKind: "PARAMETER_ROBUSTNESS",
      windowPlanSha256: result.hashes?.oosWindowPlanSha256 ?? canonicalHash(result.oosWindowPlan ?? null)
    };
  });
}

// Verification failures are still append-only research evidence; never hide a searched grid.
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
    let count;
    if (parameters.familywiseLookCountSource === FAMILYWISE_LOOK_COUNT_SOURCE) {
      // New rows must carry the count computed directly from their request grid.
      count = parameters.familywiseLookCount;
    } else {
      if ((parameters.verificationStatus !== undefined && parameters.verificationStatus !== "PASS")
        || (parameters.resultStatus !== undefined && parameters.resultStatus !== "PASS")) {
        throw new Error("WALK_FORWARD_LEDGER_LEGACY_UNVERIFIED_LOOK_COUNT_REQUIRES_RECONCILIATION");
      }
      const independentlyVerified = parameters.verificationStatus === "PASS" && parameters.resultStatus === "PASS";
      // Preserve a legacy familywise count only when both stored statuses say it passed.
      // Otherwise use the larger declared run count; never trust an unverified value
      // to reduce later alpha spending.
      count = independentlyVerified
        ? (parameters.familywiseLookCount ?? parameters.declaredLookCount)
        : parameters.declaredLookCount;
    }
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("WALK_FORWARD_LEDGER_FAMILYWISE_LOOK_COUNT_INVALID");
    // Every attempted grid spends its look budget, even if result verification failed.
    // Filtering failed rows would let repeated unverified searches evade alpha spending.
    priorDeclaredLookCount += count;
    if (!Number.isSafeInteger(priorDeclaredLookCount)) throw new Error("WALK_FORWARD_LEDGER_FAMILYWISE_CUMULATIVE_COUNT_INVALID");
    if (parameters.familywiseLookCountSource !== FAMILYWISE_LOOK_COUNT_SOURCE
      && !(parameters.verificationStatus === "PASS" && parameters.resultStatus === "PASS" && parameters.familywiseLookCount !== undefined)) {
      priorLookCountFallbackRows += 1;
    }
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
