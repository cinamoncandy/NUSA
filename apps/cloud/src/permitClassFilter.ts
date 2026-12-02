/**
 * CP3 evidence exclusion (docs/COMMISSIONING_PERMIT_DESIGN_2026-11-30.md section 5, WO-RISK-20261201-CODEX-COMMISSIONING-CP3-EVIDENCE-EXCLUSION).
 *
 * A COMMISSIONING row is an owner-granted, capped test of the PAPER order machinery; it is never evidence about any strategy. Every evidence consumer
 * decides with this one pure helper whether a row may be COUNTED. The rule fails closed: anything that is not clearly strategy evidence is dropped.
 *
 * This file writes nothing and creates no order path, grant or permit store row (CP1/CP2 are separate work orders).
 */

export type PermitClass = "STRATEGY" | "COMMISSIONING";

/**
 * Rows WITHOUT a permitClass written before this instant are legacy strategy evidence and keep counting exactly as before; an untagged row at or after
 * it is dropped (a future commissioning row that is ever written without a class must not count). The instant must be strictly later than the merge
 * of the change that introduces it; if the merge slips past it, raise it in a new commit before merge. Later changes only by an owner-visible PR.
 */
export const LEGACY_UNTAGGED_UNTIL = "2026-12-03T00:00:00Z";
const LEGACY_UNTAGGED_UNTIL_MS = Date.parse(LEGACY_UNTAGGED_UNTIL);

/** Reads the time of a row that carries no class: an ISO-8601 UTC string or epoch milliseconds, else undefined. */
export type RowTimeReader = (row: Readonly<Record<string, unknown>>) => unknown;

/** The existing time field of each evidence type (verified in the repository; see the PR body). */
export const rowTimeOf = Object.freeze({
  /** PaperFillRecord.filledAt (epoch ms). */
  fill: (row) => row.filledAt,
  /** PaperAccountingJournalEntry.occurredAt (epoch ms). */
  journalEntry: (row) => row.occurredAt,
  /** PaperOrderRecord.submittedAt / PaperAccountState.updatedAt style order and account rows. */
  order: (row) => row.submittedAt ?? row.updatedAt,
  /** Decision rows: decidedAt. */
  decision: (row) => row.decidedAt,
} satisfies Record<string, RowTimeReader>);

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function instantMs(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === "string" && ISO_UTC.test(value)) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/**
 * true only for strategy evidence:
 *  - permitClass "STRATEGY" counts (its time is never read);
 *  - permitClass "COMMISSIONING", and ANY other value (unknown, null, wrong type), is dropped;
 *  - an ABSENT class counts only for a legacy row: a readable time strictly before LEGACY_UNTAGGED_UNTIL. At or after the cutoff, or with a missing or
 *    unparsable time, it is dropped;
 *  - anything that is not an object is dropped.
 */
export function isStrategyEvidence(row: unknown, readTime: RowTimeReader): boolean {
  try {
    if (row === null || typeof row !== "object" || Array.isArray(row)) return false;
    const record = row as Readonly<Record<string, unknown>>;
    const permitClass = record.permitClass;
    if (permitClass !== undefined) return permitClass === "STRATEGY";
    const at = instantMs(readTime(record));
    return at !== null && at < LEGACY_UNTAGGED_UNTIL_MS;
  } catch {
    // A getter, a Proxy or a reader that throws is not evidence.
    return false;
  }
}

/** Keeps only strategy evidence, in the original order; a non-array input yields an empty list. */
export function strategyEvidenceOnly<T>(rows: readonly T[] | null | undefined, readTime: RowTimeReader): readonly T[] {
  return Array.isArray(rows) ? rows.filter((row) => isStrategyEvidence(row, readTime)) : [];
}
