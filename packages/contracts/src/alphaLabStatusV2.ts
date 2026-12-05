/**
 * Alpha Lab status contract v2 (design docs/ALPHA_LAB_PHONE_STATUS_V2_DESIGN_2026-12-01.md, section 6). Display-only: the recording health, the gated
 * evaluation points and the review scope. It is a SEPARATE validator beside v1 (alphaLabStatus.ts), which is not changed: a v1 reader never sees v2.
 *
 * Every object has exactly the listed keys, every enum is closed, dates are real UTC dates, numbers are finite, and no return key may appear anywhere
 * except inside the `result` of a PUBLISHED evaluation point. A missing, extra or inconsistent field throws a fixed error code; nothing is repaired.
 */
import {
  ALPHA_LAB_LAST_VERDICT_CODES,
  ALPHA_LAB_STATES,
  validateAlphaLabStatusSnapshot,
  type AlphaLabHypothesisState,
  type AlphaLabLastVerdictCode,
} from "./alphaLabStatus";

export const ALPHA_LAB_RECORDING_STATUSES = Object.freeze(["NOT_STARTED", "RECORDING", "STALE", "INTERRUPTED", "UNKNOWN"] as const);
export const ALPHA_LAB_INTERRUPTION_CODES = Object.freeze(["RUN_FAILED", "PREDECESSOR_MISSING", "ANCHOR_MISMATCH", "ARTIFACT_EXPIRED", "GENESIS_BLOCKED", "OTHER"] as const);
export const ALPHA_LAB_WITHHELD_CODES = Object.freeze([
  "DATE_UNKNOWN", "CLOCK_INVALID", "SCHEDULE_UNVERIFIED", "CHAIN_UNVERIFIED", "TOO_FEW_DAYS", "NO_DATA_DAYS", "GAP_MARKETS", "RECORDING_STALE", "SUMMARY_INVALID",
] as const);
export const ALPHA_LAB_REVIEW_VERDICT_CODES = Object.freeze(["CONFIRMED", "REJECTED", "NEEDS_MORE_DATA"] as const);

export type AlphaLabRecordingStatus = (typeof ALPHA_LAB_RECORDING_STATUSES)[number];
export type AlphaLabInterruptionCode = (typeof ALPHA_LAB_INTERRUPTION_CODES)[number];
export type AlphaLabWithheldCode = (typeof ALPHA_LAB_WITHHELD_CODES)[number];
export type AlphaLabReviewVerdictCode = (typeof ALPHA_LAB_REVIEW_VERDICT_CODES)[number];

export interface AlphaLabV2Research {
  readonly state: AlphaLabHypothesisState;
  readonly nextLookDate: string | null;
  readonly lastVerdictCode: AlphaLabLastVerdictCode | null;
}
export interface AlphaLabV2Recording {
  readonly status: AlphaLabRecordingStatus;
  readonly lastGoodObservationDay: string | null;
  readonly okDays: number;
  readonly noDataDays: number;
  readonly interruption: null | { readonly sinceDay: string; readonly reasonCode: AlphaLabInterruptionCode; readonly runId: number };
}
interface AlphaLabV2PointBase {
  readonly pointIndex: number;
  readonly evaluationDay: string;
  readonly minimumOkDays: number;
  readonly windowFromDay: string;
  readonly lowSample: boolean;
}
export type AlphaLabV2EvaluationPoint =
  | (AlphaLabV2PointBase & { readonly status: "NOT_DUE" })
  | (AlphaLabV2PointBase & { readonly status: "WITHHELD"; readonly reasonCode: AlphaLabWithheldCode })
  | (AlphaLabV2PointBase & {
    readonly status: "PUBLISHED";
    readonly result: { readonly fromDay: string; readonly toDay: string; readonly okDays: number; readonly strategyNetReturn: number; readonly benchmarkReturn: number; readonly excessReturn: number };
  });
export type AlphaLabV2Evaluation =
  | { readonly points: readonly AlphaLabV2EvaluationPoint[] }
  | { readonly status: "WITHHELD"; readonly reasonCode: "SCHEDULE_UNVERIFIED"; readonly points: readonly [] };
export interface AlphaLabV2Review {
  readonly reviewedThroughDay: string;
  readonly recordTipSha256: string;
  readonly observationCount: number;
  readonly verdictCode: AlphaLabReviewVerdictCode;
  readonly coversThroughDay: string | null;
  readonly observationsSinceReview: number;
  readonly currentTipMatches: boolean;
}
export interface AlphaLabV2Hypothesis {
  readonly id: string;
  readonly shortNameKo: string;
  readonly research: AlphaLabV2Research;
  readonly recording: AlphaLabV2Recording;
  readonly evaluation: AlphaLabV2Evaluation;
  readonly review: AlphaLabV2Review | null;
}
export interface AlphaLabStatusSnapshotV2 {
  readonly schemaVersion: 2;
  readonly hypotheses: readonly AlphaLabV2Hypothesis[];
}

const RETURN_KEYS = new Set(["strategyNetReturn", "benchmarkReturn", "excessReturn"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}
function isUtcDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isMember = (list: readonly string[], value: unknown): boolean => typeof value === "string" && list.includes(value);
function fail(code: string): never { throw new Error(code); }

/** A return key anywhere outside a PUBLISHED result is refused, whatever the shape around it (defence in depth beside the exact-key checks). */
function assertNoReturnKeysOutsideResults(value: unknown, insidePublishedResult: boolean): void {
  if (Array.isArray(value)) { for (const item of value) assertNoReturnKeysOutsideResults(item, false); return; }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (RETURN_KEYS.has(key) && !insidePublishedResult) fail("ALPHA_LAB_STATUS_V2_RETURN_OUTSIDE_RESULT");
    assertNoReturnKeysOutsideResults(child, key === "result" && value.status === "PUBLISHED");
  }
}

function validateRecording(value: unknown): AlphaLabV2Recording {
  if (!isRecord(value) || !hasExactKeys(value, ["status", "lastGoodObservationDay", "okDays", "noDataDays", "interruption"])) fail("ALPHA_LAB_STATUS_V2_RECORDING_INVALID");
  if (!isMember(ALPHA_LAB_RECORDING_STATUSES, value.status) || !isCount(value.okDays) || !isCount(value.noDataDays) ||
      (value.lastGoodObservationDay !== null && !isUtcDate(value.lastGoodObservationDay))) fail("ALPHA_LAB_STATUS_V2_RECORDING_INVALID");
  const status = value.status as AlphaLabRecordingStatus;
  const interruption = value.interruption;
  if (interruption !== null) {
    if (!isRecord(interruption) || !hasExactKeys(interruption, ["sinceDay", "reasonCode", "runId"]) || !isUtcDate(interruption.sinceDay) ||
        !isMember(ALPHA_LAB_INTERRUPTION_CODES, interruption.reasonCode) || typeof interruption.runId !== "number" || !Number.isSafeInteger(interruption.runId) || interruption.runId < 1) {
      fail("ALPHA_LAB_STATUS_V2_INTERRUPTION_INVALID");
    }
  }
  // INTERRUPTED needs its interruption; every other status must not carry one (STALE means no failure was seen).
  if ((status === "INTERRUPTED") !== (interruption !== null)) fail("ALPHA_LAB_STATUS_V2_RECORDING_INCONSISTENT");
  if ((status === "RECORDING" || status === "STALE") && value.lastGoodObservationDay === null) fail("ALPHA_LAB_STATUS_V2_RECORDING_INCONSISTENT");
  if (status === "NOT_STARTED" && (value.lastGoodObservationDay !== null || value.okDays !== 0 || value.noDataDays !== 0)) fail("ALPHA_LAB_STATUS_V2_RECORDING_INCONSISTENT");
  return Object.freeze({
    status, lastGoodObservationDay: value.lastGoodObservationDay as string | null, okDays: value.okDays, noDataDays: value.noDataDays,
    interruption: interruption === null ? null : Object.freeze({ sinceDay: (interruption as Record<string, unknown>).sinceDay as string,
      reasonCode: (interruption as Record<string, unknown>).reasonCode as AlphaLabInterruptionCode, runId: (interruption as Record<string, unknown>).runId as number }),
  });
}

const POINT_BASE_KEYS = ["pointIndex", "evaluationDay", "minimumOkDays", "windowFromDay", "lowSample", "status"] as const;

function validatePoint(value: unknown, expectedIndex: number): AlphaLabV2EvaluationPoint {
  if (!isRecord(value) || !POINT_BASE_KEYS.every((key) => key in value)) fail("ALPHA_LAB_STATUS_V2_POINT_INVALID");
  const status = value.status;
  const expectedKeys = status === "NOT_DUE" ? [...POINT_BASE_KEYS] : status === "WITHHELD" ? [...POINT_BASE_KEYS, "reasonCode"] : status === "PUBLISHED" ? [...POINT_BASE_KEYS, "result"] : null;
  if (expectedKeys === null || !hasExactKeys(value, expectedKeys)) fail("ALPHA_LAB_STATUS_V2_POINT_INVALID");
  if (value.pointIndex !== expectedIndex || !isUtcDate(value.evaluationDay) || !isUtcDate(value.windowFromDay) || value.evaluationDay < value.windowFromDay ||
      typeof value.minimumOkDays !== "number" || !Number.isSafeInteger(value.minimumOkDays) || value.minimumOkDays < 1 || typeof value.lowSample !== "boolean") {
    fail("ALPHA_LAB_STATUS_V2_POINT_INVALID");
  }
  const base = { pointIndex: expectedIndex, evaluationDay: value.evaluationDay, minimumOkDays: value.minimumOkDays, windowFromDay: value.windowFromDay, lowSample: value.lowSample };
  if (status === "NOT_DUE") return Object.freeze({ ...base, status: "NOT_DUE" as const });
  if (status === "WITHHELD") {
    if (!isMember(ALPHA_LAB_WITHHELD_CODES, value.reasonCode)) fail("ALPHA_LAB_STATUS_V2_REASON_INVALID");
    return Object.freeze({ ...base, status: "WITHHELD" as const, reasonCode: value.reasonCode as AlphaLabWithheldCode });
  }
  const result = value.result;
  if (!isRecord(result) || !hasExactKeys(result, ["fromDay", "toDay", "okDays", "strategyNetReturn", "benchmarkReturn", "excessReturn"])) fail("ALPHA_LAB_STATUS_V2_RESULT_INVALID");
  const figures = [result.strategyNetReturn, result.benchmarkReturn, result.excessReturn];
  if (result.fromDay !== value.windowFromDay || result.toDay !== value.evaluationDay || typeof result.okDays !== "number" || !Number.isSafeInteger(result.okDays) || result.okDays < 1 ||
      figures.some((figure) => typeof figure !== "number" || !Number.isFinite(figure) || figure < -1 || figure > 100) ||
      Math.abs((result.strategyNetReturn as number) - (result.benchmarkReturn as number) - (result.excessReturn as number)) > 1e-9) fail("ALPHA_LAB_STATUS_V2_RESULT_INVALID");
  return Object.freeze({ ...base, status: "PUBLISHED" as const, result: Object.freeze({
    fromDay: result.fromDay as string, toDay: result.toDay as string, okDays: result.okDays,
    strategyNetReturn: result.strategyNetReturn as number, benchmarkReturn: result.benchmarkReturn as number, excessReturn: result.excessReturn as number }) });
}

function validateEvaluation(value: unknown): AlphaLabV2Evaluation {
  if (!isRecord(value)) fail("ALPHA_LAB_STATUS_V2_EVALUATION_INVALID");
  if ("status" in value) {
    // The schedule is unverified: no dates, no points, no returns.
    if (!hasExactKeys(value, ["status", "reasonCode", "points"]) || value.status !== "WITHHELD" || value.reasonCode !== "SCHEDULE_UNVERIFIED" ||
        !Array.isArray(value.points) || value.points.length !== 0) fail("ALPHA_LAB_STATUS_V2_EVALUATION_INVALID");
    return Object.freeze({ status: "WITHHELD", reasonCode: "SCHEDULE_UNVERIFIED", points: Object.freeze([]) as readonly [] });
  }
  if (!hasExactKeys(value, ["points"]) || !Array.isArray(value.points) || value.points.length < 1 || value.points.length > 4) fail("ALPHA_LAB_STATUS_V2_EVALUATION_INVALID");
  const points = value.points.map((point, index) => validatePoint(point, index + 1));
  let sawNotDue = false;
  let previousDay = "";
  for (const point of points) {
    if (point.evaluationDay <= previousDay) fail("ALPHA_LAB_STATUS_V2_POINT_ORDER_INVALID");
    previousDay = point.evaluationDay;
    if (point.status === "PUBLISHED" && sawNotDue) fail("ALPHA_LAB_STATUS_V2_POINT_ORDER_INVALID");
    if (point.status === "NOT_DUE") sawNotDue = true;
  }
  return Object.freeze({ points: Object.freeze(points) });
}

function validateReview(value: unknown): AlphaLabV2Review | null {
  if (value === null) return null;
  if (!isRecord(value) || !hasExactKeys(value, ["reviewedThroughDay", "recordTipSha256", "observationCount", "verdictCode", "coversThroughDay", "observationsSinceReview", "currentTipMatches"]) ||
      !isUtcDate(value.reviewedThroughDay) || typeof value.recordTipSha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.recordTipSha256) ||
      !isCount(value.observationCount) || value.observationCount < 1 || !isMember(ALPHA_LAB_REVIEW_VERDICT_CODES, value.verdictCode) ||
      !isCount(value.observationsSinceReview) || typeof value.currentTipMatches !== "boolean" ||
      (value.coversThroughDay !== null && !isUtcDate(value.coversThroughDay))) fail("ALPHA_LAB_STATUS_V2_REVIEW_INVALID");
  // A review counts only while the recomputed chain still has the reviewed tip: coversThroughDay is that day, or null when the tip changed.
  if (value.coversThroughDay !== (value.currentTipMatches ? value.reviewedThroughDay : null)) fail("ALPHA_LAB_STATUS_V2_REVIEW_INCONSISTENT");
  return Object.freeze({
    reviewedThroughDay: value.reviewedThroughDay, recordTipSha256: value.recordTipSha256, observationCount: value.observationCount,
    verdictCode: value.verdictCode as AlphaLabReviewVerdictCode, coversThroughDay: value.coversThroughDay as string | null,
    observationsSinceReview: value.observationsSinceReview, currentTipMatches: value.currentTipMatches,
  });
}

/** Rejects anything that is not exactly the v2 shape; returns a deeply frozen copy. */
export function validateAlphaLabStatusSnapshotV2(input: unknown): AlphaLabStatusSnapshotV2 {
  // The input is read ONCE into plain JSON data before any rule runs: a getter, a Proxy or a sparse array cannot show one value to a check and another to the
  // copy, a hole becomes null (refused), and a cyclic, too deep or throwing input is refused with a fixed code instead of a stack overflow.
  let value: unknown;
  try {
    const text = JSON.stringify(input);
    if (typeof text !== "string") fail("ALPHA_LAB_STATUS_V2_SCHEMA_INVALID");
    value = JSON.parse(text);
  } catch {
    return fail("ALPHA_LAB_STATUS_V2_SCHEMA_INVALID");
  }
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "hypotheses"]) || value.schemaVersion !== 2) fail("ALPHA_LAB_STATUS_V2_SCHEMA_INVALID");
  if (!Array.isArray(value.hypotheses) || value.hypotheses.length > 1_000) fail("ALPHA_LAB_STATUS_V2_HYPOTHESES_INVALID");
  assertNoReturnKeysOutsideResults(value, false);
  const ids = new Set<string>();
  const hypotheses = value.hypotheses.map((entry): AlphaLabV2Hypothesis => {
    if (!isRecord(entry) || !hasExactKeys(entry, ["id", "shortNameKo", "research", "recording", "evaluation", "review"])) fail("ALPHA_LAB_STATUS_V2_ENTRY_INVALID");
    if (!isRecord(entry.research) || !hasExactKeys(entry.research, ["state", "nextLookDate", "lastVerdictCode"])) fail("ALPHA_LAB_STATUS_V2_RESEARCH_INVALID");
    // The research block is the v1 projection: identity, name, state and verdict rules are validated by v1 itself, not by a copy of them.
    const research = validateAlphaLabStatusSnapshot({ schemaVersion: 1, hypotheses: [{ id: entry.id, shortNameKo: entry.shortNameKo, ...entry.research }] }).hypotheses[0];
    if (ids.has(research.id)) fail("ALPHA_LAB_STATUS_ID_INVALID");
    ids.add(research.id);
    return Object.freeze({
      id: research.id, shortNameKo: research.shortNameKo,
      research: Object.freeze({ state: research.state, nextLookDate: research.nextLookDate, lastVerdictCode: research.lastVerdictCode }),
      recording: validateRecording(entry.recording),
      evaluation: validateEvaluation(entry.evaluation),
      review: validateReview(entry.review),
    });
  });
  return Object.freeze({ schemaVersion: 2, hypotheses: Object.freeze(hypotheses) });
}

export { ALPHA_LAB_STATES, ALPHA_LAB_LAST_VERDICT_CODES };
