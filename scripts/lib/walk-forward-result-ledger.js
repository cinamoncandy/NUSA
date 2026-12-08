"use strict";

// Reuse Alpha Lab's existing append-only, hash-chained trial log. This adapter
// records an immutable digest of each exploration result; it does not promote it.
const { appendTrial, readVerifiedTrials, verifyTrialLog } = require("../alpha-lab/trial-controls.js");
const { canonicalHash } = require("./canonical-hash.js");
const { buildCandidateGrid } = require("./parameter-robustness-runner.js");
const { countVerifiedFamilywiseLooks } = require("./alpha-gauntlet-verified-look-counts.js");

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
      ...(metadata.candidateMode === undefined ? {} : { candidateMode: metadata.candidateMode }),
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
    const descriptor = walkForwardLookDescriptor(input);
    return {
      candidateGridSha256: descriptor.candidateGridSha256,
      declaredLookCount: result.aggregate?.lookAccounting?.declaredLookCount ?? 0,
      observedLookCount: result.aggregate?.lookAccounting?.observedLookCount ?? 0,
      familywiseLookCount: descriptor.familywiseLookCount,
      familywiseLookCountSource: FAMILYWISE_LOOK_COUNT_SOURCE,
      candidateMode: input.candidateMode ?? "GRID_SEARCH",
      experimentKind: "WALK_FORWARD",
      windowPlanSha256: result.hashes?.windowPlanSha256 ?? canonicalHash(result.windowPlan ?? null)
    };
  });
}

function walkForwardLookDescriptor(request) {
  const candidateGrid = Array.isArray(request.parameterGrid) ? request.parameterGrid : [];
  const marketCount = request.schemaVersion === 2 && Array.isArray(request.markets) ? request.markets.length : 1;
  const candidateFamily = request.schemaVersion === 2
    ? { marketIds: Array.isArray(request.markets) ? request.markets.map((market) => market?.market ?? null) : [], parameterGrid: candidateGrid }
    : candidateGrid;
  const familywiseLookCount = candidateGrid.length * marketCount;
  if (!Number.isSafeInteger(familywiseLookCount)) throw new Error("WALK_FORWARD_LEDGER_FAMILYWISE_LOOK_COUNT_INVALID");
  return { candidateGridSha256: canonicalHash(candidateFamily), familywiseLookCount };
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

function buildLookReservationTrial(request, experimentKind) {
  if (request === null || typeof request !== "object" || Array.isArray(request)) {
    throw new Error("WALK_FORWARD_LEDGER_REQUEST_INVALID");
  }
  const requestSha256 = canonicalHash(request);
  const descriptor = experimentKind === "WALK_FORWARD"
    ? walkForwardLookDescriptor(request)
    : experimentKind === "PARAMETER_ROBUSTNESS"
      ? parameterRobustnessRequestGrid(request)
      : null;
  if (descriptor === null) throw new Error("WALK_FORWARD_LEDGER_EXPERIMENT_KIND_INVALID");
  if (!Number.isSafeInteger(descriptor.familywiseLookCount) || descriptor.familywiseLookCount <= 0) {
    throw new Error("WALK_FORWARD_LEDGER_RESERVATION_LOOK_COUNT_INVALID");
  }
  const requestedId = typeof request.id === "string" && SAFE_ID.test(request.id) ? request.id : null;
  return {
    ideaId: requestedId ?? `WF-${requestSha256.slice(0, 32)}`,
    variantId: requestSha256,
    kept: false,
    parameters: {
      candidateGridSha256: descriptor.candidateGridSha256,
      experimentKind,
      familywiseLookCount: descriptor.familywiseLookCount,
      familywiseLookCountSource: FAMILYWISE_LOOK_COUNT_SOURCE,
      recordType: "LOOK_RESERVATION",
      requestSha256
    }
  };
}

function appendWalkForwardLookReservation(file, request, recordedAt, anchor) {
  return appendTrial(file, buildLookReservationTrial(request, "WALK_FORWARD"), recordedAt, anchor, true);
}

function appendParameterRobustnessLookReservation(file, request, recordedAt, anchor) {
  return appendTrial(file, buildLookReservationTrial(request, "PARAMETER_ROBUSTNESS"), recordedAt, anchor, true);
}

function validateLookReservation(file, request, anchor, reservation, experimentKind) {
  if (reservation == null || !Number.isSafeInteger(reservation.seq) || reservation.seq < 1
    || typeof reservation.hash !== "string" || !/^[a-f0-9]{64}$/.test(reservation.hash)
    || anchor?.trials !== reservation.seq || anchor?.tip !== reservation.hash) {
    throw new Error("WALK_FORWARD_LEDGER_RESERVATION_ANCHOR_INVALID");
  }
  const rows = readVerifiedTrials(file, anchor);
  const row = rows[reservation.seq - 1];
  if (row?.hash !== reservation.hash
    || row.parameters?.recordType !== "LOOK_RESERVATION"
    || row.parameters?.experimentKind !== experimentKind
    || row.parameters?.requestSha256 !== canonicalHash(request)) {
    throw new Error("WALK_FORWARD_LEDGER_RESERVATION_NOT_FOUND");
  }
}

function applyResultLifecycle(file, request, trial, anchor, lifecycle, experimentKind) {
  if (lifecycle == null) return trial; // Retain legacy adapter behavior for existing callers.
  if (lifecycle.recordType === "RUN_RESULT") {
    validateLookReservation(file, request, anchor, lifecycle.reservation, experimentKind);
    trial.parameters.recordType = "RUN_RESULT";
    trial.parameters.lookReservationSeq = lifecycle.reservation.seq;
    trial.parameters.lookReservationHash = lifecycle.reservation.hash;
    return trial;
  }
  if (lifecycle.recordType === "UNRESERVED_RESULT") {
    trial.parameters.recordType = "UNRESERVED_RESULT";
    trial.parameters.requestedFamilywiseLookCount = trial.parameters.familywiseLookCount;
    trial.parameters.familywiseLookCount = 0;
    trial.parameters.declaredLookCount = 0;
    return trial;
  }
  throw new Error("WALK_FORWARD_LEDGER_RESULT_LIFECYCLE_INVALID");
}

// Verification failures are still append-only research evidence; never hide a searched grid.
function appendWalkForwardResult(file, request, record, recordedAt, anchor, lifecycle) {
  const trial = applyResultLifecycle(file, request, buildWalkForwardLedgerTrial(request, record), anchor, lifecycle, "WALK_FORWARD");
  return appendTrial(file, trial, recordedAt, anchor, true);
}

function appendParameterRobustnessResult(file, request, record, recordedAt, anchor, lifecycle) {
  const trial = applyResultLifecycle(file, request, buildParameterRobustnessLedgerTrial(request, record), anchor, lifecycle, "PARAMETER_ROBUSTNESS");
  return appendTrial(file, trial, recordedAt, anchor, true);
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
  appendParameterRobustnessResult,
  appendParameterRobustnessLookReservation,
  appendWalkForwardResult,
  appendWalkForwardLookReservation,
  buildParameterRobustnessLedgerTrial,
  buildWalkForwardLedgerTrial,
  countVerifiedFamilywiseLooks,
  verifyWalkForwardResultLedger,
  verifyParameterRobustnessResultLedger: verifyWalkForwardResultLedger
};
