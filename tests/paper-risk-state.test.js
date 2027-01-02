const test = require("node:test");
const assert = require("node:assert/strict");
const {
  computeConsecutiveLossCount,
  computeDailyNotional,
  computeOrderRateState,
  parsePaperOrderTimestamp,
  tradingDayOf,
} = require("../dist/packages/core/src/paperRiskState.js");

const NOW = Date.parse("2026-09-04T00:00:10.000Z");
const iso = (ms) => new Date(ms).toISOString();
const order = (overrides = {}) => ({
  filledAt: iso(NOW - 500),
  side: "BUY",
  quantity: 1,
  price: 100,
  ...overrides,
});

test("burst counters count recent orders within windows", () => {
  const state = computeOrderRateState(
    [order({ filledAt: iso(NOW - 500) }), order({ filledAt: iso(NOW - 30_000), side: "SELL" }), order({ filledAt: iso(NOW - 120_000) })],
    NOW,
    "BUY"
  );
  assert.equal(state.ordersInLastSecond, 1);
  assert.equal(state.ordersInLastMinute, 2);
  assert.equal(state.sameSideStreak, 1);
});

test("corrupt timestamps fail closed instead of evading burst limits", () => {
  assert.throws(() => computeOrderRateState([order({ filledAt: "not-a-date" })], NOW, "BUY"), /INVALID_ORDER_TIMESTAMP/);
  assert.throws(() => computeOrderRateState([order({ filledAt: "" })], NOW, "BUY"), /INVALID_ORDER_TIMESTAMP/);
  assert.throws(() => computeDailyNotional([order({ filledAt: "garbage" })], "2026-09-04"), /INVALID_ORDER_TIMESTAMP/);
  assert.throws(() => tradingDayOf("garbage"), /INVALID_ORDER_TIMESTAMP/);
  assert.throws(() => tradingDayOf("2026-12-28T15:30:00"), /INVALID_ORDER_TIMESTAMP/, "a timestamp without a timezone is ambiguous");
  assert.throws(() => computeOrderRateState([order({ filledAt: "2026-12-28T15:30:00" })], NOW, "BUY"), /INVALID_ORDER_TIMESTAMP/);
});

test("invalid calendar dates and out-of-range offsets cannot roll into another risk day", () => {
  for (const filledAt of [
    "2026-02-30T15:30:00Z",
    "2025-02-29T00:00:00+09:00",
    "2026-04-31T00:00:00Z",
    "2026-01-01T24:00:00Z",
    "2026-01-01T12:00:00+14:01",
    "2026-01-01T12:00:00-14:01",
    "2026-01-01T12:00:00+15:00",
    "2026-01-01T12:00:00-15:00",
    "2026-01-01T12:00:00+24:00"
  ]) {
    assert.throws(() => tradingDayOf(filledAt), /INVALID_ORDER_TIMESTAMP/, filledAt);
    assert.throws(() => computeDailyNotional([order({ filledAt })], "2026-03-02"), /INVALID_ORDER_TIMESTAMP/, filledAt);
  }
  assert.equal(tradingDayOf("2024-02-29T23:30:00-03:00"), "2024-03-01");
});

test("maximum ±14:00 offsets preserve their UTC day for restored fills", () => {
  const utc = "2026-12-28T15:30:00.000Z";
  const fills = ["2026-12-29T05:30:00+14:00", "2026-12-28T01:30:00-14:00"];
  for (const filledAt of fills) {
    assert.equal(parsePaperOrderTimestamp(filledAt), Date.parse(utc));
    assert.equal(tradingDayOf(filledAt), "2026-12-28");
  }
  const notional = computeDailyNotional(
    fills.map((filledAt) => order({ filledAt, side: "BUY", quantity: 1, price: 100 })),
    "2026-12-28"
  );
  assert.equal(notional.dailyBuyNotional, 200);
});

test("unknown negative-zero offsets fail closed instead of being treated as UTC", () => {
  for (const filledAt of ["2026-12-28T15:30:00-00:00", "2026-12-28T15:30:00-0000"]) {
    assert.throws(() => tradingDayOf(filledAt), /INVALID_ORDER_TIMESTAMP/);
    assert.throws(() => computeOrderRateState([order({ filledAt })], NOW, "BUY"), /INVALID_ORDER_TIMESTAMP/);
    assert.throws(() => computeDailyNotional([order({ filledAt })], "2026-12-28"), /INVALID_ORDER_TIMESTAMP/);
  }
  assert.equal(tradingDayOf("2026-12-28T15:30:00+00:00"), "2026-12-28");
});

test("sub-millisecond timestamp precision fails closed instead of collapsing distinct instants", () => {
  const fills = ["2026-12-28T15:30:00.1234Z", "2026-12-28T15:30:00.1239Z"];
  assert.equal(Date.parse(fills[0]), Date.parse(fills[1]), "Date.parse loses their sub-millisecond ordering");
  for (const filledAt of fills) {
    assert.throws(() => parsePaperOrderTimestamp(filledAt), /INVALID_ORDER_TIMESTAMP/);
    assert.throws(() => tradingDayOf(filledAt), /INVALID_ORDER_TIMESTAMP/);
    assert.throws(() => computeOrderRateState([order({ filledAt })], NOW, "BUY"), /INVALID_ORDER_TIMESTAMP/);
    assert.throws(() => computeDailyNotional([order({ filledAt })], "2026-12-28"), /INVALID_ORDER_TIMESTAMP/);
  }
  for (const filledAt of ["2026-12-28T15:30:00.1Z", "2026-12-28T15:30:00.12Z", "2026-12-28T15:30:00.123Z"]) {
    assert.equal(parsePaperOrderTimestamp(filledAt), Date.parse(filledAt));
  }
});

test("future timestamps count as recent (conservative) rather than ignored", () => {
  const state = computeOrderRateState([order({ filledAt: iso(NOW + 60_000) })], NOW, "BUY");
  assert.equal(state.ordersInLastSecond, 1);
  assert.equal(state.ordersInLastMinute, 1);
});

test("daily notionals bucket by trading day", () => {
  const result = computeDailyNotional(
    [
      order({ filledAt: "2026-09-04T01:00:00.000Z", side: "BUY", quantity: 2, price: 100 }),
      order({ filledAt: "2026-09-04T02:00:00.000Z", side: "SELL", quantity: 1, price: 100 }),
      order({ filledAt: "2026-09-03T23:00:00.000Z", side: "BUY", quantity: 9, price: 100 }),
    ],
    "2026-09-04"
  );
  assert.equal(result.dailyBuyNotional, 200);
  assert.equal(result.dailySellNotional, 100);
});

test("daily notional uses the UTC day for equivalent timestamp offsets", () => {
  const utc = "2026-12-28T15:30:00.000Z";
  const offset = "2026-12-29T00:30:00+09:00";
  assert.equal(Date.parse(utc), Date.parse(offset));
  assert.equal(tradingDayOf(offset), tradingDayOf(utc));
  assert.equal(tradingDayOf("2026-12-28T23:30:00-03:00"), "2026-12-29");
  assert.deepEqual(computeDailyNotional([order({ filledAt: offset })], "2026-12-28"), {
    dailyBuyNotional: 100,
    dailySellNotional: 0,
  });
});

test("restored broker orders with equivalent offsets remain in the UTC daily notional", () => {
  const { PaperBroker } = require("../dist/packages/core/src/paperBroker.js");
  const broker = new PaperBroker(10_000, "KRW-BTC", 0.0005);
  broker.execute("BUY", 1, 100, new Date("2026-12-28T15:30:00Z"));
  const state = structuredClone(broker.exportState());
  state.orders[0].filledAt = "2026-12-29T00:30:00+09:00";
  const restored = new PaperBroker(10_000, "KRW-BTC", 0.0005, {}, state);
  assert.equal(computeDailyNotional(restored.exportState().orders, "2026-12-28").dailyBuyNotional, 100);
});

test("Cloud and Desktop PAPER risk gates apply the daily cap to a restored offset timestamp", (t) => {
  const { PaperBroker } = require("../dist/packages/core/src/paperBroker.js");
  const { createSessionPeakEquityTracker } = require("../dist/packages/core/src/paperRiskState.js");
  const now = Date.parse("2026-12-28T15:31:00Z");
  t.mock.method(Date, "now", () => now);
  const broker = new PaperBroker(1_000_000, "KRW-BTC", 0);
  broker.execute("BUY", 4, 100, new Date("2026-12-28T15:30:00Z"));
  const saved = structuredClone(broker.exportState());
  saved.orders[0].filledAt = "2026-12-29T00:30:00+09:00";
  const restored = new PaperBroker(1_000_000, "KRW-BTC", 0, {}, saved);
  const passed = { status: "PASS", method: "test", evidence: [], blockers: [] };
  for (const modulePath of ["../dist/apps/desktop/src/paper/paperOperationalPreflight.js", "../dist/apps/cloud/src/paperOperationalPreflight.js"]) {
    const { createOperationalPaperRiskGate } = require(modulePath);
    const gate = createOperationalPaperRiskGate({
    getState: () => ({ deployment: passed, reconciliation: passed, riskGate: passed }),
    getBroker: () => restored,
    getMarket: () => ({ symbol: "KRW-BTC", price: 100, status: "HEALTHY" }),
    getControl: () => ({ killSwitchActive: false, openP0: false }),
    identity: { strategyFingerprint: "s", configFingerprint: "c", runtimeFingerprint: "r", riskPolicyFingerprint: "p", seenSignalIds: new Set(), seenCommandIds: new Set(), seenClientOrderIds: new Set() },
    limits: { maxOrderNotional: 1_000_000, maxPositionNotional: 1_000_000, maxOpenOrders: 1_000, maxOrdersPerSecond: 1_000, maxOrdersPerMinute: 1_000, maxSameSideStreak: 1_000, maxSymbolExposureNotional: 1_000_000, maxPortfolioExposureNotional: 1_000_000, maxDailyBuyNotional: 450, maxDailySellNotional: 1_000_000, maxDailyLoss: 1_000_000, maxConsecutiveLosses: 1_000, maxSessionDrawdownRatio: 1, maxPriceDeviationRatio: 1 },
    fingerprints: { strategy: "s", config: "c", runtime: "r", riskPolicy: "p" },
    sourceCommitSha: "a".repeat(40),
    sessionPeakEquity: createSessionPeakEquityTracker(1_000_000),
    });
    const result = gate.evaluate({ path: "MANUAL", side: "BUY", quantity: 1, price: 100 });
    assert.ok(result.reasonCodes.includes("MAX_DAILY_BUY_NOTIONAL"), modulePath);
  }
});

test("consecutive losses count only the trailing losing run", () => {
  const ledger = [
    { side: "SELL", realizedPnlAfter: 10 },
    { side: "SELL", realizedPnlAfter: 5 },
    { side: "SELL", realizedPnlAfter: 8 },
  ];
  assert.equal(computeConsecutiveLossCount(ledger), 0);
  const losing = [
    { side: "SELL", realizedPnlAfter: 10 },
    { side: "SELL", realizedPnlAfter: 7 },
    { side: "SELL", realizedPnlAfter: 3 },
  ];
  assert.equal(computeConsecutiveLossCount(losing), 2);
});

test("Cloud and Desktop PAPER risk gates halt with an actionable reason for timezone-less restored fills", (t) => {
  const { PaperBroker } = require("../dist/packages/core/src/paperBroker.js");
  const { createSessionPeakEquityTracker } = require("../dist/packages/core/src/paperRiskState.js");
  const now = Date.parse("2026-12-28T15:31:00Z");
  t.mock.method(Date, "now", () => now);
  const broker = new PaperBroker(1_000_000, "KRW-BTC", 0);
  broker.execute("BUY", 1, 100, new Date("2026-12-28T15:30:00Z"));
  const saved = structuredClone(broker.exportState());
  saved.orders[0].filledAt = "2026-12-28T15:30:00";
  const restored = new PaperBroker(1_000_000, "KRW-BTC", 0, {}, saved);
  const passed = { status: "PASS", method: "test", evidence: [], blockers: [] };

  for (const modulePath of [
    "../dist/apps/desktop/src/paper/paperOperationalPreflight.js",
    "../dist/apps/cloud/src/paperOperationalPreflight.js"
  ]) {
    const module = require(modulePath);
    for (const factoryName of ["createOperationalPaperRiskGate", "createCanonicalOperationalPaperRiskGate"]) {
      const gate = module[factoryName]({
        getState: () => ({ deployment: passed, reconciliation: passed, riskGate: passed }),
        getBroker: () => restored,
        getMarket: () => ({ symbol: "KRW-BTC", price: 100, status: "HEALTHY" }),
        getControl: () => ({ killSwitchActive: false, openP0: false }),
        identity: { strategyFingerprint: "s", configFingerprint: "c", runtimeFingerprint: "r", riskPolicyFingerprint: "p", seenSignalIds: new Set(), seenCommandIds: new Set(), seenClientOrderIds: new Set() },
        limits: { maxOrderNotional: 1_000_000, maxPositionNotional: 1_000_000, maxOpenOrders: 1_000, maxOrdersPerSecond: 1_000, maxOrdersPerMinute: 1_000, maxSameSideStreak: 1_000, maxSymbolExposureNotional: 1_000_000, maxPortfolioExposureNotional: 1_000_000, maxDailyBuyNotional: 1_000_000, maxDailySellNotional: 1_000_000, maxDailyLoss: 1_000_000, maxConsecutiveLosses: 1_000, maxSessionDrawdownRatio: 1, maxPriceDeviationRatio: 1 },
        fingerprints: { strategy: "s", config: "c", runtime: "r", riskPolicy: "p" },
        sourceCommitSha: "a".repeat(40),
        sessionPeakEquity: createSessionPeakEquityTracker(1_000_000),
        persistence: {},
        accountId: "paper-test",
        policyFingerprint: "p",
        maxDailyLoss: 1_000_000,
        maxOpenOrders: 1_000
      });
      const result = gate.evaluate({ path: "MANUAL", side: "BUY", quantity: 1, price: 100 });
      assert.equal(result.status, "HALT", `${modulePath} ${factoryName}`);
      assert.ok(result.reasonCodes.includes("INVALID_ORDER_TIMESTAMP"), `${modulePath} ${factoryName}`);
      assert.ok(result.reasonCodes.some((reason) => reason.startsWith("PAPER_TIMESTAMP_RECOVERY_GUIDE:")), `${modulePath} ${factoryName}`);
    }
  }
});
