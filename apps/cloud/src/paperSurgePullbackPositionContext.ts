import type { PaperAccountState, PaperFillRecord } from "./paperTradingExecutionLoop";
import type { SurgePullbackPositionContext } from "./paperCandidateStrategy";

const EPSILON = 1e-8;
const OFT_FAMILY = "surge-pullback-buy";

function validEntryFill(fill: PaperFillRecord, candidateId: string): boolean {
  const provenance = fill.candidateProvenance;
  const decision = provenance?.strategyDecision;
  const evidence = decision?.surgePullbackEntryEvidence;
  return fill.side === "BUY" &&
    provenance?.schemaVersion === 1 &&
    provenance.source === "CIO_DECISION_BINDING" &&
    provenance.binding.candidateId === candidateId &&
    provenance.binding.candidateStrategy?.familyId === OFT_FAMILY &&
    decision?.action === "BUY" &&
    Array.isArray(evidence?.pullbackCloses) &&
    evidence.pullbackCloses.length >= 2 &&
    evidence.pullbackCloses.length <= 5;
}

/**
 * Rebuild the OFT state only from the canonical account fill ledger and current position.
 * Ambiguous inventory, mixed strategies, missing entry evidence, or working orders return undefined.
 */
export function readSurgePullbackPositionContext(
  state: PaperAccountState,
  marketInput: string,
  candidateId: string,
  now: number,
): SurgePullbackPositionContext | undefined {
  const market = marketInput.trim().toUpperCase();
  if (!market || !candidateId.trim() || !Number.isSafeInteger(now) || now < 0) return undefined;
  const workingOrders = (state.workingOrders ?? []).filter((order) => order.market === market);
  if (workingOrders.length > 0) return undefined;

  const marketPositions = state.positions.filter((item) => item.market === market);
  if (marketPositions.length > 1) return undefined;
  const position = marketPositions[0];
  if (position != null && (!Number.isFinite(position.quantity) || position.quantity <= EPSILON ||
      !Number.isFinite(position.averageEntryPrice) || position.averageEntryPrice <= 0)) return undefined;

  const fills = state.fills.filter((fill) => fill.market === market).slice().sort((a, b) => a.filledAt - b.filledAt || a.id.localeCompare(b.id));
  let quantity = 0;
  let costBasis = 0;
  let episodeValid = false;
  let firstFillAt: number | undefined;
  let pullbackCloses: readonly (readonly [number, number])[] | undefined;
  let evidenceFingerprint: string | undefined;

  for (const fill of fills) {
    if (!Number.isFinite(fill.quantity) || fill.quantity <= 0 || !Number.isFinite(fill.price) || fill.price <= 0 ||
        !Number.isFinite(fill.fee) || fill.fee < 0 ||
        !Number.isSafeInteger(fill.filledAt) || fill.filledAt < 0 || fill.filledAt > now) return undefined;
    if (fill.side === "BUY") {
      const startsEpisode = quantity <= EPSILON;
      if (startsEpisode) {
        episodeValid = validEntryFill(fill, candidateId);
        firstFillAt = fill.filledAt;
        pullbackCloses = fill.candidateProvenance?.strategyDecision?.surgePullbackEntryEvidence?.pullbackCloses;
        evidenceFingerprint = pullbackCloses == null ? undefined : JSON.stringify(pullbackCloses);
      } else if (!episodeValid || !validEntryFill(fill, candidateId) ||
          JSON.stringify(fill.candidateProvenance?.strategyDecision?.surgePullbackEntryEvidence?.pullbackCloses) !== evidenceFingerprint) {
        episodeValid = false;
      }
      quantity += fill.quantity;
      costBasis += fill.price * fill.quantity + fill.fee;
    } else {
      if (quantity + EPSILON < fill.quantity) return undefined;
      if (quantity > EPSILON && (!episodeValid ||
          fill.candidateProvenance?.binding.candidateId !== candidateId ||
          fill.candidateProvenance?.binding.candidateStrategy?.familyId !== OFT_FAMILY)) return undefined;
      const averageCost = quantity <= EPSILON ? 0 : costBasis / quantity;
      quantity = Math.max(0, quantity - fill.quantity);
      costBasis = quantity <= EPSILON ? 0 : averageCost * quantity;
      if (quantity <= EPSILON) {
        quantity = 0;
        episodeValid = false;
        firstFillAt = undefined;
        pullbackCloses = undefined;
        evidenceFingerprint = undefined;
      }
    }
  }

  if (position == null) return Math.abs(quantity) <= EPSILON ? Object.freeze({ status: "FLAT" }) : undefined;
  if (Math.abs(quantity - position.quantity) > EPSILON || !episodeValid || firstFillAt == null ||
      pullbackCloses == null || firstFillAt > now || Math.abs(costBasis / quantity - position.averageEntryPrice) > EPSILON) return undefined;
  return Object.freeze({
    status: "OPEN",
    fillPrice: position.averageEntryPrice,
    fillAt: firstFillAt,
    pullbackCloses: Object.freeze(pullbackCloses.map(([closedAt, close]) => Object.freeze([closedAt, close] as const))),
  });
}
