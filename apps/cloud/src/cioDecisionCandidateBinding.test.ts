import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decideCio, type PaperCandidateExecutionBinding } from "./cioDecisionEngine";
import { evaluatePaperSurgePullbackCandidate } from "./paperSurgePullbackContract";

const HASH = "a".repeat(64);

function binding(overrides: Partial<PaperCandidateExecutionBinding> = {}): PaperCandidateExecutionBinding {
  return {
    schemaVersion: 1,
    status: "BOUND_UNVERIFIED",
    authority: "PAPER_RESEARCH_ONLY",
    liveAuthority: "NONE",
    productionMutationAllowed: false,
    candidateId: "candidate-a",
    datasetId: "dataset-a",
    datasetContentSha256: HASH,
    advisoryGeneratedAt: 1_000,
    periodStartAt: 2_000,
    advisoryFingerprintSha256: HASH,
    bindingFingerprintSha256: HASH,
    ...overrides,
  };
}

function decide(paperCandidateBinding?: PaperCandidateExecutionBinding) {
  return decideCio({
    symbol: "KRW-BTC",
    now: 3_000,
    signals: [{ source: "CHART", score: 0.8, confidence: 0.9, observedAt: 2_900, reason: "test signal" }],
    currentAllocation: 0,
    maxAllocation: 0.2,
    maxLeverage: 1,
    risk: "LOW",
    tradingEnabled: true,
    ...(paperCandidateBinding == null ? {} : { paperCandidateBinding }),
  });
}

describe("CIO PAPER candidate provenance transport", () => {
  it("carries an upstream BOUND_UNVERIFIED receipt without granting authority", () => {
    const decision = decide(binding());
    assert.equal(decision.paperCandidateBinding?.candidateId, "candidate-a");
    assert.equal(decision.paperCandidateBinding?.status, "BOUND_UNVERIFIED");
    assert.equal(decision.paperCandidateBinding?.liveAuthority, "NONE");
    assert.equal(decision.paperCandidateBinding?.productionMutationAllowed, false);
  });

  it("keeps ordinary unbound decisions unbound and therefore non-promotable", () => {
    const decision = decide();
    assert.equal(decision.paperCandidateBinding, undefined);
  });

  it("rejects generic CIO labels masquerading as candidate identity", () => {
    assert.throws(() => decide(binding({ candidateId: "CIO_PAPER" })), /candidateId is invalid/);
  });

  it("rejects lookahead and future-period candidate bindings", () => {
    assert.throws(() => decide(binding({ advisoryGeneratedAt: 2_000 })), /lookahead advisory provenance/);
    assert.throws(() => decide(binding({ periodStartAt: 3_001 })), /period starts after decision time/);
  });

  it("rejects malformed provenance fingerprints", () => {
    assert.throws(() => decide(binding({ bindingFingerprintSha256: "not-a-hash" })), /fingerprint is invalid/);
  });

  it("preserves canonical OFT signal evidence through the validated CIO decision", () => {
    const oftBinding = binding({
      candidateId: "oft-a",
      advisoryGeneratedAt: 1,
      periodStartAt: 60_000,
      candidateStrategy: Object.freeze({
        candidateId: "oft-a",
        familyId: "surge-pullback-buy",
        lineageId: "oft-v1",
        specificationHash: "c".repeat(64),
        codeSha: "d".repeat(40),
        costModelVersion: "cost-v1",
        parameters: Object.freeze({ surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 }),
      }),
    });
    const bars = Object.freeze([100, 101, 102, 103, 110, 108, 106, 107, 108].map((close, index) => Object.freeze({
      minuteStartAt: index * 60_000,
      closeAvailableAt: (index + 1) * 60_000,
      close,
    })));
    const strategyDecision = evaluatePaperSurgePullbackCandidate({
      spec: oftBinding.candidateStrategy!,
      market: "KRW-BTC",
      now: 600_000,
      bars,
      positionContext: { status: "FLAT" },
    });
    assert.equal(strategyDecision.action, "BUY");

    const decideOft = (paperCandidateStrategyDecision: typeof strategyDecision) => decideCio({
      symbol: "KRW-BTC",
      now: 600_000,
      signals: [{ source: "CHART", score: 0.8, confidence: 0.9, observedAt: 599_000, reason: "OFT fixture" }],
      currentAllocation: 0,
      maxAllocation: 0.2,
      maxLeverage: 1,
      risk: "LOW",
      tradingEnabled: true,
      paperCandidateBinding: oftBinding,
      paperCandidateStrategyDecision,
    });
    const result = decideOft(strategyDecision);

    assert.equal(result.action, "BUY");
    const signalEvidence = result.paperCandidateStrategyDecision?.surgePullbackSignalEvidence;
    assert.ok(signalEvidence != null && "bindingFingerprintSha256" in signalEvidence);
    assert.equal(signalEvidence.candidateId, "oft-a");
    assert.equal(signalEvidence.bindingFingerprintSha256, oftBinding.bindingFingerprintSha256);

    const decisionWithoutEvidence = Object.freeze({
      action: strategyDecision.action,
      score: strategyDecision.score,
      confidence: strategyDecision.confidence,
      reason: strategyDecision.reason,
      observedAt: strategyDecision.observedAt,
    });
    assert.throws(() => decideOft(decisionWithoutEvidence), /OFT BUY requires canonical signal evidence/);
    assert.throws(() => decideOft({ ...strategyDecision, observedAt: strategyDecision.observedAt - 60_000 }), /does not match decision market\/time/);
  });
});
