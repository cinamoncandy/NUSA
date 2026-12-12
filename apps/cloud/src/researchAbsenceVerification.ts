import { createHash } from "node:crypto";

/**
 * Verification that every target bar an ALLOW dataset manifest leaves out is explained by exchange-confirmed absence of its
 * source (1m) minutes. It is a pure function so each refusal can be tested on its own with crafted inputs (the materializer never
 * produces such inputs, which is exactly why the checks must hold when it does not). Any doubt refuses; nothing is honoured
 * without a positive match.
 */
export const ABSENCE_SOURCE_INTERVAL_MS = 60_000;

export interface AbsenceRun {
  readonly firstAbsentCloseMs: number;
  readonly lastAbsentCloseMs: number;
  readonly evidenceFingerprintSha256: string;
}

export type AbsenceVerification =
  | { readonly ok: true; readonly excludedCloses: Set<number> }
  | { readonly ok: false; readonly reason: "DATASET_MANIFEST_ABSENCE_UNVERIFIED" | "DATASET_MANIFEST_CONTENT_MISMATCH" };

export interface AbsenceVerificationInput {
  /** Target-interval closes the manifest leaves out. */
  readonly missingTargetCloses: readonly number[];
  readonly targetIntervalMs: number;
  /** Source (1m) closes that exist inside one target bar (firstSourceClose..targetClose). May throw. */
  readonly readSourceCloses: (firstSourceClose: number, targetClose: number) => readonly number[];
  /** Exchange-confirmed absence runs covering the given source-minute range. May throw. */
  readonly listAbsence: ((from: number, to: number) => readonly AbsenceRun[]) | undefined;
  /** The manifest's transformationConfigSha256 and rawSourceIdentitySha256s. */
  readonly expectedConfigSha256: string;
  readonly rawSourceIdentitySha256s: readonly string[];
}

export function absenceConfigSha256(targetIntervalMs: number, absences: readonly AbsenceRun[]): string {
  return createHash("sha256").update(JSON.stringify({
    sourceIntervalMs: ABSENCE_SOURCE_INTERVAL_MS,
    targetIntervalMs,
    ordering: "OPEN_TIME_ASC",
    missingCandlePolicy: "EXCHANGE_CONFIRMED_ABSENCE_ONLY",
    confirmedAbsentRuns: absences.map((run) => [run.firstAbsentCloseMs, run.lastAbsentCloseMs, run.evidenceFingerprintSha256]),
  }), "utf8").digest("hex");
}

export function verifyConfirmedAbsence(input: AbsenceVerificationInput): AbsenceVerification {
  const unverified = { ok: false, reason: "DATASET_MANIFEST_ABSENCE_UNVERIFIED" } as const;
  const mismatch = { ok: false, reason: "DATASET_MANIFEST_CONTENT_MISMATCH" } as const;
  const source = ABSENCE_SOURCE_INTERVAL_MS;
  if (![source, 900_000, 3_600_000].includes(input.targetIntervalMs) || input.listAbsence == null) return unverified;

  // A missing source minute makes its containing aggregate bar unavailable; every missing target bar must hold at least one.
  const missingSourceCloses: number[] = [];
  const excludedCloses = new Set<number>();
  for (const targetClose of input.missingTargetCloses) {
    const firstSourceClose = targetClose - input.targetIntervalMs + source;
    let sourceRows: readonly number[];
    try { sourceRows = input.readSourceCloses(firstSourceClose, targetClose); } catch { return unverified; }
    const present = new Set<number>();
    for (const close of sourceRows) {
      if (!Number.isSafeInteger(close) || close < firstSourceClose || close > targetClose || close % source !== 0 || present.has(close)) return mismatch;
      present.add(close);
    }
    const missingBeforeTarget = missingSourceCloses.length;
    for (let close = firstSourceClose; close <= targetClose; close += source) if (!present.has(close)) missingSourceCloses.push(close);
    if (missingSourceCloses.length === missingBeforeTarget) return unverified;
    excludedCloses.add(targetClose);
  }
  if (missingSourceCloses.length === 0) return unverified;

  let absences: readonly AbsenceRun[];
  try { absences = input.listAbsence(missingSourceCloses[0]!, missingSourceCloses[missingSourceCloses.length - 1]!); } catch { return unverified; }
  if (absenceConfigSha256(input.targetIntervalMs, absences) !== input.expectedConfigSha256) return unverified;
  if (absences.some((run) => !input.rawSourceIdentitySha256s.includes(run.evidenceFingerprintSha256))) return unverified;
  if (missingSourceCloses.some((close) => !absences.some((run) => close >= run.firstAbsentCloseMs && close <= run.lastAbsentCloseMs))) return unverified;
  return { ok: true, excludedCloses };
}
