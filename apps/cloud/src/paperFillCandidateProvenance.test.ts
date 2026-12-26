import assert from "node:assert/strict";
import test from "node:test";
import { PaperTradingExecutionLoop, type PaperAccountRepository, type PaperAccountState } from "./paperTradingExecutionLoop";
import type { CioDecision, PaperCandidateExecutionBinding, PaperCandidateStrategyDecision } from "./cioDecisionEngine";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SHA_C = "c".repeat(64);

function binding(): PaperCandidateExecutionBinding {
  return Object.freeze({
    schemaVersion: 1,
    status: "BOUND_UNVERIFIED",
    authority: "PAPER_RESEARCH_ONLY",
    liveAuthority: "NONE",
    productionMutationAllowed: false,
    candidateId: "candidate-alpha",
    datasetId: "dataset-2026-08-28",
    datasetContentSha256: SHA_A,
    advisoryGeneratedAt: 1_000,
    periodStartAt: 2_000,
    advisoryFingerprintSha256: SHA_B,
    bindingFingerprintSha256: SHA_C,
  });
}

function decision(candidateBinding?: PaperCandidateExecutionBinding): CioDecision {
  return Object.freeze({
    symbol: "KRW-BTC",
    action: "BUY",
    confidence: 0.9,
    risk: "LOW",
    allocation: 0.1,
    leverage: 1,
    score: 0.8,
    reasons: Object.freeze(["test"]),
    decidedAt: 3_000,
    ...(candidateBinding == null ? {} : { paperCandidateBinding: candidateBinding }),
  });
}

function tick(decisions: readonly CioDecision[]) {
  return {
    now: 4_000,
    market: "KRW-BTC",
    price: 100,
    quantity: 1,
    observedAt: 3_900,
    mode: "PAPER" as const,
    killSwitchActive: false,
    tradingAllowed: true,
    overallHealth: "HEALTHY" as const,
    decisions,
    investmentPercent: 100,
  };
}

class CapturingRepository implements PaperAccountRepository {
  public saved?: PaperAccountState;
  public save(state: PaperAccountState): void { this.saved = state; }
  public loadLatest(): PaperAccountState | undefined { return undefined; }
  public clear(): void { this.saved = undefined; }
}

test("canonical strategy fill persists candidate provenance and truthful incomplete runtime cost evidence", () => {
  const repository = new CapturingRepository();
  const loop = new PaperTradingExecutionLoop({ initialCapital: 10_000, repository });
  const expected = binding();
  const result = loop.processTick(tick([decision(expected)]));

  assert.equal(result.status, "FILLED");
  assert.equal(result.fills.length, 1);
  assert.deepEqual(result.fills[0]?.candidateProvenance, {
    schemaVersion: 1,
    source: "CIO_DECISION_BINDING",
    decisionAt: 3_000,
    binding: expected,
  });
  const evidence = result.fills[0]?.runtimeExecutionCostEvidence;
  assert.equal(evidence?.source, "PAPER_EXECUTION_BOUNDARY");
  assert.equal(evidence?.evidenceKind, "OBSERVED");
  assert.equal(evidence?.completeness, "INCOMPLETE");
  assert.equal(evidence?.candidateId, "candidate-alpha");
  assert.equal(evidence?.quotePrice, 100);
  assert.equal(evidence?.fillPrice, 100);
  assert.equal(evidence?.feeAmount, 0.05);
  assert.equal(evidence?.spreadAmount, null);
  assert.equal(evidence?.slippageAmount, null);
  assert.match(evidence?.evidenceFingerprintSha256 ?? "", /^[a-f0-9]{64}$/);
  assert.deepEqual(repository.saved?.fills[0]?.runtimeExecutionCostEvidence, evidence);
  assert.equal(result.fills[0]?.candidateProvenance?.binding.liveAuthority, "NONE");
  assert.equal(result.fills[0]?.candidateProvenance?.binding.productionMutationAllowed, false);
});

test("canonical PAPER fills retain OFT entry evidence across restart", () => {
  const repository = new CapturingRepository();
  const loop = new PaperTradingExecutionLoop({ initialCapital: 10_000, repository });
  const candidateBinding: PaperCandidateExecutionBinding = Object.freeze({
    ...binding(),
    candidateStrategy: Object.freeze({
      candidateId: "candidate-alpha",
      familyId: "surge-pullback-buy",
      lineageId: "surge-pullback-v1",
      specificationHash: SHA_A,
      codeSha: "d".repeat(40),
      costModelVersion: "cost-v1",
      parameters: Object.freeze({ surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 }),
    }),
  });
  const strategyDecision: PaperCandidateStrategyDecision = Object.freeze({
    action: "BUY", score: 0.8, confidence: 0.8, reason: "SURGE_PULLBACK_BUY", observedAt: 2_900,
    surgePullbackEntryEvidence: Object.freeze({ pullbackCloses: Object.freeze([[2_700, 99], [2_800, 100]] as const) }),
  });
  const actionable = Object.freeze({ ...decision(candidateBinding), paperCandidateStrategyDecision: strategyDecision });
  const result = loop.processTick(tick([actionable]));
  assert.equal(result.status, "FILLED");
  assert.deepEqual(result.fills[0]?.candidateProvenance?.strategyDecision, strategyDecision);
  const restored = new PaperTradingExecutionLoop({ initialCapital: 10_000, restoredState: result.state });
  assert.deepEqual(restored.snapshot().fills[0]?.candidateProvenance?.strategyDecision, strategyDecision);
});

test("unbound strategy fills remain explicitly unattributed and have no cost evidence", () => {
  const loop = new PaperTradingExecutionLoop({ initialCapital: 10_000 });
  const result = loop.processTick(tick([decision()]));
  assert.equal(result.status, "FILLED");
  assert.equal(result.fills[0]?.candidateProvenance, undefined);
  assert.equal(result.fills[0]?.runtimeExecutionCostEvidence, undefined);
});

test("restored canonical state rejects mutated candidate provenance fail closed", () => {
  const loop = new PaperTradingExecutionLoop({ initialCapital: 10_000 });
  const result = loop.processTick(tick([decision(binding())]));
  assert.equal(result.status, "FILLED");
  const fill = result.state.fills[0]!;
  const corrupted: PaperAccountState = {
    ...result.state,
    fills: [{
      ...fill,
      candidateProvenance: {
        ...fill.candidateProvenance!,
        binding: { ...fill.candidateProvenance!.binding, candidateId: "CIO_PAPER" },
      },
    }],
  };
  assert.throws(() => new PaperTradingExecutionLoop({ initialCapital: 10_000, restoredState: corrupted }), /candidateId is invalid/);
});

test("restored canonical state rejects mutated runtime execution-cost evidence fail closed", () => {
  const loop = new PaperTradingExecutionLoop({ initialCapital: 10_000 });
  const result = loop.processTick(tick([decision(binding())]));
  assert.equal(result.status, "FILLED");
  const fill = result.state.fills[0]!;
  const corrupted: PaperAccountState = {
    ...result.state,
    fills: [{
      ...fill,
      runtimeExecutionCostEvidence: {
        ...fill.runtimeExecutionCostEvidence!,
        feeAmount: fill.runtimeExecutionCostEvidence!.feeAmount + 1,
      },
    }],
  };
  assert.throws(() => new PaperTradingExecutionLoop({ initialCapital: 10_000, restoredState: corrupted }), /runtime execution-cost evidence is invalid/);
});
