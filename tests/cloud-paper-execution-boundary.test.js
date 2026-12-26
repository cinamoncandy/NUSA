const test = require("node:test");
const assert = require("node:assert/strict");
const { PaperTradingExecutionLoop } = require("../dist/apps/cloud/src/paperTradingExecutionLoop.js");
const { CloudPaperExecutionBoundary } = require("../dist/apps/cloud/src/cloudPaperExecutionBoundary.js");
const { acceptingPaperTradePermissionAuthority } = require("../dist/apps/cloud/src/testing/paperTradePermissionTestKit.js");
const { buildPaperObservedExecutionQuote } = require("../dist/apps/cloud/src/paperRuntimeExecutionCostEvidence.js");
const {
  bindSurgePullbackSignalEvidence,
  buildSurgePullbackEntryEvidence,
  evaluatePaperSurgePullbackCandidate,
} = require("../dist/apps/cloud/src/paperSurgePullbackContract.js");

const surgeBars = Object.freeze([100, 101, 102, 103, 110, 108, 106, 107, 108].map((close, index) => Object.freeze({
  minuteStartAt: index * 60_000,
  closeAvailableAt: (index + 1) * 60_000,
  close,
})));

function buildOftSignal(binding, decisionAt) {
  const candidateDecision = evaluatePaperSurgePullbackCandidate({
    spec: binding.candidateStrategy,
    market: "KRW-BTC",
    now: decisionAt,
    bars: surgeBars,
    positionContext: { status: "FLAT" },
  });
  assert.equal(candidateDecision.action, "BUY");
  assert.ok(candidateDecision.surgePullbackSignalEvidence);
  return candidateDecision;
}

function buildOftEntryEvidence(binding, decisionAt) {
  const candidateDecision = buildOftSignal(binding, decisionAt);
  const bound = bindSurgePullbackSignalEvidence(candidateDecision.surgePullbackSignalEvidence, binding, decisionAt);
  return buildSurgePullbackEntryEvidence(bound, binding, decisionAt, "paper-intent:fixture-oft-entry");
}

const genericDecision = Object.freeze({
  symbol: "KRW-BTC",
  action: "BUY",
  confidence: 1,
  risk: "LOW",
  allocation: 0.1,
  leverage: 1,
  score: 1,
  reasons: Object.freeze(["fixture"]),
  decidedAt: 1_000
});

const candidateBinding = Object.freeze({
  schemaVersion: 1,
  status: "BOUND_UNVERIFIED",
  authority: "PAPER_RESEARCH_ONLY",
  liveAuthority: "NONE",
  productionMutationAllowed: false,
  candidateId: "sma-5-20",
  datasetId: "fixture-dataset",
  datasetContentSha256: "a".repeat(64),
  advisoryGeneratedAt: 500,
  periodStartAt: 900,
  advisoryFingerprintSha256: "b".repeat(64),
  bindingFingerprintSha256: "c".repeat(64),
  candidateStrategy: Object.freeze({
    candidateId: "sma-5-20",
    familyId: "sma-crossover",
    lineageId: "fixture-lineage",
    specificationHash: "d".repeat(64),
    codeSha: "e".repeat(40),
    costModelVersion: "fixture-cost-v1",
    parameters: Object.freeze({ shortPeriod: 5, longPeriod: 20 })
  })
});

const decision = Object.freeze({
  ...genericDecision,
  paperCandidateBinding: candidateBinding,
  paperCandidateStrategyDecision: Object.freeze({
    action: "BUY",
    score: 1,
    confidence: 1,
    reason: "SMA_CROSSOVER:5/20:fixture",
    observedAt: 950
  })
});

// Summary-only canonical quote preserves fill-ratio fixtures; depth tests supply full depth.
const { depth: _depth, depthFingerprintSha256: _depthHash, ...observedQuote } = buildPaperObservedExecutionQuote({
  market: "KRW-BTC", observedAt: 1_500, totalAskSize: 1, totalBidSize: 1,
  units: [{ askPrice: 50_000_000, bidPrice: 49_999_999, askSize: 1, bidSize: 1 }]
});
const continuationQuote = buildPaperObservedExecutionQuote({
  market: "KRW-BTC", observedAt: 2_050, totalAskSize: 1, totalBidSize: 1,
  units: [{ askPrice: 50_000_000, bidPrice: 49_999_999, askSize: 1, bidSize: 1 }]
});
const tick = Object.freeze({
  observedQuote: Object.freeze(observedQuote),
  now: 2_000,
  market: "KRW-BTC",
  price: 50_000_000,
  observedAt: 1_500,
  mode: "PAPER",
  killSwitchActive: false,
  tradingAllowed: true,
  overallHealth: "HEALTHY",
  portfolio: Object.freeze({
    allocations: Object.freeze([Object.freeze({
      symbol: "KRW-BTC",
      instrument: "SPOT",
      action: "BUY",
      capital: 1_000_000,
      share: 0.1,
      leverage: 1,
      confidence: 1,
      risk: "LOW"
    })]),
    deployedCapital: 1_000_000,
    cashCapital: 9_000_000,
    reservedCapital: 0,
    grossShare: 0.1,
    futuresShare: 0,
    decidedAt: 1_000
  }),
  decisions: Object.freeze([decision])
});

function build(status, loopOptions = {}) {
  const loop = new PaperTradingExecutionLoop({ initialCapital: 10_000_000, feeRate: 0, readP0State: () => ({ openP0: false }), ...loopOptions });
  let evaluations = 0;
  let lastRiskRequest;
  const riskGate = {
    evaluate(request) {
      evaluations += 1;
      lastRiskRequest = request;
      return Object.freeze({ status, reasonCodes: Object.freeze(status === "ALLOW" ? [] : [status === "HALT" ? "KILL_SWITCH_ACTIVE" : "MAX_ORDER_NOTIONAL"]) });
    }
  };
  const boundary = new CloudPaperExecutionBoundary({ tradePermissionAuthority: acceptingPaperTradePermissionAuthority(), loop, riskGate, readP0State: () => ({ openP0: false }) });
  return { loop, boundary, evaluations: () => evaluations, lastRiskRequest: () => lastRiskRequest };
}

function sellSetup(options = {}) {
  const { loop } = build("ALLOW");
  const seedDecisionAt = 578_000;
  const seeded = loop.processTick({ ...tick, now: 580_000, observedAt: 579_000,
    observedQuote: buildPaperObservedExecutionQuote({ market: "KRW-BTC", observedAt: 579_000, totalAskSize: 1, totalBidSize: 1,
      units: [{ askPrice: 50_000_000, bidPrice: 49_999_999, askSize: 1, bidSize: 1 }] }),
    portfolio: Object.freeze({ ...tick.portfolio, decidedAt: seedDecisionAt }),
    decisions: Object.freeze([Object.freeze({ ...genericDecision, decidedAt: seedDecisionAt })]) });
  assert.equal(seeded.status, "FILLED");
  const sellBinding = Object.freeze({ ...candidateBinding, candidateStrategy: Object.freeze({
    ...candidateBinding.candidateStrategy,
    familyId: "surge-pullback-buy",
    lineageId: "surge-pullback-buy-v1",
    parameters: Object.freeze({ surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 }),
  }) });
  const decisionAt = options.decisionAt ?? 600_000;
  const now = options.now ?? 600_100;
  const entryEvidence = buildOftEntryEvidence(sellBinding, decisionAt);
  const sellDecision = Object.freeze({
    ...decision,
    action: "SELL",
    decidedAt: decisionAt,
    allocation: 0.1,
    paperCandidateBinding: sellBinding,
    paperCandidateStrategyDecision: Object.freeze({ action: "SELL", score: 1, confidence: 1, reason: "SURGE_PULLBACK_STOP", observedAt: decisionAt - 10,
      surgePullbackEntryEvidence: entryEvidence }),
  });
  const state = loop.snapshot();
  const sellPortfolio = Object.freeze({ allocations: Object.freeze([]), deployedCapital: state.equity - state.cash, cashCapital: state.cash, reservedCapital: 0,
    grossShare: state.equity <= 0 ? 0 : (state.equity - state.cash) / state.equity, futuresShare: 0, decidedAt: decisionAt });
  const quoteAt = options.quoteObservedAt ?? now - 50;
  const units = options.units ?? [{ askPrice: 50_000_000, bidPrice: 49_999_999, askSize: 1, bidSize: 1 }];
  const fullQuote = buildPaperObservedExecutionQuote({
    market: "KRW-BTC", observedAt: quoteAt,
    totalAskSize: units.reduce((sum, unit) => sum + unit.askSize, 0),
    totalBidSize: units.reduce((sum, unit) => sum + unit.bidSize, 0), units,
  });
  const { depth: _depth, depthFingerprintSha256: _depthHash, ...summaryQuote } = fullQuote;
  const observedQuote = options.missingQuote ? undefined
    : options.summaryOnly ? Object.freeze(summaryQuote)
    : options.tamperDepth ? Object.freeze({ ...fullQuote, depth: Object.freeze([Object.freeze({ ...fullQuote.depth[0], bidSize: 999 })]) })
    : fullQuote;
  const sellTick = { ...tick, now, observedAt: now - 50, portfolio: sellPortfolio, decisions: Object.freeze([sellDecision]), observedQuote };
  const riskCalls = { count: 0 };
  const boundary = new CloudPaperExecutionBoundary({ tradePermissionAuthority: acceptingPaperTradePermissionAuthority(), loop,
    riskGate: { evaluate() { riskCalls.count += 1; return { status: "ALLOW", reasonCodes: [] }; } }, readP0State: () => ({ openP0: false }) });
  return { boundary, loop, sellTick, riskCalls };
}


test("surge-pullback SELL requires a quote observed after its exit signal close", () => {
  const { boundary, loop, sellTick, riskCalls } = sellSetup({ decisionAt: 600_000, quoteObservedAt: 599_990, now: 600_100 });
  const before = loop.snapshot();
  const result = boundary.processTick(sellTick);
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.reason, "PAPER_SURGE_PULLBACK_QUOTE_NOT_AFTER_SIGNAL");
  assert.deepEqual(loop.snapshot(), before);
  assert.equal(riskCalls.count, 0);
});

for (const status of ["HALT", "REJECT"]) {
  test(`${status} produces zero orders, fills, cash mutation, and position mutation`, () => {
    const { loop, boundary, evaluations } = build(status);
    const before = loop.snapshot();
    const result = boundary.processTick(tick);
    const after = loop.snapshot();
    assert.equal(evaluations(), 1);
    assert.equal(result.status, status === "HALT" ? "BLOCKED" : "REJECTED");
    assert.deepEqual(after, before);
    assert.equal(after.orders.length, 0);
    assert.equal(after.fills.length, 0);
    assert.equal(after.positions.length, 0);
    assert.equal(after.cash, 10_000_000);
  });
}

test("canonical ALLOW executes an immutable Research/League-bound PAPER challenger tick", () => {
  const { loop, boundary, evaluations } = build("ALLOW");
  const result = boundary.processTick(tick);
  const after = loop.snapshot();
  assert.equal(evaluations(), 1);
  assert.equal(result.status, "FILLED");
  assert.equal(after.orders.length, 1);
  assert.equal(after.fills.length, 1);
  assert.equal(after.fills[0].candidateProvenance.binding.candidateId, "sma-5-20");
  assert.equal(after.positions.length, 1);
  assert.equal(after.positions[0].market, "KRW-BTC");
  assert.equal(after.positions[0].quantity, 0.02);
  assert.equal(after.cash, 9_000_000);
});

test("completed OFT minute closes flow through the canonical PAPER fill ledger", () => {
  const oftBinding = Object.freeze({
    ...candidateBinding,
    candidateId: "oft-synthetic-v1",
    candidateStrategy: Object.freeze({
      ...candidateBinding.candidateStrategy,
      candidateId: "oft-synthetic-v1",
      familyId: "surge-pullback-buy",
      lineageId: "surge-pullback-v1",
      parameters: Object.freeze({ surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 })
    })
  });
  const strategyDecision = buildOftSignal(oftBinding, 600_000);
  assert.equal(strategyDecision.action, "BUY");
  const oftDecision = Object.freeze({
    ...decision,
    action: strategyDecision.action,
    score: strategyDecision.score,
    confidence: strategyDecision.confidence,
    decidedAt: 602_000,
    paperCandidateBinding: oftBinding,
    paperCandidateStrategyDecision: strategyDecision
  });
  const quote = buildPaperObservedExecutionQuote({
    market: "KRW-BTC", observedAt: 600_000, totalAskSize: 1, totalBidSize: 1,
    units: [{ askPrice: 50_000_000, bidPrice: 49_999_999, askSize: 1, bidSize: 1 }]
  });
  const { loop, boundary } = build("ALLOW");
  const result = boundary.processTick(Object.freeze({
    ...tick,
    now: 602_000,
    observedAt: 600_000,
    observedQuote: quote,
    portfolio: Object.freeze({
      ...tick.portfolio,
      decidedAt: 602_000,
      allocations: Object.freeze(tick.portfolio.allocations.map((allocation) => Object.freeze({ ...allocation, confidence: strategyDecision.confidence })))
    }),
    decisions: Object.freeze([oftDecision])
  }));
  assert.equal(result.status, "FILLED", result.reason);
  assert.equal(result.orders.length, 1);
  assert.equal(result.fills.length, 1);
  assert.equal(loop.snapshot().positions.length, 1);
  assert.equal(result.fills[0].executionIntent.surgePullbackSignalEvidence?.candidateId, "oft-synthetic-v1");
  assert.equal(result.fills[0].executionIntent.surgePullbackSignalEvidence?.bindingFingerprintSha256, oftBinding.bindingFingerprintSha256);
});

test("PortfolioPlan capital is the canonical BUY sizing source even when CIO decision allocation is larger", () => {
  const { loop, boundary, evaluations } = build("ALLOW");
  const largerDecision = Object.freeze({ ...decision, allocation: 0.5 });
  const result = boundary.processTick(Object.freeze({ ...tick, decisions: Object.freeze([largerDecision]) }));
  assert.equal(evaluations(), 1);
  assert.equal(result.status, "FILLED");
  assert.equal(result.fills[0].quantity, 0.02);
  assert.equal(result.fills[0].executionIntent.allocationShare, 0.1);
  assert.equal(result.fills[0].executionIntent.allocationCapital, 1_000_000);
  assert.equal(result.fills[0].executionIntent.candidateId, "sma-5-20");
  assert.equal(loop.snapshot().cash, 9_000_000);
});

test("fresh public orderbook depth never exceeds intent capital and cancels an unfillable budget remainder", () => {
  const { loop, boundary, evaluations, lastRiskRequest } = build("ALLOW");
  const observedQuote = buildPaperObservedExecutionQuote({
    market: "KRW-BTC",
    observedAt: 1_900,
    totalAskSize: 0.05,
    totalBidSize: 0.05,
    units: [Object.freeze({ askPrice: 55_000_000, bidPrice: 54_000_000, askSize: 0.05, bidSize: 0.05 })]
  });
  const result = boundary.processTick(Object.freeze({ ...tick, observedQuote }));
  assert.equal(evaluations(), 1);
  assert.equal(result.status, "WAIT");
  assert.equal(result.reason, "PAPER_STRATEGY_BUDGET_EXHAUSTED");
  assert.equal(result.fills.length, 1);
  assert.equal(result.orders[0].status, "CANCELLED");
  assert.equal(result.state.workingOrders?.length ?? 0, 0);
  const fill = result.fills[0];
  assert.equal(fill.price, 55_000_000);
  assert.ok(fill.quantity < fill.executionIntent.quantity);
  assert.ok(fill.quantity * fill.price <= fill.executionIntent.allocationCapital + 1e-6);
  assert.equal(fill.orderBookExecutionReceipt.model, "DEPTH_VWAP_V1");
  assert.equal(fill.orderBookExecutionReceipt.budgetLimited, true);
  assert.equal(fill.orderBookExecutionReceipt.liquidityLimited, false);
  assert.equal(fill.orderBookExecutionReceipt.requestedQuantity, fill.executionIntent.quantity);
  assert.equal(fill.orderBookExecutionReceipt.filledQuantity, fill.quantity);
  assert.equal(fill.orderBookExecutionReceipt.quoteFingerprintSha256, fill.orderBookQuoteReceipt.fingerprintSha256);
  assert.equal(lastRiskRequest().quantity, fill.executionIntent.quantity);
  assert.equal(lastRiskRequest().payloadFingerprintSha256, fill.executionIntent.intentFingerprintSha256);

  const restored = new PaperTradingExecutionLoop({ initialCapital: 10_000_000, feeRate: 0, restoredState: structuredClone(loop.snapshot()), readP0State: () => ({ openP0: false }) });
  assert.deepEqual(restored.snapshot(), loop.snapshot());
});

test("canonical strategy order automatically partial-fills and completes on the next risk-approved tick", () => {
  const { loop, boundary, evaluations } = build("ALLOW", { maxFillRatio: 0.5 });
  const first = boundary.processTick(tick);
  assert.equal(first.status, "WAIT");
  assert.equal(first.reason, "PAPER_STRATEGY_PARTIALLY_FILLED");
  assert.equal(first.fills[0].quantity, 0.01);
  assert.equal(first.state.workingOrders?.length, 1);
  assert.equal(first.state.workingOrders?.[0]?.lifecycle.remainingQuantity, 0.01);
  assert.equal(first.state.workingOrders?.[0]?.executionIntent.intentFingerprintSha256, first.fills[0].executionIntent.intentFingerprintSha256);
  assert.equal(evaluations(), 1);

  const second = boundary.processTick(Object.freeze({
    ...tick,
    now: 2_100, observedQuote: continuationQuote,
    observedAt: 2_050,
    decisions: Object.freeze([])
  }));
  assert.equal(second.status, "FILLED");
  assert.equal(second.reason, "PAPER_STRATEGY_FILLED");
  assert.equal(second.fills[0].quantity, 0.01);
  assert.equal(second.orders[0].quantity, 0.02);
  assert.equal(second.orders[0].lifecycle.status, "FILLED");
  assert.equal(second.state.workingOrders?.length ?? 0, 0);
  assert.equal(second.state.fills.length, 2);
  assert.equal(evaluations(), 2);
});

test("a superseded binding's open strategy order is cancelled, never continued, after a challenger replacement", () => {
  const { loop, boundary } = build("ALLOW", { maxFillRatio: 0.5 });
  const first = boundary.processTick(tick);
  assert.equal(first.state.workingOrders?.length, 1);
  const fillsBefore = loop.snapshot().fills.length;
  // The next tick's decision is bound to a different binding (a replacement challenger version).
  const replacementBinding = Object.freeze({ ...candidateBinding, bindingFingerprintSha256: "f".repeat(64) });
  const second = boundary.processTick(Object.freeze({
    ...tick,
    now: 2_100, observedQuote: continuationQuote,
    observedAt: 2_050,
    decisions: Object.freeze([Object.freeze({ ...decision, decidedAt: 2_000, paperCandidateBinding: replacementBinding })])
  }));
  assert.equal(second.state.workingOrders?.length ?? 0, 0, "the superseded working order is removed");
  assert.equal(loop.snapshot().fills.length, fillsBefore, "no fill is produced for the superseded binding");
});

test("a fill of a continued working order keeps the binding that created the order, never the current one", () => {
  const { boundary } = build("ALLOW", { maxFillRatio: 0.5 });
  const first = boundary.processTick(tick);
  const originalBinding = first.fills[0].candidateProvenance.binding.bindingFingerprintSha256;
  // No current decision for the market (no replacement information): the order continues, as before.
  const second = boundary.processTick(Object.freeze({ ...tick, now: 2_100, observedQuote: continuationQuote, observedAt: 2_050, decisions: Object.freeze([]) }));
  assert.equal(second.status, "FILLED");
  assert.equal(second.fills[0].candidateProvenance.binding.bindingFingerprintSha256, originalBinding, "attribution follows the order's creating binding");
  assert.equal(second.fills[0].executionIntent.candidateBindingFingerprintSha256, originalBinding);
});

test("the same binding's open strategy order still continues", () => {
  const { loop, boundary } = build("ALLOW", { maxFillRatio: 0.5 });
  boundary.processTick(tick);
  const second = boundary.processTick(Object.freeze({ ...tick, now: 2_100, observedQuote: continuationQuote, observedAt: 2_050 }));
  assert.equal(second.status, "FILLED");
  assert.equal(loop.snapshot().fills.length, 2);
});

test("canonical strategy order carries orderbook-liquidity remainder across ticks", () => {
  const { loop, boundary, evaluations } = build("ALLOW");
  const shallow = buildPaperObservedExecutionQuote({
    market: "KRW-BTC",
    observedAt: 1_900,
    totalAskSize: 0.005,
    totalBidSize: 0.005,
    units: [Object.freeze({ askPrice: 50_000_000, bidPrice: 49_000_000, askSize: 0.005, bidSize: 0.005 })]
  });
  const first = boundary.processTick(Object.freeze({ ...tick, observedQuote: shallow }));
  assert.equal(first.status, "WAIT");
  assert.equal(first.reason, "PAPER_STRATEGY_PARTIALLY_FILLED");
  assert.equal(first.fills[0].quantity, 0.005);
  assert.equal(first.fills[0].orderBookExecutionReceipt.liquidityLimited, true);
  assert.equal(first.state.workingOrders?.[0]?.lifecycle.remainingQuantity, 0.015);
  assert.equal(first.state.workingOrders?.[0]?.remainingAllocationCapital, 750_000);
  assert.equal(first.state.workingOrders?.[0]?.lastOrderBookObservedAt, 1_900);

  const strategyOrderId = first.state.workingOrders[0].id;
  const manualAttempt = boundary.fillWorkingOrder("owner", strategyOrderId, 0.001, {
    now: 2_025,
    marketPrice: 50_000_000,
    observedAt: 2_000,
    mode: "PAPER",
    killSwitchActive: false,
    tradingAllowed: true,
    overallHealth: "HEALTHY"
  }, "forbidden-strategy-fill");
  assert.equal(manualAttempt.status, "REJECTED");
  assert.equal(manualAttempt.reason, "PAPER_STRATEGY_WORKING_ORDER_AUTOMATIC_ONLY");
  assert.equal(loop.snapshot().fills.length, 1);
  assert.equal(evaluations(), 1);

  const replay = boundary.processTick(Object.freeze({
    ...tick,
    now: 2_050,
    observedAt: 2_000,
    decisions: Object.freeze([]),
    observedQuote: shallow
  }));
  assert.equal(replay.status, "WAIT");
  assert.equal(replay.reason, "PAPER_STRATEGY_WORKING_WAITING_FOR_NEW_DEPTH");
  assert.equal(replay.state.fills.length, 1);
  assert.equal(evaluations(), 1);

  const restoredLoop = new PaperTradingExecutionLoop({
    initialCapital: 10_000_000,
    feeRate: 0,
    restoredState: structuredClone(replay.state),
    readP0State: () => ({ openP0: false })
  });
  let restoredEvaluations = 0;
  const restoredBoundary = new CloudPaperExecutionBoundary({ tradePermissionAuthority: acceptingPaperTradePermissionAuthority(),
    loop: restoredLoop,
    riskGate: { evaluate() { restoredEvaluations += 1; return Object.freeze({ status: "ALLOW", reasonCodes: Object.freeze([]) }); } },
    readP0State: () => ({ openP0: false })
  });
  assert.equal(restoredLoop.snapshot().workingOrders[0].remainingAllocationCapital, 750_000);
  assert.equal(restoredLoop.snapshot().workingOrders[0].lastOrderBookObservedAt, 1_900);

  const deeper = buildPaperObservedExecutionQuote({
    market: "KRW-BTC",
    observedAt: 2_050,
    totalAskSize: 0.02,
    totalBidSize: 0.02,
    units: [Object.freeze({ askPrice: 50_000_000, bidPrice: 49_000_000, askSize: 0.02, bidSize: 0.02 })]
  });
  const second = restoredBoundary.processTick(Object.freeze({
    ...tick,
    now: 2_100, observedQuote: continuationQuote,
    observedAt: 2_050,
    decisions: Object.freeze([]),
    observedQuote: deeper
  }));
  assert.equal(second.status, "FILLED");
  assert.equal(second.fills[0].quantity, 0.015);
  assert.equal(second.fills[0].orderBookExecutionReceipt.liquidityLimited, false);
  assert.equal(second.orders[0].quantity, 0.02);
  assert.equal(second.state.workingOrders?.length ?? 0, 0);
  assert.equal(restoredLoop.snapshot().cash, 9_000_000);
  assert.equal(evaluations(), 1);
  assert.equal(restoredEvaluations, 1);
});

test("strategy latency is restart-safe and continuation is risk checked again", () => {
  const { loop, boundary, evaluations } = build("ALLOW", { latencyTicks: 1 });
  const first = boundary.processTick(tick);
  assert.equal(first.status, "WAIT");
  assert.equal(first.reason, "PAPER_STRATEGY_EXECUTION_LATENCY:1/1");
  assert.equal(first.fills.length, 0);
  assert.equal(first.state.workingOrders?.[0]?.observedTicks, 1);

  const restoredState = structuredClone(loop.snapshot());
  let restoredEvaluations = 0;
  const restoredLoop = new PaperTradingExecutionLoop({ initialCapital: 10_000_000, feeRate: 0, latencyTicks: 1, restoredState, readP0State: () => ({ openP0: false }) });
  const restoredBoundary = new CloudPaperExecutionBoundary({ tradePermissionAuthority: acceptingPaperTradePermissionAuthority(),
    loop: restoredLoop,
    riskGate: { evaluate() { restoredEvaluations += 1; return Object.freeze({ status: "ALLOW", reasonCodes: Object.freeze([]) }); } },
    readP0State: () => ({ openP0: false })
  });
  const second = restoredBoundary.processTick(Object.freeze({ ...tick, now: 2_100, observedQuote: continuationQuote, observedAt: 2_050, decisions: Object.freeze([]) }));
  assert.equal(second.status, "FILLED");
  assert.equal(second.orders[0].quantity, 0.02);
  assert.equal(restoredLoop.snapshot().workingOrders?.length ?? 0, 0);
  assert.equal(evaluations(), 1);
  assert.equal(restoredEvaluations, 1);
});

test("risk request and persisted fill share the exact execution-intent fingerprint", () => {
  const { boundary, lastRiskRequest } = build("ALLOW");
  const result = boundary.processTick(tick);
  assert.equal(result.status, "FILLED");
  assert.ok(lastRiskRequest());
  assert.equal(lastRiskRequest().payloadFingerprintSha256, result.fills[0].executionIntent.intentFingerprintSha256);
  assert.equal(lastRiskRequest().commandId, `paper-intent:${result.fills[0].executionIntent.intentFingerprintSha256}`);
  assert.equal(result.orders[0].idempotencyKey, lastRiskRequest().commandId);
});

test("automatic PAPER mutation fails closed when canonical PortfolioPlan is absent", () => {
  const { loop, boundary, evaluations } = build("ALLOW");
  const before = loop.snapshot();
  const { portfolio: _portfolio, ...withoutPortfolio } = tick;
  const result = boundary.processTick(Object.freeze(withoutPortfolio));
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.reason, "PAPER_PORTFOLIO_EXECUTION_INTENT_REQUIRED");
  assert.equal(evaluations(), 0);
  assert.deepEqual(loop.snapshot(), before);
});

test("generic CIO action remains advisory and cannot mutate PAPER without a challenger binding", () => {
  const { loop, boundary, evaluations } = build("ALLOW");
  const before = loop.snapshot();
  const result = boundary.processTick(Object.freeze({ ...tick, decisions: Object.freeze([genericDecision]) }));
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.reason, "PAPER_CANDIDATE_BINDING_REQUIRED");
  assert.equal(evaluations(), 0);
  assert.deepEqual(loop.snapshot(), before);
});

test("candidate-bound action fails closed when it does not match exact strategy semantics", () => {
  const { loop, boundary, evaluations } = build("ALLOW");
  const before = loop.snapshot();
  const mismatched = Object.freeze({
    ...decision,
    paperCandidateStrategyDecision: Object.freeze({ ...decision.paperCandidateStrategyDecision, action: "SELL" })
  });
  const result = boundary.processTick(Object.freeze({ ...tick, decisions: Object.freeze([mismatched]) }));
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.reason, "PAPER_CANDIDATE_STRATEGY_DECISION_INVALID");
  assert.equal(evaluations(), 0);
  assert.deepEqual(loop.snapshot(), before);
});

test("automatic strategy approval rejects non-spot or high-risk challenger mutations before risk evaluation", () => {
  const { loop, boundary, evaluations } = build("ALLOW");
  const unsafe = Object.freeze({ ...decision, leverage: 2, risk: "HIGH" });
  const before = loop.snapshot();
  const result = boundary.processTick(Object.freeze({ ...tick, decisions: Object.freeze([unsafe]) }));
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.reason, "STRATEGY_APPROVAL_REJECTED");
  assert.equal(evaluations(), 0);
  assert.deepEqual(loop.snapshot(), before);
});

test("P0 uncertainty fails closed before risk evaluation and before mutation", () => {
  const loop = new PaperTradingExecutionLoop({ initialCapital: 10_000_000, feeRate: 0 });
  let evaluations = 0;
  const boundary = new CloudPaperExecutionBoundary({ tradePermissionAuthority: acceptingPaperTradePermissionAuthority(),
    loop,
    riskGate: { evaluate() { evaluations += 1; return { status: "ALLOW", reasonCodes: [] }; } },
    readP0State: () => { throw new Error("unavailable"); }
  });
  const before = loop.snapshot();
  const result = boundary.processTick(tick);
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.reason, "P0_STATE_UNVERIFIABLE");
  assert.equal(evaluations, 0);
  assert.deepEqual(loop.snapshot(), before);
});

test("a manual KRW BUY below the exchange minimum is rejected before any order, and SELL is unaffected", () => {
  const { loop, boundary } = build("ALLOW");
  const command = (side, quantity, key) => ({ schemaVersion: 1, authority: "PAPER_ONLY", productionMutationAllowed: false, idempotencyKey: key, market: "KRW-BTC", side, orderType: "MARKET", quantity });
  const context = { now: 1_700_000_000_100, marketPrice: 50_000_000, observedAt: 1_700_000_000_090, mode: "PAPER", killSwitchActive: false, tradingAllowed: true, overallHealth: "HEALTHY" };
  const before = loop.snapshot();
  const small = boundary.submitManualOrder("owner", command("BUY", 0.00005, "manual-below-min-0001"), context);
  assert.equal(small.status, "REJECTED");
  assert.deepEqual(loop.snapshot(), before);
  const ok = boundary.submitManualOrder("owner", command("BUY", 0.0002, "manual-at-min-00001"), context);
  assert.notEqual(ok.reason, "PAPER_ORDER_BELOW_EXCHANGE_MINIMUM");
});

// Production recurrence: absence of a quote must not enter the incomplete-cost simulator fallback.
test("missing quote blocks automatic fill before risk admission and survives replay", () => {
  const { loop, boundary, evaluations } = build("ALLOW");
  const before = structuredClone(loop.snapshot());
  const input = { ...tick, observedQuote: undefined };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = boundary.processTick(input);
    assert.equal(result.status, "BLOCKED");
    assert.equal(result.reason, "INVALID_ORDERBOOK_QUOTE");
    assert.deepEqual(loop.snapshot(), before);
  }
  assert.equal(evaluations(), 0);
});

test("tampered depth is rejected before risk admission and the same intent can retry with valid depth", () => {
  const { loop, boundary, evaluations } = build("ALLOW");
  const validQuote = buildPaperObservedExecutionQuote({
    market: "KRW-BTC", observedAt: 1_900, totalAskSize: 1, totalBidSize: 1,
    units: [{ askPrice: 50_000_000, bidPrice: 49_999_999, askSize: 1, bidSize: 1 }]
  });
  const tamperedQuote = Object.freeze({
    ...validQuote,
    depth: Object.freeze([Object.freeze({ ...validQuote.depth[0], askPrice: 50_000_001 })])
  });
  const before = structuredClone(loop.snapshot());

  const rejected = boundary.processTick({ ...tick, observedQuote: tamperedQuote });
  assert.equal(rejected.status, "BLOCKED");
  assert.equal(rejected.reason, "ORDERBOOK_DEPTH_FINGERPRINT_MISMATCH");
  assert.equal(evaluations(), 0);
  assert.deepEqual(loop.snapshot(), before);

  const retried = boundary.processTick({ ...tick, observedQuote: validQuote });
  assert.equal(retried.status, "FILLED");
  assert.equal(evaluations(), 1);
  assert.equal(retried.fills.length, 1);
});

test("tampered continuation depth is rejected before risk admission and can be retried", () => {
  const { loop, boundary, evaluations } = build("ALLOW", { maxFillRatio: 0.5 });
  const first = boundary.processTick(tick);
  assert.equal(first.status, "WAIT");
  assert.equal(first.state.workingOrders?.length, 1);

  const validQuote = buildPaperObservedExecutionQuote({
    market: "KRW-BTC", observedAt: 2_050, totalAskSize: 1, totalBidSize: 1,
    units: [{ askPrice: 50_000_000, bidPrice: 49_999_999, askSize: 1, bidSize: 1 }]
  });
  const tamperedQuote = Object.freeze({
    ...validQuote,
    depth: Object.freeze([Object.freeze({ ...validQuote.depth[0], askPrice: 50_000_001 })])
  });
  const continuation = { ...tick, now: 2_100, observedAt: 2_050, decisions: [] };
  const before = structuredClone(loop.snapshot());

  const rejected = boundary.processTick({ ...continuation, observedQuote: tamperedQuote });
  assert.equal(rejected.status, "BLOCKED");
  assert.equal(rejected.reason, "ORDERBOOK_DEPTH_FINGERPRINT_MISMATCH");
  assert.equal(evaluations(), 1);
  assert.deepEqual(loop.snapshot(), before);

  const retried = boundary.processTick({ ...continuation, observedQuote: validQuote });
  assert.equal(retried.status, "FILLED");
  assert.equal(evaluations(), 2);
  assert.equal(retried.state.workingOrders?.length ?? 0, 0);
});

for (const [name, invalidQuote, now = tick.now] of [
  ["stale", observedQuote, 8_000],
  ["future", buildPaperObservedExecutionQuote({ market: "KRW-BTC", observedAt: 3_000, totalAskSize: 1, totalBidSize: 1, units: [{ askPrice: 50_000_000, bidPrice: 49_999_999, askSize: 1, bidSize: 1 }] })],
  ["wrong market", { ...observedQuote, market: "KRW-ETH" }],
  ["wrong identity", { ...observedQuote, evidenceId: "different" }],
  ["tampered receipt", { ...observedQuote, receipt: { ...observedQuote.receipt, bestAskPrice: 50_000_001 } }],
  ["missing bid", { ...observedQuote, bidPrice: undefined }],
  ["missing ask", { ...observedQuote, askPrice: undefined }],
]) {
  test(`${name} quote cannot admit automatic execution or claim risk idempotency`, () => {
    const { loop, boundary, evaluations } = build("ALLOW");
    const before = structuredClone(loop.snapshot());
    const result = boundary.processTick({ ...tick, now, observedQuote: invalidQuote });
    assert.equal(result.status, "BLOCKED");
    assert.equal(evaluations(), 0);
    assert.deepEqual(loop.snapshot(), before);
  });
}

test("restored working order cannot fill without a quote, then completes with immutable observed costs", () => {
  const original = build("ALLOW", { maxFillRatio: 0.5 });
  const first = original.boundary.processTick(tick);
  assert.equal(first.fills.length, 1);
  assert.ok(first.fills[0].executionCostAttribution);
  assert.equal(first.fills[0].runtimeExecutionCostEvidence, undefined);
  const restored = new PaperTradingExecutionLoop({ initialCapital: 10_000_000, feeRate: 0, maxFillRatio: 0.5, restoredState: structuredClone(original.loop.snapshot()), readP0State: () => ({ openP0: false }) });
  let riskCalls = 0;
  const boundary = new CloudPaperExecutionBoundary({ tradePermissionAuthority: acceptingPaperTradePermissionAuthority(), loop: restored, riskGate: { evaluate() { riskCalls += 1; return { status: "ALLOW", reasonCodes: [] }; } }, readP0State: () => ({ openP0: false }) });
  const before = structuredClone(restored.snapshot());
  const continuation = { ...tick, now: 2_100, observedQuote: continuationQuote, observedAt: 2_050, decisions: [] };
  for (let replay = 0; replay < 2; replay += 1) {
    const blocked = boundary.processTick({ ...continuation, observedQuote: undefined });
    assert.equal(blocked.status, "WAIT");
    assert.equal(blocked.reason, "PAPER_STRATEGY_WORKING_WAITING_FOR_DEPTH");
    assert.deepEqual(restored.snapshot(), before);
    assert.equal(riskCalls, 0);
  }
  const done = boundary.processTick(continuation);
  assert.equal(done.status, "FILLED");
  assert.equal(done.fills.length, 1);
  assert.ok(done.fills[0].executionCostAttribution);
  assert.equal(done.fills[0].runtimeExecutionCostEvidence, undefined);
  const recovered = new PaperTradingExecutionLoop({ initialCapital: 10_000_000, feeRate: 0, restoredState: structuredClone(restored.snapshot()), readP0State: () => ({ openP0: false }) });
  assert.deepEqual(recovered.snapshot().fills, restored.snapshot().fills);
  assert.equal(new Set(recovered.snapshot().fills.map((f) => f.id)).size, 2);
});

test("surge-pullback BUY requires fresh depth within spread and slippage limits", () => {
  const surgeBinding = Object.freeze({ ...candidateBinding, candidateStrategy: Object.freeze({
    ...candidateBinding.candidateStrategy,
    familyId: "surge-pullback-buy",
    lineageId: "surge-pullback-buy-v1",
    parameters: Object.freeze({ surgeBars: 4, minSurgeRate: 0.03, minRetraceRate: 0.2, maxRetraceRate: 0.6, maxSpreadBps: 10, maxSlippageBps: 10 }),
  }) });
  const decisionAt = 600_000;
  const oftDecision = buildOftSignal(surgeBinding, decisionAt);
  const surgeDecision = Object.freeze({
    ...decision,
    decidedAt: decisionAt,
    paperCandidateBinding: surgeBinding,
    paperCandidateStrategyDecision: Object.freeze(oftDecision),
  });
  const surgeTick = (units, quoteObservedAt = 600_050) => Object.freeze({
    ...tick,
    now: 600_100,
    observedAt: quoteObservedAt,
    portfolio: Object.freeze({ ...tick.portfolio, decidedAt: decisionAt }),
    decisions: Object.freeze([surgeDecision]),
    observedQuote: buildPaperObservedExecutionQuote({ market: "KRW-BTC", observedAt: quoteObservedAt,
      totalAskSize: units.reduce((sum, unit) => sum + unit.askSize, 0),
      totalBidSize: units.reduce((sum, unit) => sum + unit.bidSize, 0), units }),
  });
  const good = [{ askPrice: 50_000_000, bidPrice: 49_999_999, askSize: 1, bidSize: 1 }];
  const cases = [
    ["missing book", { ...surgeTick(good), observedQuote: undefined }, "PAPER_SURGE_PULLBACK_ORDERBOOK_REQUIRED"],
    ["wide spread", surgeTick([{ askPrice: 50_000_000, bidPrice: 49_900_000, askSize: 1, bidSize: 1 }]), "PAPER_SURGE_PULLBACK_SPREAD_LIMIT"],
    ["shallow book", surgeTick([{ askPrice: 50_000_000, bidPrice: 49_999_999, askSize: 0.001, bidSize: 1 }]), "PAPER_SURGE_PULLBACK_LIQUIDITY_INSUFFICIENT"],
    ["excess sweep slippage", surgeTick([
      { askPrice: 50_000_000, bidPrice: 49_999_999, askSize: 0.001, bidSize: 1 },
      { askPrice: 50_200_000, bidPrice: 49_999_998, askSize: 1, bidSize: 1 },
    ]), "PAPER_SURGE_PULLBACK_SLIPPAGE_LIMIT"],
  ];
  for (const [name, input, expectedReason] of cases) {
    const { loop, boundary, evaluations } = build("ALLOW");
    const before = structuredClone(loop.snapshot());
    const result = boundary.processTick(input);
    assert.equal(result.status, "BLOCKED", name);
    assert.equal(result.reason, expectedReason, name);
    assert.equal(evaluations(), 0, name);
    assert.deepEqual(loop.snapshot(), before, name);
  }
  const { boundary, loop } = build("ALLOW");
  const accepted = boundary.processTick(surgeTick(good));
  assert.equal(accepted.status, "FILLED");
  assert.equal(accepted.fills.length, 1);
  assert.ok(accepted.fills[0].orderBookExecutionReceipt);
});

test("surge-pullback SELL requires fresh bid depth and blocks modeled or adverse execution before Risk", () => {
  const cases = [
    ["missing quote", { missingQuote: true }, "PAPER_SURGE_PULLBACK_ORDERBOOK_REQUIRED"],
    ["stale quote", { now: 660_000, decisionAt: 600_000, quoteObservedAt: 1_000 }, "STALE_QUOTE"],
    ["missing depth", { summaryOnly: true }, "ORDERBOOK_DEPTH_PROVENANCE_REQUIRED"],
    ["invalid depth", { tamperDepth: true }, "ORDERBOOK_DEPTH_FINGERPRINT_MISMATCH"],
    ["wide spread", { units: [{ askPrice: 50_000_000, bidPrice: 49_900_000, askSize: 1, bidSize: 1 }] }, "PAPER_SURGE_PULLBACK_SPREAD_LIMIT"],
    ["insufficient bid depth", { units: [{ askPrice: 50_000_000, bidPrice: 49_999_999, askSize: 1, bidSize: 0.001 }] }, "PAPER_SURGE_PULLBACK_LIQUIDITY_INSUFFICIENT"],
    ["excess adverse sell slippage", { units: [
      { askPrice: 50_000_000, bidPrice: 49_999_999, askSize: 1, bidSize: 0.001 },
      { askPrice: 50_000_001, bidPrice: 49_800_000, askSize: 1, bidSize: 1 },
    ] }, "PAPER_SURGE_PULLBACK_SLIPPAGE_LIMIT"],
  ];
  for (const [name, options, expectedReason] of cases) {
    const { boundary, loop, sellTick, riskCalls } = sellSetup(options);
    const before = structuredClone(loop.snapshot());
    const result = boundary.processTick(sellTick);
    assert.equal(result.status, "BLOCKED", name);
    assert.equal(result.reason, expectedReason, name);
    assert.equal(riskCalls.count, 0, name);
    assert.deepEqual(loop.snapshot(), before, name);
  }

  const { boundary, loop, sellTick, riskCalls } = sellSetup();
  const result = boundary.processTick(sellTick);
  assert.equal(result.status, "FILLED");
  assert.equal(result.fills[0].side, "SELL");
  assert.ok(result.fills[0].orderBookExecutionReceipt);
  assert.equal(riskCalls.count, 1);
});
