const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildPersonalPaperOperationsSnapshot,
  validatePersonalPaperOperationsSnapshot,
  MAX_PERSONAL_PAPER_OPERATIONS_RESPONSE_BYTES
} = require("../dist/packages/contracts/src/personalPaperOperations.js");
const { handlePersonalPaperOperationsHttp } = require("../dist/apps/cloud/src/personalPaperOperationsHttp.js");
const {
  buildPersonalPaperOperationsEnvelope,
  validatePersonalPaperOperationsEnvelope
} = require("../dist/apps/desktop/src/paper/personalPaperOperationsAdapter.js");
const {
  loadPersonalPaperOperations,
  unavailableDashboardCredentialProvider
} = require("../dist/apps/mobile/src/personalPaperOperationsClient.js");
const {
  clearConfiguredPaperEndpoint,
  markPaperConnectionVerified,
  setConfiguredPaperEndpoint
} = require("../dist/apps/mobile/src/paperConnectionSession.js");

const LOOPBACK_ENDPOINT = "http://127.0.0.1:41731";

const dashboard = (overrides = {}) => ({
  apiVersion: "1",
  generatedAt: 1_000,
  mode: "PAPER",
  killSwitchActive: false,
  overallHealth: "HEALTHY",
  tradingAllowed: true,
  headline: "PAPER healthy",
  issues: [],
  deployableCapital: 1_000,
  deployedCapital: 500,
  cashCapital: 500,
  reservedCapital: 0,
  spotCapital: 500,
  futuresCapital: 0,
  positions: [],
  decisions: [],
  staleIntelligenceSources: [],
  ...overrides
});

const research = (overrides = {}) => ({
  sessionId: "session-1",
  state: "RUNNING",
  health: "HEALTHY",
  datasetId: "dataset-1",
  champion: { strategyId: "champion", strategyVersion: "1", authority: "PAPER_ONLY" },
  challenger: { strategyId: "challenger", strategyVersion: "2", authority: "ZERO_AUTHORITY" },
  candidateCount: 2,
  experimentCount: 5,
  metrics: {
    experimentCount: 5,
    positiveEvaluationCount: 3,
    negativeEvaluationCount: 2,
    cumulativeNetReturn: 0.1,
    averageNetReturn: 0.02,
    championBetterCount: 2,
    challengerBetterCount: 3,
    equivalentCount: 0,
    inconclusiveCount: 0,
    costAdjustedPerformance: 0.08
  },
  recoveryStatus: "READY",
  liveAuthority: "NONE",
  productionMutationAllowed: false,
  ...overrides
});

const operations = (overrides = {}) => ({
  runtimeState: "READY",
  schedulerRunning: true,
  schedulerMode: "OBSERVE",
  pipelineStage: "MONITORING",
  transport: "ONLINE",
  killSwitchActive: false,
  accountHalted: false,
  pendingWrites: 0,
  lastEventAt: 1_000,
  updatedAt: 1_000,
  ...overrides
});

const snapshot = (overrides = {}) => {
  const optionalData = {};
  for (const key of ["orders", "closedTrades", "positions", "riskSummary", "strategyStats"]) {
    if (Object.prototype.hasOwnProperty.call(overrides, key)) optionalData[key] = overrides[key];
  }
  return buildPersonalPaperOperationsSnapshot({
    dashboard: dashboard(overrides.dashboard),
    research: overrides.research === null ? null : research(overrides.research),
    operations: operations(overrides.operations),
    paperLearning: overrides.paperLearning ?? null,
    ...optionalData
  }, 1_000);
};

test.beforeEach(() => clearConfiguredPaperEndpoint());
test.afterEach(() => clearConfiguredPaperEndpoint());

// React Native Hermes may not expose structuredClone; keep this shared transport contract host-portable.
test("PAPER projection build and validation do not require host structuredClone", () => {
  const originalStructuredClone = globalThis.structuredClone;
  try {
    globalThis.structuredClone = undefined;
    const result = snapshot();
    assert.equal(result.schemaVersion, 1);
    assert.equal(validatePersonalPaperOperationsSnapshot(result, 1_100, 500).schemaVersion, 1);
    assert.ok(Object.isFrozen(result));
    assert.ok(Object.isFrozen(result.dashboard));
  } finally {
    globalThis.structuredClone = originalStructuredClone;
  }
});

test("builds one immutable read-only PAPER operations snapshot", () => {
  const result = snapshot();
  assert.equal(result.schemaVersion, 1);
  assert.equal(result.health, "HEALTHY");
  assert.equal(result.readyForPaperOperations, true);
  assert.equal(result.research.champion.authority, "PAPER_ONLY");
  assert.equal(result.research.challenger.authority, "ZERO_AUTHORITY");
  assert.equal(result.liveAuthority, "NONE");
  assert.equal(result.productionMutationAllowed, false);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.dashboard));
  assert.ok(Object.isFrozen(result.research));
});

test("accepts and serves optional source-backed PAPER history, positions, risk and strategy projections", () => {
  const sample = {
    closedTrades: [{ id: "trade-1", timestamp: 900, symbol: "KRW-BTC", strategy: null, direction: "LONG", entryPrice: 100, exitPrice: 110, quantity: 2, holdingTimeMs: 300_000, pnl: 18, fees: 2, status: "FILLED", rMultiple: null, slippage: null, mae: null, mfe: null, exitEfficiency: null, ruleViolations: [] }],
    positions: [{ symbol: "KRW-ETH", quantity: 1.5, averagePrice: 200, markPrice: 210, unrealizedPnl: 15 }],
    riskSummary: { evaluatedAt: 950, consecutiveLosses: 2 },
    strategyStats: [{ strategyId: "trend-v1", closedTrades: 4, winRate: 0.5, netPnl: 120, maxDrawdown: 0.08 }]
  };
  const value = snapshot(sample);
  const parsed = validatePersonalPaperOperationsSnapshot(value, 1_000, 500);
  assert.deepEqual(parsed.closedTrades, sample.closedTrades);
  assert.deepEqual(parsed.positions, sample.positions);
  assert.deepEqual(parsed.riskSummary, sample.riskSummary);
  assert.deepEqual(parsed.strategyStats, sample.strategyStats);
  assert.equal(parsed.generatedAt, 1_000);
  assert.equal(parsed.liveAuthority, "NONE");
  assert.equal(parsed.productionMutationAllowed, false);

  const verifier = { verify: token => token === "ok" ? { userId: "owner", scopes: ["dashboard:read"] } : undefined };
  const response = handlePersonalPaperOperationsHttp({ method: "GET", headers: { authorization: "Bearer ok" } }, { tokenVerifier: verifier, loadSnapshot: () => value });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body).closedTrades, sample.closedTrades);
  assert.deepEqual(JSON.parse(response.body).positions, sample.positions);
  assert.deepEqual(JSON.parse(response.body).riskSummary, sample.riskSummary);
  assert.deepEqual(JSON.parse(response.body).strategyStats, sample.strategyStats);
});

test("omits unsupported optional data instead of inventing values", () => {
  const value = snapshot();
  for (const key of ["closedTrades", "positions", "riskSummary", "strategyStats"]) assert.equal(Object.hasOwn(value, key), false, key);
});

test("bounds new PAPER projection arrays and rejects malformed financial values", () => {
  const trade = { id: "trade-1", timestamp: 900, symbol: "KRW-BTC", strategy: null, direction: "LONG", entryPrice: 100, exitPrice: 110, quantity: 2, holdingTimeMs: 100, pnl: 18, fees: 2, status: "FILLED" };
  assert.throws(() => snapshot({ closedTrades: Array.from({ length: 201 }, (_, index) => ({ ...trade, id: `trade-${index}` })) }), /oversized/);
  assert.throws(() => snapshot({ positions: Array.from({ length: 51 }, (_, index) => ({ symbol: `KRW-${index}`, quantity: 1, averagePrice: 100, markPrice: 100, unrealizedPnl: 0 })) }), /oversized/);
  assert.throws(() => snapshot({ strategyStats: Array.from({ length: 101 }, (_, index) => ({ strategyId: `strategy-${index}`, closedTrades: 0, winRate: 0, netPnl: 0, maxDrawdown: 0 })) }), /oversized/);
  assert.throws(() => snapshot({ positions: [{ symbol: "KRW-BTC", quantity: -1, averagePrice: 100, markPrice: 100, unrealizedPnl: 0 }] }), /position value/);
  assert.throws(() => snapshot({ riskSummary: { evaluatedAt: 900, consecutiveLosses: -1 } }), /non-negative safe integer/);
  assert.throws(() => snapshot({ strategyStats: [{ strategyId: "trend-v1", closedTrades: 1, winRate: 1.2, netPnl: 1, maxDrawdown: 0 }] }), /ratio/);
});

test("rejects unapproved fields in optional PAPER projections", () => {
  assert.throws(() => snapshot({ closedTrades: [{ id: "trade-1", timestamp: 900, symbol: "KRW-BTC", strategy: null, direction: "LONG", entryPrice: 100, exitPrice: 110, quantity: 2, holdingTimeMs: 100, pnl: 18, fees: 2, status: "FILLED", unexpectedField: "unapproved-value-sentinel" }] }), /unsupported field/);
  assert.throws(() => snapshot({ positions: [{ symbol: "KRW-BTC", quantity: 1, averagePrice: 100, markPrice: 110, unrealizedPnl: 10, accountId: "position-account-secret-sentinel" }] }), /unsupported field/);
  assert.throws(() => snapshot({ riskSummary: { evaluatedAt: 900, consecutiveLosses: 2, credential: "risk-secret-sentinel" } }), /unsupported field/);
  assert.throws(() => snapshot({ strategyStats: [{ strategyId: "trend-v1", closedTrades: 1, winRate: 1, netPnl: 10, maxDrawdown: 0, rawResponse: "strategy-secret-sentinel" }] }), /unsupported field/);
});

test("keeps the existing 1,000-row order history within the bounded response", () => {
  const orders = Array.from({ length: 1_000 }, (_, index) => ({
    id: `order-${index}-${"x".repeat(24)}`, market: "KRW-BTC", side: "BUY", quantity: 1, price: 100_000, fee: 10,
    filledAt: "1970-01-01T00:00:01.000Z", status: "FILLED",
    fills: [{ id: `fill-${index}-${"y".repeat(24)}`, quantity: 1, price: 100_000, filledAt: "1970-01-01T00:00:01.000Z" }]
  }));
  assert.equal(snapshot({ orders }).orders.length, 1_000);
});

test("omits optional projections and trims only the oldest orders when history exceeds the response bound", () => {
  const orders = Array.from({ length: 1_500 }, (_, index) => ({
    id: `550e8400-e29b-41d4-a716-${String(index).padStart(12, "0")}`, market: "KRW-BTC", side: "BUY", quantity: 0.00123456, price: 95_000_000, fee: 58.52,
    filledAt: new Date(Date.UTC(2026, 11, 8, 12, 0, index)).toISOString(), status: "FILLED",
    fills: [0, 1].map((fillIndex) => ({ id: `660e8400-e29b-41d4-a716-${String(index * 2 + fillIndex).padStart(12, "0")}`, quantity: 0.00061728, price: 95_000_000, filledAt: new Date(Date.UTC(2026, 11, 8, 12, 0, index)).toISOString() }))
  }));
  const closedTrades = Array.from({ length: 200 }, (_, index) => ({
    id: `trade-${index}-${"T".repeat(120)}`, timestamp: 900, symbol: `KRW-${"S".repeat(40)}`, strategy: "S".repeat(100), direction: "LONG",
    entryPrice: 100, exitPrice: 110, quantity: 2, holdingTimeMs: 300_000, pnl: 18, fees: 2, status: "FILLED",
    ruleViolations: Array.from({ length: 32 }, () => "X".repeat(80))
  }));
  const value = snapshot({ orders, closedTrades });
  assert.equal(value.closedTrades, undefined, "optional new data is removed before the preexisting history is shortened");
  assert.ok(value.orders.length < orders.length, "old orders are trimmed when the existing projection alone is too large");
  assert.equal(value.orders.at(-1).id, orders.at(-1).id, "the newest order is retained");
  assert.equal(value.orders[0].id, orders[orders.length - value.orders.length].id, "the returned window is the recent suffix");
  assert.ok(Buffer.byteLength(JSON.stringify(value), "utf8") <= MAX_PERSONAL_PAPER_OPERATIONS_RESPONSE_BYTES);
});

test("payload trimming preserves newest source order when equal fill timestamps collide", () => {
  const tiedAt = "2026-12-08T12:00:00.000Z";
  const orders = Array.from({ length: 1_500 }, (_, index) => ({
    id: `tie-${String(index).padStart(4, "0")}-${"x".repeat(70)}`, market: "KRW-BTC", side: "BUY", quantity: 0.00123456, price: 95_000_000, fee: 58.52,
    filledAt: tiedAt, status: "FILLED",
    fills: [0, 1].map((fillIndex) => ({ id: `tie-fill-${String(index * 2 + fillIndex).padStart(4, "0")}-${"y".repeat(70)}`, quantity: 0.00061728, price: 95_000_000, filledAt: tiedAt }))
  }));
  const value = snapshot({ orders });
  assert.ok(value.orders.length < orders.length, "the oversized history is trimmed");
  assert.equal(value.orders[0].id, orders[0].id, "the earliest source row is newest when fill times tie");
  assert.equal(value.orders.at(-1).id, orders[value.orders.length - 1].id, "the retained window is the newest source prefix");
});

test("caps the serialized PAPER operations response at 512 KiB", () => {
  assert.throws(() => snapshot({ dashboard: { headline: "x".repeat(MAX_PERSONAL_PAPER_OPERATIONS_RESPONSE_BYTES) } }), /exceeds 512 KiB/);
});

test("carries bounded canonical PAPER learning evidence without granting authority", () => {
  const result = snapshot({ paperLearning: {
    schemaVersion: 1, mode: "PAPER", readOnly: true, liveAuthority: "NONE", productionMutationAllowed: false,
    runtimeStatus: "RUNNING", generatedAt: 1_000,
    events: [{ id: "cycle-event", cycleId: "cycle-1", mode: "PAPER", stage: "MARKET_DATA", occurredAt: 999, market: "KRW-BTC", status: "PASS", reason: "public ticker" }]
  } });
  assert.equal(result.paperLearning.runtimeStatus, "RUNNING");
  assert.equal(result.paperLearning.events[0].stage, "MARKET_DATA");
  assert.equal(result.liveAuthority, "NONE");
  assert.equal(result.productionMutationAllowed, false);
});

test("fails closed on kill switch and Research fail-closed state", () => {
  assert.equal(snapshot({ dashboard: { killSwitchActive: true } }).health, "FAIL_CLOSED");
  assert.equal(snapshot({ research: { health: "FAIL_CLOSED", recoveryStatus: "FAIL_CLOSED" } }).health, "FAIL_CLOSED");
});

test("Research that is still gathering data or stale never marks PAPER operations degraded, but Research FAIL_CLOSED still fails closed", () => {
  // The learning side is optional: no experiments yet (DEGRADED) or old evidence (STALE) must not turn the PAPER banner amber.
  for (const health of ["DEGRADED", "STALE"]) {
    const result = snapshot({ research: { health, experimentCount: 0, recoveryStatus: "READY" } });
    assert.equal(result.health, "HEALTHY", `research ${health}`);
    assert.equal(result.readyForPaperOperations, true);
  }
  assert.equal(snapshot({ research: { health: "FAIL_CLOSED", recoveryStatus: "READY" } }).health, "FAIL_CLOSED");
  assert.equal(snapshot({ research: { health: "HEALTHY", recoveryStatus: "FAIL_CLOSED" } }).health, "FAIL_CLOSED");
  // PAPER's own signals still degrade it, whatever Research says.
  assert.equal(snapshot({ operations: { transport: "OFFLINE" } }).health, "DEGRADED");
  assert.equal(snapshot({ operations: { pendingWrites: 2 } }).health, "DEGRADED");
  assert.equal(snapshot({ dashboard: { overallHealth: "DEGRADED" } }).health, "DEGRADED");
  assert.equal(snapshot({ operations: { runtimeState: "READY_OFFLINE" } }).health, "DEGRADED");
});

test("missing optional Research does not block fresh PAPER operations or create LIVE authority", () => {
  const result = snapshot({ research: null });
  assert.equal(result.health, "HEALTHY");
  assert.equal(result.readyForPaperOperations, true);
  assert.equal(result.liveAuthority, "NONE");
  assert.equal(result.productionMutationAllowed, false);
});

test("validates freshness and rejects authority tampering", () => {
  const result = snapshot();
  assert.equal(validatePersonalPaperOperationsSnapshot(result, 1_100, 500).schemaVersion, 1);
  assert.throws(() => validatePersonalPaperOperationsSnapshot(result, 1_501, 500), /stale/);
  assert.equal(validatePersonalPaperOperationsSnapshot(result, 750, 500).schemaVersion, 1);
  assert.throws(() => validatePersonalPaperOperationsSnapshot(result, 499, 500), /future/);
  assert.throws(() => validatePersonalPaperOperationsSnapshot({ ...result, liveAuthority: "LIVE" }, 1_100, 500), /authority/);
});

test("rejects a stale dashboard even when a later Risk observation refreshes the snapshot", () => {
  const now = 100_000;
  const staleDashboardValue = buildPersonalPaperOperationsSnapshot({
    dashboard: dashboard({ generatedAt: now - 60_000 }),
    research: null,
    operations: operations(),
    riskSummary: { evaluatedAt: now, consecutiveLosses: 1 }
  }, now);

  assert.equal(staleDashboardValue.generatedAt, now, "the latest canonical Risk observation may timestamp the overall snapshot");
  assert.throws(() => validatePersonalPaperOperationsSnapshot(staleDashboardValue, now, 15_000), /dashboard.*stale/);
});

test("drops a stale optional Risk summary without rejecting a fresh snapshot", () => {
  const now = 2_000_000;
  const cases = [
    { name: "20-second-old live observation", observedAt: now - 20_000, generatedAt: now - 500, validationNow: now },
    { name: "10-minute-old live observation", observedAt: now - 10 * 60_000, generatedAt: now, validationNow: now },
    { name: "cached observation older than generatedAt", observedAt: now - 20_000, generatedAt: now, validationNow: now }
  ];

  for (const staleCase of cases) {
    const source = buildPersonalPaperOperationsSnapshot({
      dashboard: dashboard({ generatedAt: staleCase.generatedAt }),
      research: null,
      operations: operations(),
      riskSummary: { evaluatedAt: staleCase.observedAt, consecutiveLosses: 1 }
    }, staleCase.generatedAt);
    const validated = validatePersonalPaperOperationsSnapshot(source, staleCase.validationNow, 15_000);

    assert.equal(validated.generatedAt, source.generatedAt, staleCase.name);
    assert.equal(validated.dashboard.generatedAt, source.dashboard.generatedAt, staleCase.name);
    assert.equal(Object.hasOwn(validated, "riskSummary"), false, `${staleCase.name}: stale Risk values are omitted`);
    assert.deepEqual(source.riskSummary, { evaluatedAt: staleCase.observedAt, consecutiveLosses: 1 }, `${staleCase.name}: input remains unchanged`);
  }
});

test("drops stale Risk from a cached desktop envelope while keeping the envelope fresh", () => {
  const generatedAt = 100_000;
  const source = buildPersonalPaperOperationsSnapshot({
    dashboard: dashboard({ generatedAt }),
    research: null,
    operations: operations(),
    riskSummary: { evaluatedAt: generatedAt - 20_000, consecutiveLosses: 1 }
  }, generatedAt);
  const envelope = buildPersonalPaperOperationsEnvelope(source, 15_000, generatedAt);
  assert.equal(Object.hasOwn(envelope.snapshot, "riskSummary"), false);

  const cachedSource = {
    ...source,
    riskSummary: { evaluatedAt: generatedAt - 20_000, consecutiveLosses: 1 }
  };
  const cachedEnvelope = { ...envelope, snapshot: cachedSource };
  const validated = validatePersonalPaperOperationsEnvelope(cachedEnvelope, generatedAt);
  assert.equal(validated.snapshot.generatedAt, generatedAt);
  assert.equal(Object.hasOwn(validated.snapshot, "riskSummary"), false);
});

test("authenticated endpoint is GET-only, scope-bound, and read-only", () => {
  const value = snapshot();
  const verifier = { verify: token => token === "ok" ? { userId: "owner", scopes: ["dashboard:read"] } : undefined };
  const loadSnapshot = () => value;
  const request = (method, authorization) => ({ method, headers: authorization ? { authorization } : {} });

  assert.equal(handlePersonalPaperOperationsHttp(request("GET"), { tokenVerifier: verifier, loadSnapshot }).status, 401);
  assert.equal(handlePersonalPaperOperationsHttp(request("POST", "Bearer ok"), { tokenVerifier: verifier, loadSnapshot }).status, 405);
  const forbidden = handlePersonalPaperOperationsHttp(request("GET", "Bearer ok"), {
    tokenVerifier: { verify: () => ({ userId: "owner", scopes: [] }) }, loadSnapshot
  });
  assert.equal(forbidden.status, 403);
  const ok = handlePersonalPaperOperationsHttp(request("GET", "Bearer ok"), { tokenVerifier: verifier, loadSnapshot });
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.body).liveAuthority, "NONE");
});

test("desktop adapter uses the same contract and freezes the view", () => {
  const value = snapshot();
  const envelope = buildPersonalPaperOperationsEnvelope(value, 500, 1_100);
  assert.equal(envelope.authority, "READ_ONLY");
  assert.ok(Object.isFrozen(envelope));
  assert.ok(Object.isFrozen(envelope.snapshot));
  assert.equal(validatePersonalPaperOperationsEnvelope(envelope, 1_200).snapshot.liveAuthority, "NONE");
  assert.throws(() => validatePersonalPaperOperationsEnvelope(envelope, 1_501), /stale/);
});

test("mobile performs no request without a secure credential provider", async () => {
  let calls = 0;
  const result = await loadPersonalPaperOperations({
    baseUrl: LOOPBACK_ENDPOINT,
    credentialProvider: unavailableDashboardCredentialProvider,
    request: async () => { calls += 1; throw new Error("must not call"); }
  });
  assert.equal(result.status, "NOT_CONFIGURED");
  assert.equal(calls, 0);
});

test("mobile reads only the authenticated PAPER operations route after exact endpoint verification", async () => {
  const generatedAt = Date.now();
  const value = { ...snapshot({ dashboard: { generatedAt } }), generatedAt };
  setConfiguredPaperEndpoint(LOOPBACK_ENDPOINT);
  markPaperConnectionVerified(LOOPBACK_ENDPOINT);
  let observedUrl = "";
  let observedAuthorization = "";
  const result = await loadPersonalPaperOperations({
    baseUrl: `${LOOPBACK_ENDPOINT}/`,
    credentialProvider: async () => "secret",
    request: async (url, init) => {
      observedUrl = String(url);
      observedAuthorization = init.headers.authorization;
      return {
        ok: true,
        status: 200,
        redirected: false,
        url: `${LOOPBACK_ENDPOINT}/api/paper-operations`,
        json: async () => value
      };
    }
  });
  assert.equal(result.status, "READY");
  assert.equal(observedUrl, `${LOOPBACK_ENDPOINT}/api/paper-operations`);
  assert.equal(observedAuthorization, "Bearer secret");
  assert.equal(result.snapshot.liveAuthority, "NONE");
});

const heartbeat = (overrides = {}) => ({ startedAt: 500, lastHeartbeatAt: 900, lastMarketEventAt: 900, lastPaperDecisionAt: 900, lastPaperOrderAt: null, lastPaperFillAt: null, eventCount: 10, decisionCount: 953, paperOrderCount: 0, paperFillCount: 0, lastError: null, ...overrides });

test("the research collection progress a real server sends (epoch-millisecond times) survives the contract and reaches the app", () => {
  // The live server reported 18265 candles and times like 1791259039230 (about 1.8e12 ms). Earlier tests used tiny stand-ins (1, 900),
  // which hid that the contract's 100,000,000 count limit rejected every real time and dropped the whole progress object.
  const observedAt = 1_791_259_039_230;
  const progress = { market: "KRW-XRP", candleCount: 18_265, requiredCandles: 15_840, firstCloseMs: observedAt - 18_265 * 60_000, lastCloseMs: observedAt - 39_230, observedAt };
  const built = snapshot({ operations: { heartbeat: heartbeat({ researchCollection: progress }) } });
  assert.deepEqual(JSON.parse(JSON.stringify(built.operations.heartbeat.researchCollection)), progress, "the progress is kept when the snapshot is built");
  const accepted = validatePersonalPaperOperationsSnapshot(JSON.parse(JSON.stringify(built)), 1_100, 500);
  assert.deepEqual(accepted.operations.heartbeat.researchCollection, progress, "and again when the app validates it");
  // Still refused when it is genuinely malformed: bad market, negative or fractional count, a time beyond what a Date can hold, a non-number.
  for (const bad of [
    { ...progress, market: "btc" }, { ...progress, candleCount: -1 }, { ...progress, requiredCandles: 0 }, { ...progress, candleCount: 1.5 },
    { ...progress, observedAt: 9_000_000_000_000_000 }, { ...progress, lastCloseMs: "1791259039230" }, { ...progress, firstCloseMs: -1 }, { ...progress, candleCount: 100_000_001 },
  ]) {
    // The app's validation (not the server's build step) is what drops a malformed display-only value.
    const wire = JSON.parse(JSON.stringify(snapshot({ operations: { heartbeat: heartbeat({ researchCollection: bad }) } })));
    const dropped = validatePersonalPaperOperationsSnapshot(wire, 1_100, 500);
    assert.equal(dropped.operations.heartbeat.researchCollection, undefined, JSON.stringify(bad));
    assert.equal(dropped.schemaVersion, 1, "a malformed display value never rejects the whole snapshot");
  }
});

test("the snapshot a halted server sends is accepted by the app after a JSON round trip: long persistence cause, research state, long error", () => {
  const cause = "paper account persistence failed: PAPER_LEDGER_RECONCILIATION_REQUIRED cash state 4857.12345678 ledger 4900.87654321 KRW-XRP quantity state 12.50000001 ledger 12.4 realized state -95 ledger -94.5 37 fills";
  for (const hb of [
    heartbeat({ lastError: cause }),
    heartbeat({ lastError: cause, researchCollectionState: "DISABLED" }),
    heartbeat({ researchCollectionState: "UNAVAILABLE" }),
    heartbeat({ researchCollectionState: "INVALID", lastError: "paper account persistence failed" }),
    heartbeat({ researchCollection: { market: "KRW-XRP", candleCount: 120, requiredCandles: 15840, firstCloseMs: 1, lastCloseMs: 900, observedAt: 900 } }),
  ]) {
    const built = snapshot({ operations: { runtimeState: "HALTED", accountHalted: true, runtimeHaltReasons: [], heartbeat: hb } });
    const wire = JSON.parse(JSON.stringify(built));
    const accepted = validatePersonalPaperOperationsSnapshot(wire, 1_100, 500);
    assert.equal(accepted.schemaVersion, 1);
    assert.equal(accepted.operations.heartbeat.lastError, hb.lastError ?? null);
  }
});
