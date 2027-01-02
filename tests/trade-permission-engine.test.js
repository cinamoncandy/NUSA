const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluateTradePermission } = require("../dist/apps/cloud/src/tradePermissionEngine.js");

const probability = Object.freeze({
  market: "KRW-BTC",
  outcomeDefinition: "price up over next 15 minutes",
  rawProbability: 0.94,
  calibratedProbability: 0.93,
  confidence: 0.91,
  uncertainty: 0.08,
  abstain: false,
  abstainReasons: Object.freeze([]),
  evidence: Object.freeze([]),
  metrics: Object.freeze({
    sampleSize: 250,
    brierScore: 0.08,
    logLoss: 0.24,
    expectedCalibrationError: 0.03,
    sharpness: 0.18,
    reliability: Object.freeze([])
  }),
  modelVersion: "probability-v1",
  generatedAt: "2026-07-13T05:00:00.000Z"
});

const policy = Object.freeze({
  policyVersion: "trade-permission-v1",
  minimumDataQuality: 0.9,
  maximumAgeMs: 5_000,
  compatibleRegimes: Object.freeze(["TREND_UP", "RANGE"]),
  minimumCalibratedProbability: 0.9,
  minimumNetExpectedValue: 0.002,
  minimumRewardToRisk: 1.5,
  minimumLiquidityScore: 0.75,
  minimumCapacityUsd: 10_000,
  maximumSlippageBps: 8,
  maximumUncertainty: 0.15,
  maximumModelDispersion: 0.05,
  maximumRiskBudgetUsage: 0.8,
  permissionTtlMs: 30_000
});

const input = Object.freeze({
  decisionId: "decision-001",
  strategyId: "intraday-alpha-v1",
  market: "KRW-BTC",
  generatedAt: "2026-07-13T05:00:02.000Z",
  probability,
  dataQuality: 0.98,
  sourceGeneratedAt: "2026-07-13T05:00:01.000Z",
  regime: "TREND_UP",
  netExpectedValue: 0.004,
  expectedReward: 0.018,
  expectedLoss: 0.01,
  liquidityScore: 0.91,
  capacityUsd: 50_000,
  estimatedSlippageBps: 4,
  modelProbabilities: Object.freeze([0.92, 0.94, 0.93]),
  riskBudgetUsage: 0.35,
  killSwitchActive: false,
  governanceApproved: true,
  evidenceReferences: Object.freeze(["market-state:001", "probability:001"])
});

test("permits only when every mandatory gate passes", () => {
  const result = evaluateTradePermission(input, policy);
  assert.equal(result.decision, "PERMIT");
  assert.equal(result.failedGates.length, 0);
  assert.equal(result.passedGates.length, 14);
  assert.equal(result.expiresAt, "2026-07-13T05:00:32.000Z");
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.gates));
});

test("defaults to reject when probability abstains", () => {
  const result = evaluateTradePermission({
    ...input,
    probability: {
      ...probability,
      abstain: true,
      abstainReasons: Object.freeze(["INSUFFICIENT_CALIBRATION_SAMPLES"])
    }
  }, policy);
  assert.equal(result.decision, "REJECT");
  assert.ok(result.failedGates.includes("PROBABILITY"));
});

test("rejects when any safety gate fails", () => {
  const result = evaluateTradePermission({
    ...input,
    killSwitchActive: true,
    governanceApproved: false,
    riskBudgetUsage: 0.95
  }, policy);
  assert.equal(result.decision, "REJECT");
  assert.deepEqual([...result.failedGates].sort(), ["GOVERNANCE", "KILL_SWITCH", "RISK_BUDGET"].sort());
});

test("rejects stale data and excessive model disagreement", () => {
  const result = evaluateTradePermission({
    ...input,
    sourceGeneratedAt: "2026-07-13T04:59:00.000Z",
    modelProbabilities: Object.freeze([0.95, 0.55, 0.91])
  }, policy);
  assert.equal(result.decision, "REJECT");
  assert.ok(result.failedGates.includes("FRESHNESS"));
  assert.ok(result.failedGates.includes("MODEL_AGREEMENT"));
});

test("rejects impossible calendar dates in decision, source and probability timestamps", () => {
  const validTimes = {
    generatedAt: "2026-03-02T05:00:02.000Z",
    sourceGeneratedAt: "2026-03-02T05:00:01.000Z",
    probability: { ...probability, generatedAt: "2026-03-02T05:00:00.000Z" }
  };
  for (const [field, value] of [
    ["generatedAt", "2026-02-30T05:00:02.000Z"],
    ["sourceGeneratedAt", "2026-02-29T05:00:01.000Z"],
    ["probability.generatedAt", "2026-04-31T05:00:00.000Z"]
  ]) {
    const changed = field === "probability.generatedAt"
      ? { ...input, ...validTimes, probability: { ...validTimes.probability, generatedAt: value } }
      : { ...input, ...validTimes, [field]: value };
    assert.throws(() => evaluateTradePermission(changed, policy), /valid ISO timestamp/, field);
  }
});

test("rejects sub-millisecond timestamp precision that Date.parse truncates", () => {
  const generatedAt = "2026-07-13T05:00:02.1234Z";
  const laterSourceAt = "2026-07-13T05:00:02.1239Z";
  assert.equal(Date.parse(generatedAt), Date.parse(laterSourceAt), "Date.parse collapses distinct sub-millisecond instants");

  const validTimes = {
    generatedAt: "2026-07-13T05:00:02.123Z",
    sourceGeneratedAt: "2026-07-13T05:00:02.120Z",
    probability: { ...probability, generatedAt: "2026-07-13T05:00:02.100Z" }
  };
  for (const [field, value] of [
    ["generatedAt", generatedAt],
    ["sourceGeneratedAt", laterSourceAt],
    ["probability.generatedAt", generatedAt]
  ]) {
    const changed = field === "probability.generatedAt"
      ? { ...input, ...validTimes, probability: { ...validTimes.probability, generatedAt: value } }
      : { ...input, ...validTimes, [field]: value };
    assert.throws(() => evaluateTradePermission(changed, policy), /valid ISO timestamp/, field);
  }

  const collapsedFutureSource = {
    ...input,
    generatedAt,
    sourceGeneratedAt: laterSourceAt,
    probability: { ...probability, generatedAt: "2026-07-13T05:00:02.123Z" }
  };
  assert.throws(() => evaluateTradePermission(collapsedFutureSource, policy), /valid ISO timestamp/);
  assert.equal(evaluateTradePermission({ ...input, ...validTimes }, policy).decision, "PERMIT");
});

test("rejects out-of-range wall-clock and unusable UTC-offset components", () => {
  for (const generatedAt of [
    "2026-03-02T24:00:00.000Z",
    "2026-03-02T05:00:02.000+14:01",
    "2026-03-02T05:00:02.000-14:01",
    "2026-03-02T05:00:02.000+15:00",
    "2026-03-02T05:00:02.000-15:00",
    "2026-03-02T05:00:02.000+24:00",
    "2026-03-02T05:00:02.000-00:00"
  ]) {
    assert.throws(() => evaluateTradePermission({ ...input, generatedAt }, policy), /valid ISO timestamp/, generatedAt);
  }
});

test("accepts the maximum ISO UTC offsets with minute precision", () => {
  for (const offset of ["+14:00", "-14:00"]) {
    const result = evaluateTradePermission({
      ...input,
      generatedAt: `2026-07-13T05:00:02.000${offset}`,
      sourceGeneratedAt: `2026-07-13T05:00:01.000${offset}`,
      probability: { ...probability, generatedAt: `2026-07-13T05:00:00.000${offset}` }
    }, policy);
    assert.equal(result.decision, "PERMIT", offset);
    assert.equal(result.expiresAt, offset === "+14:00"
      ? "2026-07-12T15:00:32.000Z"
      : "2026-07-13T19:00:32.000Z");
  }
});

test("accepts valid leap-day ISO timestamps with an explicit UTC offset", () => {
  const result = evaluateTradePermission({
    ...input,
    generatedAt: "2028-02-29T14:00:02.000+09:00",
    sourceGeneratedAt: "2028-02-29T14:00:01.000+09:00",
    probability: { ...probability, generatedAt: "2028-02-29T14:00:00.000+09:00" }
  }, policy);
  assert.equal(result.decision, "PERMIT");
  assert.equal(result.expiresAt, "2028-02-29T05:00:32.000Z");
});

test("rejects mismatched probability market", () => {
  assert.throws(() => evaluateTradePermission({
    ...input,
    probability: { ...probability, market: "KRW-ETH" }
  }, policy), /does not match/);
});

test("requires at least two model estimates for agreement", () => {
  const result = evaluateTradePermission({ ...input, modelProbabilities: Object.freeze([0.93]) }, policy);
  assert.equal(result.decision, "REJECT");
  assert.ok(result.failedGates.includes("MODEL_AGREEMENT"));
});

test("rejects duplicate evidence references", () => {
  assert.throws(() => evaluateTradePermission({
    ...input,
    evidenceReferences: Object.freeze(["same", "same"])
  }, policy), /must be unique/);
});
