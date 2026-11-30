/** Public Lab-tab projection. This contract deliberately contains no measurements or authority fields. */
/**
 * Every outcome the registry records is a claim recorded by whoever ran the study, never a verified result: the export
 * prefixes it with CLAIMED_ and the phone accepts nothing else, so a bare PASS can never be shown as a verified pass.
 */
export const ALPHA_LAB_LAST_VERDICT_CODES = Object.freeze([
  "CLAIMED_PASS",
  "CLAIMED_FAIL",
  "CLAIMED_FAIL_EARLY",
  "CLAIMED_NOT_INFORMATIVE",
  "CLAIMED_NO_INFORMATION_YET",
] as const);

export const ALPHA_LAB_STATES = Object.freeze([
  "REGISTERED",
  "OPEN_WITH_VERDICTS",
  "RETIRED",
  "CLAIMED_PASS",
  "CLAIMED_FAIL",
  "CLAIMED_FAIL_EARLY",
] as const);

export type AlphaLabLastVerdictCode = (typeof ALPHA_LAB_LAST_VERDICT_CODES)[number];
export type AlphaLabHypothesisState = (typeof ALPHA_LAB_STATES)[number];

export interface AlphaLabStatusHypothesis {
  readonly id: string;
  readonly shortNameKo: string;
  readonly state: AlphaLabHypothesisState;
  readonly nextLookDate: string | null;
  readonly lastVerdictCode: AlphaLabLastVerdictCode | null;
}

export interface AlphaLabStatusSnapshot {
  readonly schemaVersion: 1;
  readonly hypotheses: readonly AlphaLabStatusHypothesis[];
}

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

/** Rejects extra fields so future measurements cannot silently leak into the phone projection. */
export function validateAlphaLabStatusSnapshot(value: unknown): AlphaLabStatusSnapshot {
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "hypotheses"]) || value.schemaVersion !== 1) {
    throw new Error("ALPHA_LAB_STATUS_SCHEMA_INVALID");
  }
  if (!Array.isArray(value.hypotheses) || value.hypotheses.length > 1_000) throw new Error("ALPHA_LAB_STATUS_HYPOTHESES_INVALID");
  const ids = new Set<string>();
  const hypotheses = value.hypotheses.map((entry): AlphaLabStatusHypothesis => {
    if (!isRecord(entry) || !hasExactKeys(entry, ["id", "shortNameKo", "state", "nextLookDate", "lastVerdictCode"])) {
      throw new Error("ALPHA_LAB_STATUS_ENTRY_INVALID");
    }
    if (typeof entry.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(entry.id) || ids.has(entry.id)) {
      throw new Error("ALPHA_LAB_STATUS_ID_INVALID");
    }
    ids.add(entry.id);
    if (typeof entry.shortNameKo !== "string" || entry.shortNameKo.trim() !== entry.shortNameKo || entry.shortNameKo.length === 0 || entry.shortNameKo.length > 80 || /[\u0000-\u001f\u007f]/.test(entry.shortNameKo)) {
      throw new Error("ALPHA_LAB_STATUS_NAME_INVALID");
    }
    if (typeof entry.state !== "string" || !(ALPHA_LAB_STATES as readonly string[]).includes(entry.state)) {
      throw new Error("ALPHA_LAB_STATUS_STATE_INVALID");
    }
    if (entry.nextLookDate !== null && !isUtcDate(entry.nextLookDate)) throw new Error("ALPHA_LAB_STATUS_LOOK_DATE_INVALID");
    if (entry.lastVerdictCode !== null && (typeof entry.lastVerdictCode !== "string" || !(ALPHA_LAB_LAST_VERDICT_CODES as readonly string[]).includes(entry.lastVerdictCode))) {
      throw new Error("ALPHA_LAB_STATUS_VERDICT_INVALID");
    }
    const state = entry.state as AlphaLabHypothesisState;
    const verdict = entry.lastVerdictCode as AlphaLabLastVerdictCode | null;
    if (state === "REGISTERED" && (verdict !== null || entry.nextLookDate === null)) throw new Error("ALPHA_LAB_STATUS_STATE_INCONSISTENT");
    if (state === "OPEN_WITH_VERDICTS" && verdict === null) throw new Error("ALPHA_LAB_STATUS_STATE_INCONSISTENT");
    if (state === "RETIRED" && entry.nextLookDate !== null) throw new Error("ALPHA_LAB_STATUS_STATE_INCONSISTENT");
    if ((state === "CLAIMED_PASS" || state === "CLAIMED_FAIL" || state === "CLAIMED_FAIL_EARLY") && (verdict !== state || entry.nextLookDate !== null)) {
      throw new Error("ALPHA_LAB_STATUS_STATE_INCONSISTENT");
    }
    return Object.freeze({
      id: entry.id,
      shortNameKo: entry.shortNameKo,
      state,
      nextLookDate: entry.nextLookDate as string | null,
      lastVerdictCode: verdict,
    });
  });
  return Object.freeze({ schemaVersion: 1, hypotheses: Object.freeze(hypotheses) });
}
