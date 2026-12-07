"use strict";

// Pre-outcome AI research observations only. This module has no model, network, runtime,
// order, risk, or market-data dependency. The Alpha Lab registry supplies the durable chain.

const RECORD_KEYS = Object.freeze([
  "schemaVersion",
  "hypothesisId",
  "modelId",
  "modelVersion",
  "market",
  "observedAt",
  "regime",
  "direction",
  "setupQuality",
  "directionConfidence",
  "predictionHorizon",
  "evidenceRefs",
  "inputHash",
  "promptVersion",
  "invalidationReason",
  "aiAuthority",
]);

const HASH_RE = /^[a-f0-9]{64}$/;
const HYPOTHESIS_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MARKET_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function textIsValid(value, maximum) {
  return typeof value === "string" && value.length > 0 && value.length <= maximum &&
    value.trim() === value && !CONTROL_RE.test(value);
}

function utcTimestampIsValid(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

/**
 * Validate without interpreting directionConfidence as a probability or score threshold.
 * Unknown fields (including probability/outcome) are rejected so future data cannot silently
 * change the meaning of this pre-outcome record.
 */
function validateAiResearchRecord(value) {
  try {
    return validateAiResearchRecordUnsafe(value);
  } catch {
    return Object.freeze({ status: "INVALID", reasonCodes: Object.freeze(["RECORD_ACCESS_INVALID"]) });
  }
}

function validateAiResearchRecordUnsafe(value) {
  if (!isRecord(value)) return Object.freeze({ status: "INVALID", reasonCodes: Object.freeze(["RECORD_OBJECT_INVALID"]) });

  const errors = [];
  const keys = Object.keys(value).sort();
  const expected = [...RECORD_KEYS].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) errors.push("RECORD_KEYS_INVALID");
  if (value.schemaVersion !== 1) errors.push("SCHEMA_VERSION_INVALID");
  if (typeof value.hypothesisId !== "string" || !HYPOTHESIS_ID_RE.test(value.hypothesisId)) errors.push("HYPOTHESIS_ID_INVALID");
  for (const [field, maximum] of [["modelId", 128], ["modelVersion", 128], ["regime", 128], ["direction", 128], ["predictionHorizon", 64], ["promptVersion", 128]]) {
    if (!textIsValid(value[field], maximum)) errors.push(`${field.toUpperCase()}_INVALID`);
  }
  if (typeof value.market !== "string" || !MARKET_RE.test(value.market)) errors.push("MARKET_INVALID");
  if (!utcTimestampIsValid(value.observedAt)) errors.push("OBSERVED_AT_INVALID");
  if (!(typeof value.setupQuality === "string" && textIsValid(value.setupQuality, 256)) &&
      !(typeof value.setupQuality === "number" && Number.isFinite(value.setupQuality))) errors.push("SETUP_QUALITY_INVALID");
  if (typeof value.directionConfidence !== "number" || !Number.isFinite(value.directionConfidence)) errors.push("DIRECTION_CONFIDENCE_INVALID");
  if (!Array.isArray(value.evidenceRefs) || value.evidenceRefs.length === 0 || value.evidenceRefs.length > 64 ||
      value.evidenceRefs.some((item) => !textIsValid(item, 512)) || new Set(value.evidenceRefs).size !== value.evidenceRefs.length) {
    errors.push("EVIDENCE_REFS_INVALID");
  }
  if (typeof value.inputHash !== "string" || !HASH_RE.test(value.inputHash)) errors.push("INPUT_HASH_INVALID");
  if (value.invalidationReason !== null && !textIsValid(value.invalidationReason, 512)) errors.push("INVALIDATION_REASON_INVALID");
  if (value.aiAuthority !== "ZERO_AUTHORITY") errors.push("AI_AUTHORITY_INVALID");

  if (errors.length > 0) return Object.freeze({ status: "INVALID", reasonCodes: Object.freeze([...new Set(errors)]) });

  const record = {
    schemaVersion: 1,
    hypothesisId: value.hypothesisId,
    modelId: value.modelId,
    modelVersion: value.modelVersion,
    market: value.market,
    observedAt: value.observedAt,
    regime: value.regime,
    direction: value.direction,
    setupQuality: typeof value.setupQuality === "number" && Object.is(value.setupQuality, -0) ? 0 : value.setupQuality,
    directionConfidence: Object.is(value.directionConfidence, -0) ? 0 : value.directionConfidence,
    predictionHorizon: value.predictionHorizon,
    evidenceRefs: Object.freeze([...value.evidenceRefs].sort()),
    inputHash: value.inputHash,
    promptVersion: value.promptVersion,
    invalidationReason: value.invalidationReason,
    aiAuthority: "ZERO_AUTHORITY",
  };
  return Object.freeze({ status: "VALID", record: Object.freeze(record) });
}

module.exports = { validateAiResearchRecord };
