/** Canonical minimum confidence for automatic PAPER candidate actions. */
export const AUTOMATIC_PAPER_MIN_CONFIDENCE = 0.55 as const;

export function automaticPaperConfidenceAllowsAction(confidence: number): boolean {
  return Number.isFinite(confidence) && confidence >= AUTOMATIC_PAPER_MIN_CONFIDENCE && confidence <= 1;
}
