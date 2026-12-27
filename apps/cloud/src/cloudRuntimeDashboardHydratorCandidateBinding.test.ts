import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CloudRuntimeDashboardHydrator } from "./cloudRuntimeDashboardHydrator";
import { InMemoryCloudDashboardStateProvider } from "./cloudDashboardStateProvider";
import type { PaperCandidateExecutionBinding } from "./cioDecisionEngine";
import {
  bindSurgePullbackSignalEvidence,
  evaluatePaperSurgePullbackCandidate,
  readSurgePullbackPositionContext,
  type SurgePullbackSignalEvidenceDraftV1,
} from "./paperSurgePullbackContract";
import type { PaperAccountState, PaperFillRecord } from "./paperTradingExecutionLoop";

const HASH = "a".repeat(64);
const principal = Object.freeze({ userId: "operator", scopes: Object.freeze(["dashboard:read"]) });

function binding(overrides: Partial<PaperCandidateExecutionBinding> = {}): PaperCandidateExecutionBinding {
  return {
    schemaVersion: 1,
    status: "BOUND_UNVERIFIED",
    authority: "PAPER_RESEARCH_ONLY",
    liveAuthority: "NONE",
    productionMutationAllowed: false,
    candidateId: "challenger-immutable-v9",
    datasetId: "dataset-point-in-time-7",
    datasetContentSha256: HASH,
    advisoryGeneratedAt: 1_000,
    periodStartAt: 2_000,
    advisoryFingerprintSha256: HASH,
    bindingFingerprintSha256: HASH,
    ...overrides,
  };
}

const observation = Object.freeze({
  id: "market-1",
  source: "CHART" as const,
  market: "KRW-BTC",
  sentiment: 0.8,
  confidence: 0.9,
  observedAt: 2_900,
  expiresAt: 4_000,
  summary: "point-in-time market signal",
});

const pricedObservations = Object.freeze([100, 101, 102, 103].map((price, index) => Object.freeze({
  ...observation,
  id: `priced-${index}`,
  price,
  observedAt: 2_900 + index,
  expiresAt: 4_000,
})));

describe("CloudRuntimeDashboardHydrator PAPER challenger composition", () => {
  it("carries the active immutable PAPER binding into the production CIO decision", () => {
    const provider = new InMemoryCloudDashboardStateProvider();
    const hydrator = new CloudRuntimeDashboardHydrator({
      now: () => 3_000,
      paperCandidateBindingProvider: { read: (market, decisionAt) => {
        assert.equal(market, "KRW-BTC");
        assert.equal(decisionAt, 3_000);
        return binding();
      } },
    });
    hydrator.hydrate(provider, [observation]);
    const state = provider.read(principal);
    assert.ok(state);
    assert.equal(state.decisions.length, 1);
    assert.equal(state.decisions[0]?.paperCandidateBinding?.candidateId, "challenger-immutable-v9");
    assert.equal(state.decisions[0]?.paperCandidateBinding?.status, "BOUND_UNVERIFIED");
    assert.equal(state.decisions[0]?.paperCandidateBinding?.liveAuthority, "NONE");
    assert.equal(state.decisions[0]?.paperCandidateBinding?.productionMutationAllowed, false);
  });

  it("uses the bound candidate strategy semantics instead of the generic market score", () => {
    const provider = new InMemoryCloudDashboardStateProvider();
    const hydrator = new CloudRuntimeDashboardHydrator({
      now: () => 3_000,
      paperCandidateBindingProvider: { read: () => binding({
        candidateStrategy: Object.freeze({ candidateId: "challenger-immutable-v9", familyId: "sma-crossover", lineageId: "sma-v1", specificationHash: HASH, codeSha: "b".repeat(40), costModelVersion: "cost-v1", parameters: Object.freeze({ shortPeriod: 2, longPeriod: 3 }) }),
      }) },
    });
    hydrator.hydrate(provider, pricedObservations);
    const state = provider.read(principal);
    assert.ok(state);
    assert.equal(state.decisions[0]?.action, "BUY");
    assert.equal(state.decisions[0]?.paperCandidateStrategyDecision?.action, "BUY");
    assert.match(state.decisions[0]?.reasons[0] ?? "", /^PAPER_CANDIDATE:sma-crossover:/);
  });

  it("adapts completed closes into canonical OFT evidence on the existing dashboard path", () => {
    const provider = new InMemoryCloudDashboardStateProvider();
    const closes = Object.freeze([[60_000, 100], [120_000, 100], [180_000, 100], [240_000, 100], [300_000, 104.5], [360_000, 103], [420_000, 102], [480_000, 102.5], [540_000, 103]] as const);
    const hydrator = new CloudRuntimeDashboardHydrator({
      now: () => 600_000,
      paperCandidateBindingProvider: { read: () => binding({
        candidateStrategy: Object.freeze({
          candidateId: "challenger-immutable-v9", familyId: "surge-pullback-buy", lineageId: "surge-pullback-v1",
          specificationHash: HASH, codeSha: "b".repeat(40), costModelVersion: "cost-v1",
          parameters: Object.freeze({ surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 }),
        }),
      }) },
    });
    hydrator.setPaperCandidateMinuteCloseProvider(() => closes);
    hydrator.setPaperCandidatePositionContextProvider((market, id, now) => {
      assert.equal(market, "KRW-BTC");
      assert.equal(id, "challenger-immutable-v9");
      assert.equal(now, 600_000);
      return Object.freeze({ status: "FLAT" });
    });
    hydrator.hydrate(provider, [Object.freeze({ ...observation, observedAt: 590_000, expiresAt: 610_000 })]);
    const state = provider.read(principal);
    assert.ok(state);
    assert.equal(state.decisions[0]?.paperCandidateStrategyDecision?.action, "BUY");
    const strategyDecision = state.decisions[0]?.paperCandidateStrategyDecision as (NonNullable<typeof state.decisions[0]["paperCandidateStrategyDecision"]> & {
      readonly surgePullbackSignalEvidence?: SurgePullbackSignalEvidenceDraftV1;
    }) | undefined;
    const signalEvidence = strategyDecision?.surgePullbackSignalEvidence;
    assert.ok(signalEvidence);
    assert.equal(signalEvidence.market, "KRW-BTC");
    assert.equal(signalEvidence.candidateId, "challenger-immutable-v9");
    assert.equal(signalEvidence.strategySpecificationHash, HASH);
    assert.deepEqual(signalEvidence.confirmationMinuteStartAts, [480_000, 540_000]);
    assert.deepEqual(signalEvidence.pullbackCloses, [{ minuteStartAt: 360_000, close: 103 }, { minuteStartAt: 420_000, close: 102 }]);
  });

  it("re-evaluates OFT against the latest completed minute before execution", () => {
    let now = 600_000;
    const provider = new InMemoryCloudDashboardStateProvider();
    let closes: readonly (readonly [number, number])[] = Object.freeze([[60_000, 100], [120_000, 100], [180_000, 100], [240_000, 100], [300_000, 104.5], [360_000, 103], [420_000, 102], [480_000, 102.5], [540_000, 103]] as const);
    const hydrator = new CloudRuntimeDashboardHydrator({
      now: () => now,
      paperCandidateBindingProvider: { read: () => binding({ candidateStrategy: Object.freeze({
        candidateId: "challenger-immutable-v9", familyId: "surge-pullback-buy", lineageId: "surge-pullback-v1",
        specificationHash: HASH, codeSha: "b".repeat(40), costModelVersion: "cost-v1",
        parameters: Object.freeze({ surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 }),
      }) }) },
    });
    hydrator.setPaperCandidateMinuteCloseProvider(() => closes);
    hydrator.setPaperCandidatePositionContextProvider(() => Object.freeze({ status: "FLAT" }));

    hydrator.hydrate(provider, [Object.freeze({ ...observation, observedAt: 590_000, expiresAt: 610_000 })]);
    assert.equal(provider.read(principal)?.decisions[0]?.paperCandidateStrategyDecision?.action, "BUY");

    // A fresh market tick arrives 20 minutes later, but the persisted minute source still
    // ends at the old confirmation. The execution tick must receive Core's WAIT, not replay
    // the old signal with the fresh quote.
    now = 1_800_000;
    hydrator.hydrate(provider, [Object.freeze({ ...observation, observedAt: 1_790_000, expiresAt: 1_810_000 })]);
    const refreshed = provider.read(principal)?.decisions[0]?.paperCandidateStrategyDecision;
    assert.equal(refreshed?.action, "WAIT");
    assert.equal(refreshed?.reason, "OFT_COMPLETED_MINUTE_BARS_REQUIRED");

    const latestCloses: Array<readonly [number, number]> = [...closes];
    for (let minuteStartAt = 600_000; minuteStartAt <= 1_740_000; minuteStartAt += 60_000) latestCloses.push([minuteStartAt, 103]);
    closes = Object.freeze(latestCloses);
    hydrator.hydrate(provider, [Object.freeze({ ...observation, observedAt: 1_790_000, expiresAt: 1_810_000 })]);
    const current = provider.read(principal)?.decisions[0]?.paperCandidateStrategyDecision;
    assert.equal(current?.action, "HOLD");
    assert.equal(current?.reason, "SURGE_PULLBACK_NOT_CONFIRMED");
    assert.equal(current?.observedAt, 1_800_000);
  });

  it("fails closed when canonical account and ledger context is unknown", () => {
    const provider = new InMemoryCloudDashboardStateProvider();
    const hydrator = new CloudRuntimeDashboardHydrator({
      now: () => 600_000,
      paperCandidateBindingProvider: { read: () => binding({ candidateStrategy: Object.freeze({
        candidateId: "challenger-immutable-v9", familyId: "surge-pullback-buy", lineageId: "surge-pullback-v1",
        specificationHash: HASH, codeSha: "b".repeat(40), costModelVersion: "cost-v1",
        parameters: Object.freeze({ surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 }),
      }) }) },
    });
    hydrator.setPaperCandidateMinuteCloseProvider(() => [[60_000, 100], [120_000, 100], [180_000, 100], [240_000, 100], [300_000, 104.5], [360_000, 103], [420_000, 102], [480_000, 102.5], [540_000, 103]]);
    hydrator.setPaperCandidatePositionContextProvider(() => Object.freeze({ status: "UNKNOWN", reason: "ACCOUNT_LEDGER_QUANTITY_MISMATCH" }));
    hydrator.hydrate(provider, [Object.freeze({ ...observation, observedAt: 590_000, expiresAt: 610_000 })]);
    const decision = provider.read(principal)?.decisions[0]?.paperCandidateStrategyDecision;
    assert.equal(decision?.action, "WAIT");
    assert.equal(decision?.reason, "POSITION_CONTEXT_UNVERIFIABLE:ACCOUNT_LEDGER_QUANTITY_MISMATCH");
  });

  it("uses the pinned OFT position binding to evaluate an exit without a current challenger or intelligence signal", () => {
    const entryBinding = binding({ candidateStrategy: Object.freeze({
      candidateId: "challenger-immutable-v9", familyId: "surge-pullback-buy", lineageId: "surge-pullback-v1",
      specificationHash: HASH, codeSha: "b".repeat(40), costModelVersion: "cost-v1",
      parameters: Object.freeze({ surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 }),
    }) });
    const bars = Object.freeze([[60_000, 100], [120_000, 100], [180_000, 100], [240_000, 100], [300_000, 104.5], [360_000, 103], [420_000, 102], [480_000, 102.5], [540_000, 103]] as const);
    const signal = evaluatePaperSurgePullbackCandidate({ spec: entryBinding.candidateStrategy!, market: "KRW-BTC", now: 600_000,
      bars: bars.map(([observedAt, close]) => ({ minuteStartAt: observedAt, closeAvailableAt: observedAt + 60_000, close })), positionContext: { status: "FLAT" } });
    assert.equal(signal.action, "BUY");
    const boundSignal = bindSurgePullbackSignalEvidence(signal.surgePullbackSignalEvidence!, entryBinding, 600_000);
    const intentFingerprintSha256 = "c".repeat(64);
    const fill = Object.freeze({
      id: "entry-fill", orderId: "entry-order", market: "KRW-BTC", side: "BUY" as const,
      quantity: 1, price: 103, fee: 0.1, filledAt: 600_000,
      executionIntent: Object.freeze({
        intentFingerprintSha256, candidateId: entryBinding.candidateId,
        candidateBindingFingerprintSha256: entryBinding.bindingFingerprintSha256,
        candidateStrategyFamilyId: "surge-pullback-buy", candidateStrategySpecificationHash: HASH,
        candidateCostModelVersion: "cost-v1", market: "KRW-BTC", side: "BUY", decisionDecidedAt: 600_000,
        surgePullbackSignalEvidence: boundSignal,
      }) as unknown as PaperFillRecord["executionIntent"],
      candidateProvenance: Object.freeze({ schemaVersion: 1 as const, source: "CIO_DECISION_BINDING" as const, decisionAt: 600_000, binding: entryBinding }),
    }) as PaperFillRecord;
    const positionContext = readSurgePullbackPositionContext({
      version: 1, initialCapital: 10_000, cash: 9_896.9, equity: 9_997.9, realizedPnL: 0, unrealizedPnL: -2.1,
      positions: [{ market: "KRW-BTC", quantity: 1, averageEntryPrice: 103.1, realizedPnL: 0, unrealizedPnL: -2.1, markPrice: 101 }],
      orders: [{ id: "entry-order", idempotencyKey: `paper-intent:${intentFingerprintSha256}`, market: "KRW-BTC", side: "BUY", quantity: 1,
        price: 103, fee: 0.1, status: "FILLED", createdAt: 600_000, filledAt: 600_000 }],
      fills: [fill], processedIdempotencyKeys: [`paper-intent:${intentFingerprintSha256}`], updatedAt: 600_000,
    } as PaperAccountState, "KRW-BTC", 780_000);
    assert.equal(positionContext.status, "OPEN");
    if (positionContext.status !== "OPEN") return;
    assert.equal(positionContext.entryBinding.bindingFingerprintSha256, entryBinding.bindingFingerprintSha256);
    const provider = new InMemoryCloudDashboardStateProvider({
      mode: "PAPER",
      portfolio: { allocations: [{ symbol: "KRW-BTC", instrument: "SPOT", share: 0.1 }], deployedCapital: 100, cashCapital: 900, reservedCapital: 0 },
    } as never);
    let contextReads = 0;
    const hydrator = new CloudRuntimeDashboardHydrator({ now: () => 780_000 });
    hydrator.setPaperCandidateMinuteCloseProvider(() => [[660_000, positionContext.entryEvidence.support - 1], [720_000, 101]]);
    hydrator.setPaperCandidatePositionContextProvider((market, candidateId, now) => {
      contextReads += 1;
      assert.equal(market, "KRW-BTC");
      assert.equal(candidateId, undefined);
      assert.equal(now, 780_000);
      return positionContext;
    });
    hydrator.hydrate(provider, [Object.freeze({ ...observation, sentiment: 0, confidence: 0.1, observedAt: 770_000, expiresAt: 790_000 })]);

    const state = provider.read(principal);
    assert.equal(contextReads, 1);
    assert.equal(state?.decisions[0]?.symbol, "KRW-BTC");
    assert.equal(state?.decisions[0]?.action, "SELL");
    assert.equal(state?.decisions[0]?.paperCandidateBinding?.candidateId, entryBinding.candidateId);
    assert.equal(state?.decisions[0]?.paperCandidateStrategyDecision?.action, "SELL");
  });

  it("keeps ordinary champion PAPER decisions unbound when no challenger is active", () => {
    const provider = new InMemoryCloudDashboardStateProvider();
    new CloudRuntimeDashboardHydrator({ now: () => 3_000 }).hydrate(provider, [observation]);
    const state = provider.read(principal);
    assert.ok(state);
    assert.equal(state.decisions[0]?.paperCandidateBinding, undefined);
  });

  it("fails closed when the active binding contains lookahead provenance", () => {
    const provider = new InMemoryCloudDashboardStateProvider();
    const hydrator = new CloudRuntimeDashboardHydrator({
      now: () => 3_000,
      paperCandidateBindingProvider: { read: () => binding({ advisoryGeneratedAt: 2_500, periodStartAt: 2_000 }) },
    });
    hydrator.hydrate(provider, [observation]);
    assert.equal(provider.read(principal), undefined);
  });

  it("fails closed when an active binding provider errors instead of silently dropping challenger provenance", () => {
    const provider = new InMemoryCloudDashboardStateProvider();
    const hydrator = new CloudRuntimeDashboardHydrator({
      now: () => 3_000,
      paperCandidateBindingProvider: { read: () => { throw new Error("durable challenger state unavailable"); } },
    });
    hydrator.hydrate(provider, [observation]);
    assert.equal(provider.read(principal), undefined);
  });
});
