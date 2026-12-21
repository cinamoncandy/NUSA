const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { canonicalHash } = require("../scripts/lib/canonical-hash.js");
const { runWalkForwardRequest } = require("../scripts/lib/walk-forward-runner.js");
const { runMultiMarketWalkForwardRequest } = require("../scripts/lib/walk-forward-multi-market-runner.js");
const { verifyWalkForwardResult } = require("../scripts/lib/walk-forward-verifier.js");
const { verifyMultiMarketWalkForwardResult } = require("../scripts/lib/walk-forward-multi-market-verifier.js");
const { ZERO_HASH, appendWalkForwardResult, buildWalkForwardLedgerTrial, countVerifiedFamilywiseLooks, verifyWalkForwardResultLedger } = require("../scripts/lib/walk-forward-result-ledger.js");

function marketCandles(market, count, phase = 0) {
  return Array.from({ length: count }, (_, index) => {
    const close = 100 + index * 0.03 + Math.sin(index / 5 + phase) * 8;
    return {
      market,
      interval: "1m",
      openTime: index * 60_000,
      closeTime: (index + 1) * 60_000,
      open: close,
      high: close * 1.01,
      low: close * 0.99,
      close,
      volume: 1 + (index % 7)
    };
  });
}

function multiMarketRequest() {
  return {
    schemaVersion: 2,
    id: "WF-MULTI-TEST-001",
    markets: [
      { market: "KRW-BTC", quoteCurrency: "KRW", candles: marketCandles("KRW-BTC", 300, 0) },
      { market: "KRW-ETH", quoteCurrency: "KRW", candles: marketCandles("KRW-ETH", 300, 0.7) }
    ],
    windows: { trainingCandles: 100, validationCandles: 20, testCandles: 40, stepCandles: 40 },
    parameterGrid: [
      { shortWindow: 2, longWindow: 8 }, { shortWindow: 3, longWindow: 12 },
      { shortWindow: 4, longWindow: 16 }, { shortWindow: 5, longWindow: 20 }
    ],
    selectionMetric: "RETURN_OVER_DRAWDOWN",
    minimumTrades: 0,
    execution: { initialCash: 10_000, feeRate: 0.0005, executionCosts: { spreadBps: 0, slippageBps: 10 }, latencyCandles: 0, riskPolicy: {} }
  };
}

test("schema v2 uses equal per-market cash and independently verifiable costed basket baseline", () => {
  const request = multiMarketRequest();
  let searchStartCalls = 0;
  const result = runWalkForwardRequest(request, { onSearchStart: () => { searchStartCalls += 1; } });
  const replay = runWalkForwardRequest(request);

  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  assert.equal(searchStartCalls, 1, "the full multi-market request reserves once before its first candidate search");
  assert.equal(result.schemaVersion, 2);
  assert.equal(result.dataset.marketCount, 2);
  assert.deepEqual(result.windowPlan.accountReturnContract, {
    contractId: "ALIGNED_RESEARCH_NAV_RETURN_V1",
    equityBasis: "TIME_ALIGNED_SUM_OF_MARKED_TO_MARKET_NET_EQUITY",
    terminalLiquidation: "UNMODELED_NO_TERMINAL_SELL_COST",
    windowReturn: "WINDOW_END_NAV_DIVIDED_BY_EQUAL_INITIAL_WINDOW_CAPITAL_MINUS_ONE",
    aggregation: "GEOMETRIC_COMPOUND_OF_DISJOINT_COVERED_OOS_WINDOWS",
    externalCashFlows: "REJECTED_UNSUPPORTED_BY_SCHEMA_V2",
    observationPolicy: "VALID_CANDLE_CLOSES_ONLY; NO_TRADE_IS_VALID; MISSING_OR_DUPLICATE_FAIL_CLOSED",
    inferenceUse: "DESCRIPTIVE_ONLY; HAC_STATISTICS_ARE_NOT_PROMOTION_OR_SIGNIFICANCE_GATES",
    mdePowerFutility: "UNAVAILABLE_UNLESS_TIME_AND_MARKET_DEPENDENCE_ARE_JUSTIFIED",
    scope: "SIMULATED_RESEARCH_ACCOUNT; NOT_ACTUAL_ACCOUNT_PERFORMANCE"
  });
  assert.equal(result.windowPlan.capitalAllocationPolicy, "EQUAL_INITIAL_CAPITAL_PER_MARKET_AT_EACH_OOS_WINDOW_START");
  assert.equal(result.benchmarks.equalWeightBuyAndHold.contractId, "EQUAL_WEIGHT_BUY_AND_HOLD_WINDOW_V2");
  assert.equal(result.searchAdjustment.familywise.currentDeclaredLookCount, request.parameterGrid.length * request.markets.length);
  assert.deepEqual(replay.hashes, result.hashes);
  assert.equal(Number.isFinite(result.aggregate.riskMetrics.sharpeRatio) || result.aggregate.riskMetrics.sharpeRatio === null, true);
  assert.equal(Number.isFinite(result.aggregate.aggregateMaxDrawdown), true);
  assert.equal(Number.isFinite(result.aggregate.tradeMetrics.totalTradingCost), true);
  assert.ok(Math.abs(result.benchmarks.equalWeightBuyAndHold.vsSelected
    - (result.aggregate.compoundedOosReturn - result.benchmarks.equalWeightBuyAndHold.compoundedReturn)) < 1e-12);

  for (const window of result.windows) {
    const marketWindows = result.markets.map((entry) => entry.result.windows[window.index]);
    assert.ok(marketWindows.every((marketWindow) => marketWindow.test.summary.initialEquity === 5_000));
    const expectedStrategyReturn = marketWindows.reduce((sum, marketWindow) => sum + marketWindow.test.summary.totalReturn, 0) / 2;
    const expectedBenchmarkReturn = marketWindows.reduce((sum, marketWindow) => sum + marketWindow.test.summary.benchmarkReturn, 0) / 2;
    assert.ok(Math.abs(window.test.summary.totalReturn - expectedStrategyReturn) < 1e-12);
    assert.ok(Math.abs(window.test.summary.benchmarkReturn - expectedBenchmarkReturn) < 1e-12);
  }
  const verification = verifyWalkForwardResult(request, result);
  assert.equal(verification.status, "PASS", JSON.stringify(verification.errors));

  const ledgerTrial = buildWalkForwardLedgerTrial(request, { result, verification: { status: "PASS", errors: [] } });
  assert.equal(ledgerTrial.parameters.familywiseLookCount, request.parameterGrid.length * request.markets.length);
  assert.equal(ledgerTrial.parameters.candidateGridSha256, canonicalHash({ marketIds: request.markets.map((entry) => entry.market), parameterGrid: request.parameterGrid }));

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "walk-forward-multi-ledger-"));
  const ledger = path.join(directory, "results.jsonl");
  try {
    const row = appendWalkForwardResult(ledger, request, { result, verification }, "2026-12-08T12:00:00Z", { trials: 0, tip: ZERO_HASH });
    assert.equal(row.parameters.familywiseLookCount, request.parameterGrid.length * request.markets.length);
    assert.equal(verifyWalkForwardResultLedger(ledger, { trials: 1, tip: row.hash }).valid, true);
    const verifiedCounts = countVerifiedFamilywiseLooks(ledger, { trials: 1, tip: row.hash });
    assert.equal(verifiedCounts.priorDeclaredLookCount, request.parameterGrid.length * request.markets.length);
    const nextResult = runWalkForwardRequest(request, verifiedCounts);
    assert.equal(nextResult.searchAdjustment.priorLookCountSource, "CALLER_SELECTED_HASH_CHAIN_CONSISTENT_SNAPSHOT");
    assert.equal(nextResult.searchAdjustment.familywise.cumulativeDeclaredLookCount, request.parameterGrid.length * request.markets.length * 2);
    assert.equal(verifyWalkForwardResult(request, nextResult, verifiedCounts).status, "PASS");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("schema v2 carries the narrowly fixed SMA 5/20 mode through child verification and look ledger", () => {
  const request = multiMarketRequest();
  request.candidateMode = "FIXED_SMA_5_20";
  request.parameterGrid = [{ shortWindow: 5, longWindow: 20 }];
  const result = runWalkForwardRequest(request);

  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  assert.equal(result.candidateMode, "FIXED_SMA_5_20");
  assert.equal(result.searchAdjustment.familywise.currentDeclaredLookCount, request.markets.length);
  assert.equal(result.aggregate.lookAccounting.perMarketCandidateCount, 1);
  assert.equal(result.aggregate.lookAccounting.fixedParameterBenchmarkEvaluations, 0);
  assert.ok(result.markets.every((market) => market.result.candidateMode === "FIXED_SMA_5_20"));
  assert.equal(verifyWalkForwardResult(request, result).status, "PASS");

  const ledgerTrial = buildWalkForwardLedgerTrial(request, { result, verification: { status: "PASS", errors: [] } });
  assert.equal(ledgerTrial.parameters.familywiseLookCount, request.markets.length);
  assert.equal(ledgerTrial.parameters.candidateMode, "FIXED_SMA_5_20");
  assert.equal(ledgerTrial.parameters.candidateGridSha256, canonicalHash({
    marketIds: request.markets.map((entry) => entry.market),
    parameterGrid: request.parameterGrid
  }));

  const invalid = structuredClone(request);
  invalid.parameterGrid = [{ shortWindow: 3, longWindow: 12 }];
  let reservations = 0;
  const rejected = runWalkForwardRequest(invalid, { onSearchStart: () => { reservations += 1; } });
  assert.equal(rejected.status, "FAIL");
  assert.equal(reservations, 0, "invalid fixed-mode requests fail before ledger look reservation");
});

test("schema v2 rejects unsorted or timestamp-misaligned market inputs", () => {
  const unsorted = multiMarketRequest();
  unsorted.markets.reverse();
  assert.equal(runWalkForwardRequest(unsorted).status, "FAIL");

  const misaligned = multiMarketRequest();
  misaligned.markets[1].candles[12].openTime += 60_000;
  assert.ok(runWalkForwardRequest(misaligned).failures.some((failure) => failure.includes("timestamp-aligned")));

  let invalidSearchStartCalls = 0;
  runWalkForwardRequest(misaligned, { onSearchStart: () => { invalidSearchStartCalls += 1; } });
  assert.equal(invalidSearchStartCalls, 0, "an invalid multi-market request does not reserve family-wise looks");

  const missing = multiMarketRequest();
  missing.markets[1].candles.pop();
  assert.ok(runWalkForwardRequest(missing).failures.some((failure) => failure.includes("same candle count")));

  const mismatchedQuote = multiMarketRequest();
  mismatchedQuote.markets[1].quoteCurrency = "USDT";
  assert.ok(runWalkForwardRequest(mismatchedQuote).failures.some((failure) => failure.includes("same quote currency")));

  const missingQuote = multiMarketRequest();
  delete missingQuote.markets[0].quoteCurrency;
  assert.ok(runWalkForwardRequest(missingQuote).failures.some((failure) => failure.includes("quoteCurrency")));
});

test("schema v2 rejects external cash flows instead of ignoring or counting them as return", () => {
  for (const locateFlow of [
    (request) => { request.externalCashFlows = []; },
    (request) => { request.markets[0].cashFlows = []; }
  ]) {
    const request = multiMarketRequest();
    locateFlow(request);
    let reservations = 0;
    const result = runMultiMarketWalkForwardRequest(request, { onSearchStart: () => { reservations += 1; } }, () => {
      throw new Error("cash-flow request must fail before evaluating a market");
    });
    assert.equal(result.status, "FAIL");
    assert.ok(result.failures.some((failure) => failure.includes("external cash flows are unsupported")));
    assert.equal(reservations, 0, "unsupported flows fail before reserving a research look");
  }

  const request = multiMarketRequest();
  const flowRequest = structuredClone(request);
  flowRequest.markets[1].externalCashFlows = [{ closeTime: 60_000, amount: 1_000 }];
  const verification = verifyMultiMarketWalkForwardResult(
    flowRequest,
    null,
    { repositoryRoot: path.resolve(__dirname, "..") },
    () => ({ status: "PASS", errors: [] })
  );
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((message) => message.includes("external cash flows are unsupported")));
});

test("schema v2 records the common quote unit and discloses unequal strategy exposure", () => {
  const request = multiMarketRequest();
  const result = runWalkForwardRequest(request);

  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  assert.equal(result.dataset.quoteCurrency, "KRW");
  assert.equal(result.windowPlan.quoteCurrency, "KRW");
  assert.equal(result.dataset.currencyPolicy, "SAME_CALLER_DECLARED_QUOTE_CURRENCY; NO_FX_CONVERSION");
  assert.equal(result.windowPlan.positionSizingPolicy, "EQUAL_INITIAL_CAPITAL; STRATEGY_ORDER_QUANTITY_NOT_NORMALIZED_BY_MARKET");

  const altered = structuredClone(result);
  altered.dataset.quoteCurrency = "USD";
  altered.hashes.datasetContentSha256 = canonicalHash(altered.dataset.markets);
  assert.equal(verifyWalkForwardResult(request, altered).status, "FAIL");
});

test("independent verifier rejects mixed quote currencies in the request", () => {
  const request = multiMarketRequest();
  const result = runWalkForwardRequest(request);
  const mixedCurrencyRequest = structuredClone(request);
  mixedCurrencyRequest.markets[1].quoteCurrency = "USDT";

  const verification = verifyMultiMarketWalkForwardResult(
    mixedCurrencyRequest,
    result,
    { repositoryRoot: path.resolve(__dirname, "..") },
    () => ({ status: "PASS", errors: [] })
  );
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((message) => message.includes("same quote currency")));
});

test("runner fails closed when a child reports PASS with a non-PASS window", () => {
  const request = multiMarketRequest();
  const repositoryRoot = path.resolve(__dirname, "..");
  const result = runMultiMarketWalkForwardRequest(request, { repositoryRoot }, (childRequest, options) => {
    const child = runWalkForwardRequest(childRequest, options);
    child.windows[0].status = "FAIL";
    return child;
  });

  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((failure) => failure.includes("child window 0 status is not PASS")));
});

test("multi-market verifier rejects a non-PASS child window after its result hash is resealed", () => {
  const request = multiMarketRequest();
  const result = runWalkForwardRequest(request);
  const altered = structuredClone(result);
  altered.markets[0].result.windows[0].status = "FAIL";
  altered.hashes.marketResultsSha256 = canonicalHash(altered.markets);

  const verification = verifyMultiMarketWalkForwardResult(
    request,
    altered,
    { repositoryRoot: path.resolve(__dirname, "..") },
    () => ({ status: "PASS", errors: [] })
  );
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((message) => message.includes("child windows must all be PASS")));
});

test("runner returns a named failure when a child omits an OOS candidate return", () => {
  const request = multiMarketRequest();
  const repositoryRoot = path.resolve(__dirname, "..");
  const missingCandidate = request.parameterGrid[0];
  const candidateId = `${missingCandidate.shortWindow}/${missingCandidate.longWindow}`;
  const result = runMultiMarketWalkForwardRequest(request, { repositoryRoot }, (childRequest, options) => {
    const child = runWalkForwardRequest(childRequest, options);
    child.windows[0].oosCandidateEvaluations = child.windows[0].oosCandidateEvaluations
      .filter((row) => row.candidateId !== candidateId);
    return child;
  });

  assert.equal(result.status, "FAIL");
  assert.ok(result.failures.some((failure) => failure.includes(`missing OOS candidate return for ${request.markets[0].market}::${candidateId}`)));
});

test("equal-weight basket marks to market with the same terminal convention as each strategy", () => {
  const request = multiMarketRequest();
  for (const entry of request.markets) {
    entry.candles = entry.candles.map((point) => ({ ...point, open: 100, high: 101, low: 99, close: 100 }));
  }
  const result = runWalkForwardRequest(request);
  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  const initialCashPerMarket = request.execution.initialCash / request.markets.length;
  const buyPrice = 100 * (1 + 10 / 10_000);
  const quantity = initialCashPerMarket / (buyPrice * (1 + request.execution.feeRate));
  const expectedMarkToMarketReturn = quantity * 100 / initialCashPerMarket - 1;
  assert.ok(Math.abs(result.windows[0].test.summary.benchmarkReturn - expectedMarkToMarketReturn) < 1e-12);
  assert.equal(result.benchmarks.equalWeightBuyAndHold.holdingPolicy, "BUY_AT_FIRST_TEST_OBSERVATION_AND_MARK_TO_MARKET_AT_FINAL_TEST_OBSERVATION");
  assert.equal(result.benchmarks.equalWeightBuyAndHold.costPolicy, "BACKTEST_ENGINE_ENTRY_COSTS_ONLY; NO_TERMINAL_SELL_IS_EXECUTED");
});

test("schema v2 reports net R-multiple as unavailable without a declared initial risk unit", () => {
  const request = multiMarketRequest();
  const result = runWalkForwardRequest(request);
  const unavailable = { status: "UNAVAILABLE", value: null, reason: "INITIAL_RISK_UNIT_NOT_DECLARED" };

  assert.equal(result.status, "PASS", JSON.stringify(result.failures));
  assert.deepEqual(result.aggregate.tradeMetrics.netRMultiple, unavailable);
  for (const window of result.windows) {
    assert.deepEqual(window.test.summary.tradeMetrics.netRMultiple, unavailable);
  }
  assert.equal(verifyWalkForwardResult(request, result).status, "PASS");

  const alteredAggregate = structuredClone(result);
  alteredAggregate.aggregate.tradeMetrics.netRMultiple = { status: "AVAILABLE", value: 1, reason: null };
  alteredAggregate.hashes.aggregateResultSha256 = canonicalHash(alteredAggregate.aggregate);
  const aggregateCheck = verifyWalkForwardResult(request, alteredAggregate);
  assert.equal(aggregateCheck.status, "FAIL");
  assert.ok(aggregateCheck.errors.some((message) => message.includes("portfolio aggregate metrics do not match independent recomputation")));

  const alteredWindow = structuredClone(result);
  alteredWindow.windows[0].test.summary.tradeMetrics.netRMultiple.value = 1;
  alteredWindow.windows[0].hashes.testSummarySha256 = canonicalHash(alteredWindow.windows[0].test.summary);
  const windowCheck = verifyWalkForwardResult(request, alteredWindow);
  assert.equal(windowCheck.status, "FAIL");
  assert.ok(windowCheck.errors.some((message) => message.includes("portfolio window 0 test summary mismatch")));
});

test("schema v2 verifier detects altered equal-weight results and portfolio curves", () => {
  const request = multiMarketRequest();
  const original = runWalkForwardRequest(request);
  const verification = verifyWalkForwardResult(request, original);
  assert.equal(verification.status, "PASS", JSON.stringify(verification.errors));

  const alteredBaseline = structuredClone(original);
  alteredBaseline.benchmarks.equalWeightBuyAndHold.compoundedReturn += 0.01;
  alteredBaseline.hashes.benchmarksSha256 = canonicalHash(alteredBaseline.benchmarks);
  assert.equal(verifyWalkForwardResult(request, alteredBaseline).status, "FAIL");

  const alteredCurve = structuredClone(original);
  alteredCurve.windows[0].test.equityCurve[4].equity += 5;
  alteredCurve.windows[0].hashes.testEquityCurveSha256 = canonicalHash(alteredCurve.windows[0].test.equityCurve);
  alteredCurve.hashes.marketResultsSha256 = canonicalHash(alteredCurve.markets);
  assert.equal(verifyWalkForwardResult(request, alteredCurve).status, "FAIL");
});

test("schema v2 verifier rejects an altered account-return basis", () => {
  const request = multiMarketRequest();
  const original = runWalkForwardRequest(request);
  const altered = structuredClone(original);
  altered.windowPlan.accountReturnContract.externalCashFlows = "IGNORED";
  const verification = verifyWalkForwardResult(request, altered);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((message) => message.includes("window plan")));

  const alteredLiquidation = structuredClone(original);
  alteredLiquidation.windowPlan.accountReturnContract.terminalLiquidation = "INCLUDED";
  assert.equal(verifyWalkForwardResult(request, alteredLiquidation).status, "FAIL");

  const alteredHacStatistic = structuredClone(original);
  alteredHacStatistic.aggregate.riskMetrics.meanReturnInterval95Hac.tStatistic += 1;
  alteredHacStatistic.hashes.aggregateResultSha256 = canonicalHash(alteredHacStatistic.aggregate);
  const hacVerification = verifyWalkForwardResult(request, alteredHacStatistic);
  assert.equal(hacVerification.status, "FAIL");
  assert.ok(hacVerification.errors.some((message) => message.includes("portfolio aggregate metrics do not match independent recomputation")));
});
