const test = require("node:test");
const assert = require("node:assert/strict");
const { runWalkForwardRequest } = require("../scripts/lib/walk-forward-runner.js");
const { verifyWalkForwardResult } = require("../scripts/lib/walk-forward-verifier.js");
const { canonicalHash } = require("../scripts/lib/canonical-hash.js");

function candle(openTime, close) {
  return { market: "KRW-BTC", interval: "1m", openTime, closeTime: openTime + 60_000, open: close, high: close + 5, low: close - 5, close, volume: 1 };
}

function trendingCandles(count) {
  return Array.from({ length: count }, (_, i) => candle(i * 60_000, Math.round(100_000 + Math.sin(i / 6) * 800 + Math.sin(i / 40) * 4000)));
}

function baseRequest() {
  return {
    schemaVersion: 1,
    id: "WF-VERIFIER-001",
    market: "KRW-BTC",
    candles: trendingCandles(500),
    windows: { trainingCandles: 150, validationCandles: 30, testCandles: 60, stepCandles: 60 },
    parameterGrid: [
      { shortWindow: 2, longWindow: 8 }, { shortWindow: 3, longWindow: 12 }, { shortWindow: 4, longWindow: 16 }, { shortWindow: 5, longWindow: 20 }, { shortWindow: 6, longWindow: 24 }
    ],
    selectionMetric: "RETURN_OVER_DRAWDOWN",
    minimumTrades: 1,
    execution: { initialCash: 10_000_000, feeRate: 0.0005, executionCosts: { spreadBps: 0, slippageBps: 10 }, latencyCandles: 0, riskPolicy: {} }
  };
}

test("the verifier PASSes on an untouched result", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request);
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "PASS", JSON.stringify(verification.errors));
  assert.equal(verification.verificationScope, "RECORDED_SUMMARIES_ONLY; DOES_NOT_RERUN_BACKTEST");
  for (const window of result.windows) {
    assert.equal(window.oosCandidateEvaluations.length, request.parameterGrid.length);
    assert.ok(window.oosCandidateEvaluations.some((candidate) => candidate.netReturn === window.test.summary.totalReturn
      && candidate.shortWindow === window.selectedParameter.shortWindow
      && candidate.longWindow === window.selectedParameter.longWindow));
  }
  assert.ok(result.searchAdjustment.candidateOosReturnMatrixSha256);
});

test("schema v1 reports net R-multiple unavailable and the verifier rejects forged availability", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request);
  const unavailable = { status: "UNAVAILABLE", value: null, reason: "INITIAL_RISK_UNIT_NOT_DECLARED" };

  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  assert.deepEqual(result.aggregate.tradeMetrics.netRMultiple, unavailable);
  for (const window of result.windows) {
    assert.deepEqual(window.training.summary.tradeMetrics.netRMultiple, unavailable);
    if (window.validation) assert.deepEqual(window.validation.summary.tradeMetrics.netRMultiple, unavailable);
    assert.deepEqual(window.test.summary.tradeMetrics.netRMultiple, unavailable);
  }
  assert.equal(verifyWalkForwardResult(request, result).status, "PASS");

  const alteredWindow = structuredClone(result);
  alteredWindow.windows[0].test.summary.tradeMetrics.netRMultiple = { status: "AVAILABLE", value: 1, reason: null };
  alteredWindow.windows[0].hashes.testResultSha256 = canonicalHash(alteredWindow.windows[0].test.summary);
  const windowCheck = verifyWalkForwardResult(request, alteredWindow);
  assert.equal(windowCheck.status, "FAIL");
  assert.ok(windowCheck.errors.some((message) => message.includes("tradeMetrics.netRMultiple")));

  const alteredAggregate = structuredClone(result);
  alteredAggregate.aggregate.tradeMetrics.netRMultiple = { status: "AVAILABLE", value: 1, reason: null };
  alteredAggregate.hashes.aggregateResultSha256 = canonicalHash(alteredAggregate.aggregate);
  const aggregateCheck = verifyWalkForwardResult(request, alteredAggregate);
  assert.equal(aggregateCheck.status, "FAIL");
  assert.ok(aggregateCheck.errors.some((message) => message.includes("aggregate tradeMetrics.netRMultiple mismatch")));
});

test("the verifier rejects fractional top-level rejection counts within metric tolerance", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request);
  const targetWindow = result.windows.find((window) => window.status === "PASS");

  for (const segment of ["training", "validation", "test"]) {
    const tampered = structuredClone(result);
    const window = tampered.windows.find((candidate) => candidate.index === targetWindow.index);
    const summary = window[segment].summary;
    summary.rejectionCount += 5e-10;
    window.hashes[`${segment}ResultSha256`] = canonicalHash(summary);

    const verification = verifyWalkForwardResult(request, tampered);
    assert.equal(verification.status, "FAIL", `${segment}: ${verification.errors.join("; ")}`);
    assert.ok(verification.errors.some((message) => message.includes(
      `window ${window.index} ${segment} rejectionCount must be a non-negative integer`
    )), `${segment}: ${verification.errors.join("; ")}`);
  }
});

test("the verifier detects a changed non-selected candidate OOS return matrix cell", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request);
  const firstWindow = result.windows[0];
  const otherCandidate = firstWindow.oosCandidateEvaluations.find((candidate) => candidate.shortWindow !== firstWindow.selectedParameter.shortWindow
    || candidate.longWindow !== firstWindow.selectedParameter.longWindow);
  otherCandidate.netReturn += 0.01;
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "FAIL");
  assert.equal(verification.verificationScope, "RECORDED_SUMMARIES_ONLY; DOES_NOT_RERUN_BACKTEST");
  assert.ok(verification.errors.some((message) => message.includes("searchAdjustment") || message.includes("searchAdjustmentSha256")));
});

test("walk-forward adjustment assigns ordinals after verified prior ledger looks", () => {
  const request = baseRequest();
  const counts = { priorDeclaredLookCount: 6, priorLookCountFallbackRows: 2 };
  const result = runWalkForwardRequest(request, counts);
  assert.equal(verifyWalkForwardResult(request, result, counts).status, "PASS");
  assert.equal(result.searchAdjustment.priorLookCountFallbackRows, 2);
  assert.equal(result.searchAdjustment.familywise.candidateTests[0].lookOrdinal, 7);
});

test("walk-forward builds the candidate-by-OOS matrix and runs exploratory CSCV with eight windows", () => {
  const request = baseRequest();
  request.candles = trendingCandles(790);
  request.windows = { trainingCandles: 150, validationCandles: 0, testCandles: 40, stepCandles: 40 };
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  assert.equal(result.windows.length, 16);
  assert.equal(result.searchAdjustment.status, "COMPUTED_EXPLORATORY_DIAGNOSTIC");
  assert.equal(result.searchAdjustment.pbo.status, "AVAILABLE_EXPLORATORY_DIAGNOSTIC");
  assert.equal(result.searchAdjustment.pbo.observationCount, 16);
  assert.equal(result.searchAdjustment.familywise.candidateTests.length, request.parameterGrid.length);
  assert.equal(verifyWalkForwardResult(request, result).status, "PASS");
});

test("the verifier independently rejects a required but missing label horizon in a forged PASS result", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "PASS");

  request.windows.requireLabelHorizon = true;
  result.windowPlan.requireLabelHorizon = true;
  result.hashes.requestSha256 = canonicalHash(request);

  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((message) => message.includes("positive label horizon")));
});

test("the verifier independently recomputes risk metrics and sequential mark-to-market drawdown", () => {
  const request = baseRequest();
  request.candles = trendingCandles(2000);
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  assert.equal(verifyWalkForwardResult(request, result).status, "PASS");

  const forgedRisk = structuredClone(result);
  forgedRisk.aggregate.riskMetrics.sharpeRatio += 1;
  forgedRisk.hashes.aggregateResultSha256 = canonicalHash(forgedRisk.aggregate);
  const riskCheck = verifyWalkForwardResult(request, forgedRisk);
  assert.equal(riskCheck.status, "FAIL");
  assert.ok(riskCheck.errors.some((message) => message.includes("riskMetrics.sharpeRatio mismatch")));

  const forgedHacStatistic = structuredClone(result);
  forgedHacStatistic.aggregate.riskMetrics.meanReturnInterval95Hac.tStatistic += 1;
  forgedHacStatistic.hashes.aggregateResultSha256 = canonicalHash(forgedHacStatistic.aggregate);
  const hacStatisticCheck = verifyWalkForwardResult(request, forgedHacStatistic);
  assert.equal(hacStatisticCheck.status, "FAIL");
  assert.ok(hacStatisticCheck.errors.some((message) => message.includes("meanReturnInterval95Hac.tStatistic mismatch")));

  const forgedDrawdown = structuredClone(result);
  forgedDrawdown.aggregate.aggregateMaxDrawdown = Math.min(1, forgedDrawdown.aggregate.aggregateMaxDrawdown + 0.05);
  forgedDrawdown.hashes.aggregateResultSha256 = canonicalHash(forgedDrawdown.aggregate);
  const drawdownCheck = verifyWalkForwardResult(request, forgedDrawdown);
  assert.equal(drawdownCheck.status, "FAIL");
  assert.ok(drawdownCheck.errors.some((message) => message.includes("aggregateMaxDrawdown mismatch")));
});

test("the verifier confirms reserved OOS tail boundaries and rejects a result that reaches into the tail", () => {
  const request = baseRequest();
  request.windows.untouchedOosTailCandles = 20;
  request.windows.requireUntouchedOosTail = true;
  const result = runWalkForwardRequest(request);
  assert.equal(result.windowPlan.evaluationCandleCount, 480);
  assert.equal(verifyWalkForwardResult(request, result).status, "PASS");

  const tampered = structuredClone(result);
  tampered.windows[0].boundaries.testEndIndex = 480;
  const verification = verifyWalkForwardResult(request, tampered);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((message) => message.includes("reserved untouched OOS tail")));
});

test("the verifier rejects altered untouched-tail metadata and window-plan hash", () => {
  const request = baseRequest();
  request.windows.untouchedOosTailCandles = 20;
  const result = runWalkForwardRequest(request);
  result.windowPlan = { ...result.windowPlan, evaluationCandleCount: 500 };
  result.windowPlan.strategyWarmupPolicy = { ...result.windowPlan.strategyWarmupPolicy, gaps: "INCLUDED" };
  result.hashes = { ...result.hashes, windowPlanSha256: "0".repeat(64) };
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((message) => message.includes("evaluationCandleCount")));
  assert.ok(verification.errors.some((message) => message.includes("strategyWarmupPolicy")));
  assert.ok(verification.errors.some((message) => message.includes("windowPlanSha256")));
});

test("the verifier checks trade metric arithmetic and pooled OOS metrics", () => {
  const request = baseRequest();
  request.execution.fillModel = { maxFillRatio: 0.5 };
  const result = runWalkForwardRequest(request);

  const badWindow = structuredClone(result);
  badWindow.windows[0].test.summary.tradeMetrics.totalTradingCost += 1;
  const windowVerification = verifyWalkForwardResult(request, badWindow);
  assert.equal(windowVerification.status, "FAIL");
  assert.ok(windowVerification.errors.some((message) => message.includes("totalTradingCost does not match its fee, spread, and slippage components")));

  const badFillSummary = structuredClone(result);
  badFillSummary.windows[0].test.summary.tradeMetrics.partialFillCount += 1;
  const fillSummaryVerification = verifyWalkForwardResult(request, badFillSummary);
  assert.equal(fillSummaryVerification.status, "FAIL");
  assert.ok(fillSummaryVerification.errors.some((message) => message.includes("partial-fill summaries do not match top-level fill outcomes")));

  const badAverage = structuredClone(result);
  badAverage.windows[0].test.summary.tradeMetrics.averageWinNet = 999_999;
  const averageVerification = verifyWalkForwardResult(request, badAverage);
  assert.equal(averageVerification.status, "FAIL");
  assert.ok(averageVerification.errors.some((message) => message.includes("tradeMetrics.averageWinNet mismatch")));

  const badAggregate = structuredClone(result);
  badAggregate.aggregate.tradeMetrics.meanExposureFractionPerTestWindow += 0.1;
  const aggregateVerification = verifyWalkForwardResult(request, badAggregate);
  assert.equal(aggregateVerification.status, "FAIL");
  assert.ok(aggregateVerification.errors.some((message) => message.includes("aggregate tradeMetrics.meanExposureFractionPerTestWindow mismatch")));

  const badFillAggregate = structuredClone(result);
  badFillAggregate.aggregate.tradeMetrics.partialFillCount += 1;
  const fillAggregateVerification = verifyWalkForwardResult(request, badFillAggregate);
  assert.equal(fillAggregateVerification.status, "FAIL");
  assert.ok(fillAggregateVerification.errors.some((message) => message.includes("aggregate tradeMetrics.partialFillCount mismatch")));
});

test("the verifier checks the recorded validation summary hash", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request);
  assert.ok(result.windows[0].validation);

  const tampered = structuredClone(result);
  tampered.windows[0].validation.summary.totalReturn += 0.01;
  const verification = verifyWalkForwardResult(request, tampered);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((message) => message.includes("validationResultSha256 mismatch")));
});

test("the verifier rejects a below-floor request even when the runner returned a request-level failure", () => {
  const request = baseRequest();
  request.execution.executionCosts.slippageBps = 9;
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "FAIL");
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((message) => message.includes("below 15 bps per side")));
});

test("the verifier detects a tampered execution cost basis", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request);
  result.executionCostBasis.conditions[0].totalBpsPerSide = 1;
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((message) => message.includes("executionCostBasis")));
});

test("the verifier independently checks minimum-notional and fill-cap contract", () => {
  const request = baseRequest();
  request.execution.riskPolicy.minOrderNotional = 0.01;
  request.execution.fillModel = { maxFillRatio: 0.5 };
  const result = runWalkForwardRequest(request);
  assert.equal(verifyWalkForwardResult(request, result).status, "PASS");

  const tampered = structuredClone(result);
  tampered.executionFillContract.maxFillRatio = 1;
  const verification = verifyWalkForwardResult(request, tampered);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((message) => message.includes("executionFillContract")));
});

test("the verifier rejects a missing execution cost basis", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request);
  delete result.executionCostBasis;
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((message) => message.includes("executionCostBasis")));
});

test("the verifier detects a tampered window boundary", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request);
  result.windows[0].boundaries = { ...result.windows[0].boundaries, testEndIndex: result.windows[0].boundaries.testEndIndex + 5 };
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((m) => m.includes("boundary")));
});

test("the verifier detects an altered aggregate compoundedOosReturn", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request);
  result.aggregate = { ...result.aggregate, compoundedOosReturn: result.aggregate.compoundedOosReturn + 1 };
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((m) => m.includes("compoundedOosReturn")));
});

test("the verifier detects a tampered aggregateResultSha256 (altered aggregate not reflected in hash)", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request);
  result.aggregate = { ...result.aggregate, totalFees: result.aggregate.totalFees + 1_000 };
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((m) => m.includes("aggregateResultSha256")));
});

test("the verifier detects a selected parameter that does not exist in the declared grid", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request);
  result.windows[0] = { ...result.windows[0], selectedParameter: { shortWindow: 99, longWindow: 100 } };
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((m) => m.includes("not in the declared parameterGrid")));
});

test("the verifier detects a selection that ignored a higher-scoring eligible candidate (no-validation case)", () => {
  const request = baseRequest();
  request.windows.validationCandles = 0;
  const result = runWalkForwardRequest(request);
  const window = result.windows[0];
  const eligible = window.candidateEvaluations.filter((c) => c.eligible);
  const worst = [...eligible].sort((a, b) => a.score - b.score)[0];
  const best = [...eligible].sort((a, b) => b.score - a.score)[0];
  if (worst.score < best.score) {
    result.windows[0] = { ...window, selectedParameter: { shortWindow: worst.shortWindow, longWindow: worst.longWindow } };
    const verification = verifyWalkForwardResult(request, result);
    assert.equal(verification.status, "FAIL");
    assert.ok(verification.errors.some((m) => m.includes("higher-scoring eligible candidate")));
  }
});

test("the verifier detects a tampered requestSha256", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request);
  result.hashes = { ...result.hashes, requestSha256: "0".repeat(64) };
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((m) => m.includes("requestSha256")));
});

test("the verifier detects a missing window", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request);
  result.windows = result.windows.slice(1);
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((m) => m.includes("missing window") || m.includes("mismatch")));
});

test("the verifier rejects trade metrics that disagree with duplicated window summaries after hashes are resealed", () => {
  const request = baseRequest();
  const result = runWalkForwardRequest(request);
  const cases = [
    {
      metricField: "fillCount",
      summaryField: "fillCount",
      mutate: (metrics, aggregate) => {
        metrics.fillCount += 1;
        if (aggregate) aggregate.fillCount += 1;
      }
    },
    {
      metricField: "rejectionCount",
      summaryField: "rejectionCount",
      mutate: (metrics, aggregate) => {
        metrics.rejectionCount += 1;
        if (aggregate) aggregate.rejectionCount += 1;
      }
    },
    {
      metricField: "spreadCost",
      summaryField: "spreadCost",
      mutate: (metrics, aggregate) => {
        metrics.spreadCost += 1;
        metrics.totalTradingCost += 1;
        if (aggregate) {
          aggregate.spreadCost += 1;
          aggregate.totalTradingCost += 1;
        }
      }
    },
    {
      metricField: "slippageCost",
      summaryField: "slippageCost",
      mutate: (metrics, aggregate) => {
        metrics.slippageCost += 1;
        metrics.totalTradingCost += 1;
        if (aggregate) {
          aggregate.slippageCost += 1;
          aggregate.totalTradingCost += 1;
        }
      }
    },
    {
      metricField: "totalTradingCost",
      summaryField: "totalTradingCost",
      mutate: (metrics, aggregate) => {
        metrics.spreadCost += 1;
        metrics.totalTradingCost += 1;
        if (aggregate) {
          aggregate.spreadCost += 1;
          aggregate.totalTradingCost += 1;
        }
      }
    },
    {
      metricField: "turnoverFractionOfInitialEquity",
      summaryField: "turnover",
      mutate: (metrics, aggregate) => {
        metrics.turnoverFractionOfInitialEquity += 1;
        if (aggregate) {
          aggregate.turnoverFractionOfInitialEquityAcrossWindows += 1;
          aggregate.meanTurnoverFractionOfInitialEquityPerWindow += 1
            / result.windows.filter((window) => window.status === "PASS").length;
        }
      }
    }
  ];

  for (const testCase of cases) {
    for (const segment of ["training", "validation", "test"]) {
      const tampered = structuredClone(result);
      const window = tampered.windows[0];
      const summary = window[segment].summary;
      const aggregate = segment === "test" ? tampered.aggregate.tradeMetrics : null;
      testCase.mutate(summary.tradeMetrics, aggregate);
      window.hashes[`${segment}ResultSha256`] = canonicalHash(summary);
      if (aggregate) tampered.hashes.aggregateResultSha256 = canonicalHash(tampered.aggregate);

      const verification = verifyWalkForwardResult(request, tampered);
      assert.equal(verification.status, "FAIL", `${segment}.${testCase.metricField}`);
      assert.ok(verification.errors.some((message) => message.includes(
        `tradeMetrics.${testCase.metricField} does not match summary.${testCase.summaryField}`
      )), `${segment}.${testCase.metricField}: ${verification.errors.join("; ")}`);
    }
  }
});
