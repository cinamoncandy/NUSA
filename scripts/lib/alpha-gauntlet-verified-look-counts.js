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
  for (const row of rows) {
    const parameters = row.parameters;
    if (parameters?.experimentKind !== "WALK_FORWARD" && parameters?.experimentKind !== "PARAMETER_ROBUSTNESS") continue;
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
