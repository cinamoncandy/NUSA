"use strict";

const { readVerifiedTrials } = require("../alpha-lab/trial-controls.js");

const ZERO_HASH = "0".repeat(64);
const FAMILYWISE_LOOK_COUNT_SOURCE = "REQUEST_GRID_V1";
const VERIFIED_LOOK_COUNT_CONTEXTS = new WeakSet();

/** Read the hash-chained ledger and return an opaque context for this verified snapshot. */
function countVerifiedFamilywiseLooks(file, anchor) {
  if (anchor == null) throw new Error("WALK_FORWARD_LEDGER_ANCHOR_REQUIRED");
  const rows = readVerifiedTrials(file, anchor);
  if (rows.length !== anchor.trials || (rows.length > 0 ? rows[rows.length - 1].hash : ZERO_HASH) !== anchor.tip) {
    throw new Error("WALK_FORWARD_LEDGER_ANCHOR_NOT_CURRENT");
  }

  let priorDeclaredLookCount = 0;
  let priorLookCountFallbackRows = 0;
  let countedRows = 0;
  const reservationsBySequence = new Map();
  for (const row of rows) {
    const parameters = row.parameters;
    if (parameters?.experimentKind !== "WALK_FORWARD" && parameters?.experimentKind !== "PARAMETER_ROBUSTNESS") continue;

    if (parameters.recordType === "LOOK_RESERVATION") {
      const count = parameters.familywiseLookCount;
      if (parameters.familywiseLookCountSource !== FAMILYWISE_LOOK_COUNT_SOURCE
        || !Number.isSafeInteger(count) || count <= 0
        || typeof parameters.requestSha256 !== "string" || !/^[a-f0-9]{64}$/.test(parameters.requestSha256)
        || row.variantId !== parameters.requestSha256
        || typeof parameters.candidateGridSha256 !== "string" || !/^[a-f0-9]{64}$/.test(parameters.candidateGridSha256)) {
        throw new Error("WALK_FORWARD_LEDGER_LOOK_RESERVATION_INVALID");
      }
      reservationsBySequence.set(row.seq, row);
      priorDeclaredLookCount += count;
      if (!Number.isSafeInteger(priorDeclaredLookCount)) throw new Error("WALK_FORWARD_LEDGER_FAMILYWISE_CUMULATIVE_COUNT_INVALID");
      countedRows += 1;
      continue;
    }

    if (parameters.recordType === "RUN_RESULT") {
      const reservation = reservationsBySequence.get(parameters.lookReservationSeq);
      if (!reservation || reservation.hash !== parameters.lookReservationHash
        || reservation.parameters.experimentKind !== parameters.experimentKind
        || reservation.parameters.requestSha256 !== parameters.requestSha256
        || reservation.parameters.familywiseLookCount !== parameters.familywiseLookCount
        || reservation.parameters.candidateGridSha256 !== parameters.candidateGridSha256) {
        throw new Error("WALK_FORWARD_LEDGER_RESULT_RESERVATION_MISMATCH");
      }
      continue;
    }

    if (parameters.recordType === "UNRESERVED_RESULT") {
      if (parameters.familywiseLookCount !== 0 || parameters.declaredLookCount !== 0) {
        throw new Error("WALK_FORWARD_LEDGER_UNRESERVED_RESULT_COUNT_INVALID");
      }
      continue;
    }

    if (parameters.recordType !== undefined) throw new Error("WALK_FORWARD_LEDGER_RECORD_TYPE_INVALID");

    let count;
    if (parameters.familywiseLookCountSource === FAMILYWISE_LOOK_COUNT_SOURCE) {
      count = parameters.familywiseLookCount;
    } else {
      if ((parameters.verificationStatus !== undefined && parameters.verificationStatus !== "PASS")
        || (parameters.resultStatus !== undefined && parameters.resultStatus !== "PASS")) {
        throw new Error("WALK_FORWARD_LEDGER_LEGACY_UNVERIFIED_LOOK_COUNT_REQUIRES_RECONCILIATION");
      }
      const independentlyVerified = parameters.verificationStatus === "PASS" && parameters.resultStatus === "PASS";
      count = independentlyVerified
        ? (parameters.familywiseLookCount ?? parameters.declaredLookCount)
        : parameters.declaredLookCount;
    }
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("WALK_FORWARD_LEDGER_FAMILYWISE_LOOK_COUNT_INVALID");
    priorDeclaredLookCount += count;
    if (!Number.isSafeInteger(priorDeclaredLookCount)) throw new Error("WALK_FORWARD_LEDGER_FAMILYWISE_CUMULATIVE_COUNT_INVALID");
    if (parameters.familywiseLookCountSource !== FAMILYWISE_LOOK_COUNT_SOURCE
      && !(parameters.verificationStatus === "PASS" && parameters.resultStatus === "PASS" && parameters.familywiseLookCount !== undefined)) {
      priorLookCountFallbackRows += 1;
    }
    countedRows += 1;
  }

  const context = Object.freeze({
    priorDeclaredLookCount,
    priorLookCountFallbackRows,
    countedRows,
    verifiedLedgerRows: rows.length
  });
  VERIFIED_LOOK_COUNT_CONTEXTS.add(context);
  return context;
}

function isVerifiedFamilywiseLookCountContext(value) {
  return value !== null && typeof value === "object" && VERIFIED_LOOK_COUNT_CONTEXTS.has(value);
}

function getVerifiedFamilywiseLookCounts(value) {
  if (isVerifiedFamilywiseLookCountContext(value)) return value;
  if (value && isVerifiedFamilywiseLookCountContext(value.verifiedFamilywiseLookCounts)) {
    return value.verifiedFamilywiseLookCounts;
  }
  return null;
}

module.exports = {
  countVerifiedFamilywiseLooks,
  getVerifiedFamilywiseLookCounts,
  isVerifiedFamilywiseLookCountContext
};
