import { decideCio, type CioDecision, type PaperCandidateExecutionBinding } from "./cioDecisionEngine";
import { runIntelligenceEngineV10 } from "./intelligenceEngineV10";
import { runPortfolioEngineV10 } from "./portfolioEngineV10";
import type { MobileDashboardApiInput } from "./mobileDashboardApi";
import type { CloudDashboardStateProvider } from "./cloudDashboardStateProvider";
import type { IntelligenceObservation } from "./marketIntelligenceFusion";
import { evaluatePaperCandidateStrategy } from "./paperCandidateStrategy";
import {
  evaluatePaperSurgePullbackCandidate,
  PAPER_MINUTE_MS,
  SURGE_PULLBACK_FAMILY_ID,
  type CompletedPaperMinuteClose,
  type SurgePullbackPositionContext as CanonicalSurgePullbackPositionContext,
} from "./paperSurgePullbackContract";

export interface PaperCandidateBindingProvider {
  read(market: string, decisionAt: number): PaperCandidateExecutionBinding | undefined;
}

export interface CloudRuntimeDashboardHydratorOptions {
  readonly now?: () => number;
  readonly maxPaperAllocation?: number;
  readonly paperCandidateBindingProvider?: PaperCandidateBindingProvider;
  /** Completed 1-minute closes per market. OFT waits when unavailable; other candidate families may use ticker observations. */
  readonly paperCandidateMinuteCloses?: (market: string, now: number) => readonly (readonly [number, number])[];
  readonly paperCandidatePositionContext?: (market: string, candidateId: string | undefined, now: number) => CanonicalSurgePullbackPositionContext | undefined;
}

const DEFAULT_MAX_PAPER_ALLOCATION = 0.1;
const operatorPrincipal = Object.freeze({ userId: "operator", scopes: Object.freeze(["dashboard:read"]) });
const clampUnit = (value: number): number => Math.min(1, Math.max(0, value));

/**
 * Composes the safe Cloud PAPER runtime state through the canonical 10X-S module entrypoints.
 * Market-scoped evidence produces a market-scoped CIO decision; evidence without a market
 * remains advisory only.
 *
 * A challenger binding is read-only provenance supplied by the closed-learning
 * composition root. `decideCio` validates it again at the decision timestamp and
 * keeps it `BOUND_UNVERIFIED`; this hydrator never creates candidate identity and
 * never grants LIVE or production-mutation authority.
 */
export class CloudRuntimeDashboardHydrator {
  private readonly now: () => number;
  private readonly maxPaperAllocation: number;
  private readonly paperCandidateBindingProvider?: PaperCandidateBindingProvider;
  private paperCandidateMinuteCloses?: (market: string, now: number) => readonly (readonly [number, number])[] | undefined;
  private paperCandidatePositionContext?: (market: string, candidateId: string | undefined, now: number) => CanonicalSurgePullbackPositionContext | undefined;

  public constructor(options: CloudRuntimeDashboardHydratorOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.maxPaperAllocation = options.maxPaperAllocation ?? DEFAULT_MAX_PAPER_ALLOCATION;
    this.paperCandidateBindingProvider = options.paperCandidateBindingProvider;
    this.paperCandidateMinuteCloses = options.paperCandidateMinuteCloses;
    this.paperCandidatePositionContext = options.paperCandidatePositionContext;
    if (!Number.isFinite(this.maxPaperAllocation) || this.maxPaperAllocation <= 0 || this.maxPaperAllocation > 1) {
      throw new Error("maxPaperAllocation must be in (0, 1]");
    }
  }

  public setPaperCandidatePositionContextProvider(
    read: (market: string, candidateId: string | undefined, now: number) => CanonicalSurgePullbackPositionContext | undefined,
  ): void {
    this.paperCandidatePositionContext = read;
  }

  public setPaperCandidateMinuteCloseProvider(
    read: (market: string, now: number) => readonly (readonly [number, number])[] | undefined,
  ): void {
    this.paperCandidateMinuteCloses = read;
  }

  public hydrate(provider: CloudDashboardStateProvider, observations: readonly IntelligenceObservation[] = []): void {
    try {
      const now = this.now();
      if (!Number.isSafeInteger(now) || now < 0) throw new Error("runtime clock is invalid");
      const validObservations = observations.filter((observation) => observation.expiresAt >= now && observation.observedAt <= now);
      const intelligence = runIntelligenceEngineV10({
        now,
        observations: validObservations.length > 0
          ? validObservations
          : [{
            id: "runtime-no-market-data",
            source: "RISK",
            sentiment: 0,
            confidence: 0,
            observedAt: now,
            expiresAt: now,
            summary: "No market data available"
          }]
      }).fused;

      const previous = provider.read(operatorPrincipal);
      const marketGroups = new Map<string, IntelligenceObservation[]>();
      const globalObservations = validObservations.filter((observation) => observation.market === undefined);
      for (const observation of validObservations) {
        if (observation.market === undefined) continue;
        const market = observation.market.trim().toUpperCase();
        const group = marketGroups.get(market) ?? [];
        group.push(observation);
        marketGroups.set(market, group);
      }

      const decisions: CioDecision[] = [];
      for (const market of [...marketGroups.keys()].sort()) {
        const marketIntelligence = runIntelligenceEngineV10({
          now,
          observations: [...globalObservations, ...marketGroups.get(market)!]
        }).fused;
        const currentAllocation = clampUnit(previous?.portfolio.allocations
          .filter((allocation) => allocation.symbol === market && allocation.instrument === "SPOT")
          .reduce((sum, allocation) => sum + allocation.share, 0) ?? 0);
        const activePaperCandidateBinding = this.paperCandidateBindingProvider?.read(market, now);
        let positionContext: CanonicalSurgePullbackPositionContext | undefined;
        try {
          positionContext = this.paperCandidatePositionContext?.(market, activePaperCandidateBinding?.candidateId, now);
        } catch { positionContext = undefined; }
        // An open OFT position stays governed by the entry-time binding from the canonical
        // account/fill restore, even when the active challenger is absent or has changed.
        const pinnedOpenOftBinding = positionContext?.status === "OPEN" &&
          positionContext.entryBinding.candidateStrategy?.familyId === SURGE_PULLBACK_FAMILY_ID
          ? positionContext.entryBinding
          : undefined;
        const paperCandidateBinding = pinnedOpenOftBinding ?? activePaperCandidateBinding;
        const hasOpenOftPosition = pinnedOpenOftBinding != null;
        if (marketIntelligence.signals.length === 0 && !hasOpenOftPosition) continue;
        const minuteCloseTuples = this.paperCandidateMinuteCloses?.(market, now);
        let completedMinuteBars: readonly CompletedPaperMinuteClose[] | undefined;
        if (minuteCloseTuples != null) {
          completedMinuteBars = Object.freeze(minuteCloseTuples.map(([observedAt, close]) => {
            const minuteStartAt = Math.floor(observedAt / PAPER_MINUTE_MS) * PAPER_MINUTE_MS;
            return Object.freeze({ minuteStartAt, closeAvailableAt: minuteStartAt + PAPER_MINUTE_MS, close });
          }));
        }
        // Re-evaluate OFT on the latest completed 1-minute bucket before the runtime
        // execution path consumes this hydrated decision. A fresh ticker cannot make an
        // old completed-bar signal current; when the previous UTC minute has no close,
        // Core receives no usable bars and returns WAIT. This uses the strategy's own
        // timeframe and does not invent a separate signal-age threshold.
        const latestCompletedMinuteStartAt = Math.floor(now / PAPER_MINUTE_MS) * PAPER_MINUTE_MS - PAPER_MINUTE_MS;
        const latestCompletedMinuteBars = completedMinuteBars?.at(-1)?.minuteStartAt === latestCompletedMinuteStartAt
          ? completedMinuteBars
          : undefined;
        const candidateStrategy = paperCandidateBinding?.candidateStrategy;
        const paperCandidateStrategyDecision = candidateStrategy == null
          ? undefined
          : candidateStrategy.familyId === SURGE_PULLBACK_FAMILY_ID
            ? evaluatePaperSurgePullbackCandidate({
              spec: candidateStrategy,
              market,
              now,
              bars: latestCompletedMinuteBars,
              positionContext,
              ...(latestCompletedMinuteBars?.[0] == null ? {} : { retainedFromMinuteStartAt: latestCompletedMinuteBars[0].minuteStartAt }),
            })
            : evaluatePaperCandidateStrategy(candidateStrategy, marketGroups.get(market) ?? [], now, market);
        const decision = decideCio({
          symbol: market,
          now,
          // CIO requires at least one signal. A neutral, non-authoritative input lets only the
          // canonical pinned OFT exit decision proceed when no intelligence signal is available.
          signals: marketIntelligence.signals.length > 0 ? marketIntelligence.signals : [Object.freeze({
            source: "RISK" as const, score: 0, confidence: 0, observedAt: now, reason: "OFT_POSITION_MANAGEMENT_ONLY",
          })],
          currentAllocation,
          maxAllocation: Math.max(this.maxPaperAllocation, currentAllocation),
          maxLeverage: 1,
          risk: "MEDIUM",
          tradingEnabled: true,
          ...(paperCandidateBinding == null ? {} : { paperCandidateBinding }),
          ...(paperCandidateStrategyDecision == null ? {} : { paperCandidateStrategyDecision })
        });
        const canonicalOftDecision = candidateStrategy?.familyId === SURGE_PULLBACK_FAMILY_ID && paperCandidateStrategyDecision != null
          ? paperCandidateStrategyDecision as ReturnType<typeof evaluatePaperSurgePullbackCandidate>
          : undefined;
        const validatedStrategyDecision = decision.paperCandidateStrategyDecision;
        if (canonicalOftDecision != null && validatedStrategyDecision != null &&
            (canonicalOftDecision.surgePullbackSignalEvidence != null || canonicalOftDecision.surgePullbackEntryEvidence != null) &&
            validatedStrategyDecision.action === canonicalOftDecision.action &&
            validatedStrategyDecision.score === canonicalOftDecision.score &&
            validatedStrategyDecision.confidence === canonicalOftDecision.confidence &&
            validatedStrategyDecision.observedAt === canonicalOftDecision.observedAt) {
          // CIO validates the common decision fields. Carry the canonical OFT proof only when
          // it still describes that validated decision; the intent builder verifies its binding.
          decisions.push(Object.freeze({
            ...decision,
            paperCandidateStrategyDecision: Object.freeze({
              ...validatedStrategyDecision,
              ...(canonicalOftDecision.surgePullbackSignalEvidence == null ? {} : { surgePullbackSignalEvidence: canonicalOftDecision.surgePullbackSignalEvidence }),
              ...(canonicalOftDecision.surgePullbackEntryEvidence == null ? {} : { surgePullbackEntryEvidence: canonicalOftDecision.surgePullbackEntryEvidence }),
            }),
          }));
        } else {
          decisions.push(decision);
        }
      }

      const hasExecutableMarketData = decisions.length > 0;
      if (!hasExecutableMarketData) {
        decisions.push(decideCio({
          symbol: "NO_MARKET_DATA",
          now,
          signals: intelligence.signals,
          currentAllocation: 0,
          maxAllocation: 0,
          maxLeverage: 1,
          risk: "CRITICAL",
          tradingEnabled: false
        }));
      }

      const deployableCapital = previous == null ? 0 : previous.portfolio.deployedCapital + previous.portfolio.cashCapital;
      const reservedCapital = previous?.portfolio.reservedCapital ?? 0;
      const portfolio = runPortfolioEngineV10({
        plan: {
          now,
          deployableCapital,
          reservedCapital,
          candidates: decisions.map((decision) => ({ decision, instrument: "SPOT" as const })),
          maxFuturesShare: 0,
          maxGrossShare: 1
        }
      }).plan;
      // Control-plane modes outlive individual feed generations.
      const mode = previous?.mode ?? "PAPER";
      const controlBlocked = mode !== "PAPER";
      const state: MobileDashboardApiInput = Object.freeze({
        now,
        mode,
        killSwitchActive: controlBlocked || !hasExecutableMarketData,
        overallHealth: !controlBlocked && hasExecutableMarketData ? "HEALTHY" : "DOWN",
        headline: controlBlocked ? "Paper runtime " + mode : hasExecutableMarketData ? "Paper runtime evaluating live public market data" : "Paper runtime awaiting market data",
        issues: Object.freeze([
          ...(controlBlocked ? ["Runtime control: " + mode] : []),
          ...(!hasExecutableMarketData ? ["Market data unavailable", "Trading is blocked by the kill switch"] : []),
        ]),
        portfolio,
        decisions: Object.freeze(decisions),
        intelligence
      });
      provider.set(state);
    } catch {
      provider.clear();
    }
  }
}
