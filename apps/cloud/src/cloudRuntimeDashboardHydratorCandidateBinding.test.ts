import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CloudRuntimeDashboardHydrator } from "./cloudRuntimeDashboardHydrator";
import { InMemoryCloudDashboardStateProvider } from "./cloudDashboardStateProvider";
import type { PaperCandidateExecutionBinding } from "./cioDecisionEngine";
import type { SurgePullbackSignalEvidenceDraftV1 } from "./paperSurgePullbackContract";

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
