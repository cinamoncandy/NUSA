const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { describePaperOrderReason } = require("../dist/apps/mobile/src/paperOrderReason.js");
const { codePaperDecisionOutcome } = require("../dist/apps/cloud/src/paperDecisionOutcome.js");

test("the no-signal outcome explains that the strategy simply produced no order", () => {
  const reason = describePaperOrderReason("WAIT:NO_ACTIONABLE_PAPER_DECISION");
  assert.equal(reason.category, "WAITING");
  assert.match(reason.text, /신호를 내지 않아 주문하지 않았습니다/);
});

test("exchange-minimum and allocation blocks are execution constraints, risk and P0 blocks are risk blocks", () => {
  for (const code of ["BLOCKED:PAPER_EXECUTION_INTENT_MINIMUM_ORDER_EXCEEDS_CASH", "BLOCKED:PAPER_EXECUTION_INTENT_MINIMUM_ORDER_EXCEEDS_EQUITY_CEILING", "BLOCKED:PAPER_EXECUTION_INTENT_EXECUTABLE_QUOTE_BELOW_MINIMUM", "BLOCKED:PAPER_INVESTMENT_ALLOCATION_EXCEEDED"]) {
    assert.equal(describePaperOrderReason(code).category, "EXECUTION_BLOCKED", code);
  }
  for (const code of ["BLOCKED:OPEN_P0_ALERT", "BLOCKED:P0_STATE_UNVERIFIABLE", "BLOCKED:STRATEGY_APPROVAL_REJECTED", "REJECTED:PAPER_RISK_REJECT:MAX_ORDER_NOTIONAL", "BLOCKED:PAPER_RISK_HALT:KILL_SWITCH_ACTIVE"]) {
    assert.equal(describePaperOrderReason(code).category, "RISK_BLOCKED", code);
  }
  assert.equal(describePaperOrderReason("BLOCKED:PAPER_CANDIDATE_BINDING_REQUIRED").category, "INSUFFICIENT_EVIDENCE");
  assert.equal(describePaperOrderReason("REJECTED:INSUFFICIENT_PAPER_POSITION").category, "EXECUTION_BLOCKED", "an execution rejection is not a risk failure");
  assert.equal(describePaperOrderReason("REJECTED:DECISION_ALLOCATION_IS_ZERO").category, "EXECUTION_BLOCKED");
  const unknownRejection = describePaperOrderReason("REJECTED:SOMETHING_NEW");
  assert.equal(unknownRejection.category, "UNKNOWN", "an unrecognised rejection is neutral, not labelled as risk");
  assert.doesNotMatch(unknownRejection.text, /위험/);
  assert.equal(describePaperOrderReason("FILLED:FILLED").category, "FILLED");
});

test("every OFT evidence code in the merged intent contract has plain Korean text; a blocked sell says the position is unchanged", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "apps", "cloud", "src", "paperExecutionIntent.ts"), "utf8");
  const codes = [...new Set([...source.matchAll(/"(PAPER_EXECUTION_INTENT_OFT_[A-Z_]+)"/g)].map((match) => match[1]))];
  assert.equal(codes.length, 7, "a new or renamed code needs its own text");
  const texts = codes.map((code) => {
    const outcome = codePaperDecisionOutcome({ status: "BLOCKED", reason: code });
    const reason = describePaperOrderReason(outcome);
    assert.equal(reason.category, "INSUFFICIENT_EVIDENCE", code);
    assert.equal(reason.code, `BLOCKED:${code}`);
    assert.match(reason.text, /서버 담당의 확인이 필요합니다/, code);
    assert.doesNotMatch(reason.text, /다시 확인합니다|위험|PAPER_/, code);
    if (code.includes("EXIT")) assert.match(reason.text, /매도하지 않았습니다\. 보유한 모의 수량은 그대로입니다/, code);
    else assert.doesNotMatch(reason.text, /매도/, code);
    return reason.text;
  });
  assert.equal(new Set(texts).size, 7, "each cause reads differently");
  assert.equal(describePaperOrderReason("BLOCKED:PAPER_EXECUTION_INTENT_OFT_SOMETHING_NEW").category, "UNKNOWN");
});

test("an unrecognised code is shown verbatim, and malformed or absent values produce no reason", () => {
  assert.equal(describePaperOrderReason("BLOCKED:SOME_NEW_REASON").text, "직전 판단 결과: BLOCKED:SOME_NEW_REASON");
  for (const value of [null, undefined, "", "hold", "balance is 9,999 KRW", "blocked:lower_case"]) assert.equal(describePaperOrderReason(value), null, String(value));
});

test("every code the cloud can emit is either described or shown verbatim, never dropped", () => {
  for (const result of [{ status: "WAIT", reason: "no actionable paper decision" }, { status: "BLOCKED", reason: "PAPER_INVESTMENT_ALLOCATION_EXCEEDED" }, { status: "REJECTED", reason: "insufficient paper position" }, { status: "REJECTED", reason: "decision allocation is zero" }, { status: "REJECTED", reason: "PAPER_RISK_REJECT:MAX_ORDER_NOTIONAL,FAMILY_EXPOSURE" }, { status: "FILLED" }]) {
    const reason = describePaperOrderReason(codePaperDecisionOutcome(result));
    assert.ok(reason != null && reason.text.length > 0);
  }
});

test("HOME renders the reason from the heartbeat outcome and the contract validates its shape", () => {
  const view = fs.readFileSync(path.join(__dirname, "..", "apps", "mobile", "src", "homeView.tsx"), "utf8");
  assert.match(view, /describePaperOrderReason\(snapshot\?\.operations\.heartbeat\?\.lastPaperDecisionOutcome\)/);
  assert.match(view, /disconnected \|\| readOnlyError != null \|\| sessionRecovering \? null : describePaperOrderReason/, "hidden while disconnected, errored or recovering");
  assert.match(view, /testID="home-no-order-reason"/);
  const contract = fs.readFileSync(path.join(__dirname, "..", "packages", "contracts", "src", "personalPaperOperations.ts"), "utf8");
  assert.match(contract, /lastPaperDecisionOutcome must be a coded STATUS:REASON when present/);
});

test("the operations validator rejects a non-string decision outcome before testing the pattern", () => {
  const { buildPersonalPaperOperationsSnapshot, validatePersonalPaperOperationsSnapshot } = require("../dist/packages/contracts/src/personalPaperOperations.js");
  const heartbeat = (value) => ({ startedAt: 1_000, lastHeartbeatAt: 1_000, lastMarketEventAt: null, lastPaperDecisionAt: null, lastPaperOrderAt: null, lastPaperFillAt: null, eventCount: 0, decisionCount: 0, paperOrderCount: 0, paperFillCount: 0, lastError: null, lastPaperDecisionOutcome: value });
  const dashboard = { apiVersion: "1", generatedAt: 1_000, mode: "PAPER", killSwitchActive: false, overallHealth: "HEALTHY", tradingAllowed: true, headline: "PAPER healthy", issues: [], deployableCapital: 1_000, deployedCapital: 500, cashCapital: 500, reservedCapital: 0, spotCapital: 500, futuresCapital: 0, positions: [], decisions: [], liveAuthority: "NONE", productionMutationAllowed: false };
  const operations = { runtimeState: "READY", schedulerRunning: true, schedulerMode: "OBSERVE", pipelineStage: "MONITORING", transport: "ONLINE", killSwitchActive: false, accountHalted: false, pendingWrites: 0, lastEventAt: 1_000, updatedAt: 1_000 };
  const attempt = (value) => validatePersonalPaperOperationsSnapshot(buildPersonalPaperOperationsSnapshot({ dashboard, research: null, operations: { ...operations, heartbeat: heartbeat(value) }, paperLearning: null }, 1_000), 1_100, 500);
  assert.equal(attempt("WAIT:NO_ACTIONABLE_PAPER_DECISION").operations.heartbeat.lastPaperDecisionOutcome, "WAIT:NO_ACTIONABLE_PAPER_DECISION");
  assert.equal(attempt(null).operations.heartbeat.lastPaperDecisionOutcome, null);
  assert.throws(() => attempt(["WAIT:NO_ACTIONABLE_PAPER_DECISION"]), /lastPaperDecisionOutcome must be a coded/);
  assert.throws(() => attempt({ toString: () => "WAIT:X" }), /lastPaperDecisionOutcome must be a coded/);
  assert.throws(() => attempt("balance is 9,999 KRW"), /lastPaperDecisionOutcome must be a coded/);
});

test("partial-fill WAIT outcomes are fills, not no-order reasons", () => {
  assert.equal(describePaperOrderReason("WAIT:PAPER_STRATEGY_PARTIALLY_FILLED").category, "FILLED");
  assert.equal(describePaperOrderReason("WAIT:PAPER_LIMIT_PARTIALLY_FILLED").category, "FILLED");
  assert.equal(describePaperOrderReason("WAIT:PAPER_STRATEGY_BUDGET_EXHAUSTED").category, "UNKNOWN");
});

test("the OFT execution gate codes get plain Korean text, evidence gaps are not labelled as limits, and a renamed code still shows verbatim", () => {
  const limits = ["EXECUTION_LIMITS_INVALID", "SPREAD_LIMIT", "SLIPPAGE_LIMIT", "LIQUIDITY_INSUFFICIENT"];
  const evidence = ["ORDERBOOK_REQUIRED", "ORDERBOOK_INVALID", "QUOTE_NOT_AFTER_SIGNAL", "LIQUIDITY_UNAVAILABLE"];
  for (const name of limits) {
    const reason = describePaperOrderReason(`BLOCKED:PAPER_SURGE_PULLBACK_${name}`);
    assert.equal(reason.category, "EXECUTION_BLOCKED", name);
    assert.match(reason.text, /주문하지 않았습니다/);
    assert.match(reason.text, /(다음 판단이 실행되면 다시 확인할 수 있습니다|확인이 필요합니다)/, `${name} tells the reader what comes next`);
  }
  for (const name of evidence) {
    const reason = describePaperOrderReason(`BLOCKED:PAPER_SURGE_PULLBACK_${name}`);
    assert.equal(reason.category, "INSUFFICIENT_EVIDENCE", name);
    assert.match(reason.text, /주문하지 않았습니다/);
    assert.match(reason.text, /(다음 판단이 실행되면 다시 확인할 수 있습니다|확인이 필요합니다)/, `${name} tells the reader what comes next`);
  }
  const renamed = describePaperOrderReason("BLOCKED:PAPER_SURGE_PULLBACK_SOMETHING_NEW");
  assert.equal(renamed.category, "UNKNOWN");
  assert.equal(renamed.code, "BLOCKED:PAPER_SURGE_PULLBACK_SOMETHING_NEW", "an unlisted code keeps its original text");
  assert.doesNotMatch(renamed.text, /위험/, "an unknown OFT code is not labelled as a risk result");
});

test("order-book codes the PAPER boundary really raises are explained, and the OFT fallback does not claim the quote was old", () => {
  const { buildPaperObservedExecutionQuote, validatePaperObservedExecutionQuote, validatePaperObservedExecutionDepth } = require("../dist/apps/cloud/src/paperRuntimeExecutionCostEvidence.js");
  const quote = buildPaperObservedExecutionQuote({ market: "KRW-BTC", observedAt: 10_000, totalAskSize: 1, totalBidSize: 1, units: [{ askPrice: 101, bidPrice: 100, askSize: 1, bidSize: 1 }] });
  const { depth: _depth, depthFingerprintSha256: _hash, ...summary } = quote;
  const codeOf = (run) => { try { run(); } catch (error) { return error.code; } return null; };
  assert.equal(codeOf(() => validatePaperObservedExecutionQuote(quote, "KRW-BTC", 15_000)), null, "five seconds old is still accepted");
  const raised = {
    STALE_QUOTE: codeOf(() => validatePaperObservedExecutionQuote(quote, "KRW-BTC", 15_001)),
    FUTURE_QUOTE: codeOf(() => validatePaperObservedExecutionQuote(quote, "KRW-BTC", 9_999)),
    INVALID_ORDERBOOK_QUOTE: codeOf(() => validatePaperObservedExecutionQuote(quote, "KRW-ETH", 10_001)),
    ORDERBOOK_DEPTH_PROVENANCE_REQUIRED: codeOf(() => validatePaperObservedExecutionDepth(summary, "KRW-BTC", 10_001)),
  };
  for (const [expected, code] of Object.entries(raised)) assert.equal(code, expected);
  for (const code of [...Object.keys(raised), "MISSING_BOOK_SIDE", "CROSSED_ORDERBOOK"]) {
    const reason = describePaperOrderReason(`BLOCKED:${code}`);
    assert.equal(reason.category, "INSUFFICIENT_EVIDENCE", code);
    assert.match(reason.text, /주문을 진행하지 않았습니다.*다음 판단이 실행되면 다시 확인할 수 있습니다/, code);
  }
  assert.match(describePaperOrderReason("BLOCKED:STALE_QUOTE").text, /5초/);
  assert.doesNotMatch(describePaperOrderReason("BLOCKED:PAPER_SURGE_PULLBACK_ORDERBOOK_INVALID").text, /오래/, "an old quote is reported as STALE_QUOTE instead");
});

test("no reason promises a new check: the server only returns the code and schedules nothing (independent review P2)", () => {
  const source = require("node:fs").readFileSync("apps/mobile/src/paperOrderReason.ts", "utf8");
  assert.doesNotMatch(source, /다시 확인합니다/);
  const unexpected = describePaperOrderReason("BLOCKED:PAPER_SURGE_PULLBACK_ORDERBOOK_INVALID").text;
  assert.doesNotMatch(unexpected, /새 호가/, "an unexpected error is not said to be solved by a new quote");
  assert.match(unexpected, /확인이 필요합니다/);
});
