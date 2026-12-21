const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const { ResearchExperimentOrchestrator } = require("../dist/apps/cloud/src/researchExperimentOrchestrator.js");
const { startCloudDashboardServer } = require("../dist/apps/cloud/src/server.js");
const { startCloudRuntimeFromOptions } = require("../dist/apps/cloud/src/runtime.js");

const proto = ResearchExperimentOrchestrator.prototype;
const fresh = () => Object.create(proto);

test("gap-fill outcomes are counted by fixed status code, with the last error code and deferrals", () => {
  const o = fresh();
  assert.equal(proto.gapFill.call(o) ?? null, null);
  proto.recordGapFill.call(o, [
    { market: "KRW-BTC", status: "FILLED", missing: 2, recorded: 2, rejected: 0, pages: 1 },
    { market: "KRW-ETH", status: "NO_GAPS", missing: 0, recorded: 0, rejected: 0, pages: 0 },
  ], 100);
  proto.noteGapFillDeferred.call(o);
  proto.recordGapFill.call(o, [
    { market: "KRW-BTC", status: "RATE_LIMITED", missing: 2, recorded: 0, rejected: 0, pages: 1, errorCode: "RATE_LIMITED" },
    { market: "invalid market", status: "ERROR", missing: 1, recorded: 0, rejected: 1, pages: 0, errorCode: "not a code" },
    { market: "KRW-ETH", status: "UNKNOWN", missing: 0, recorded: 0, rejected: 0, pages: 0 },
    { market: "KRW-XRP", status: "PARTIAL", missing: -1, recorded: 0, rejected: 0, pages: 1 },
    { market: "KRW-DOGE", status: "FILLED", missing: 1, recorded: 1, rejected: 0, pages: 1 },
    { market: "KRW-DOGE", status: "ERROR", missing: 1, recorded: 0, rejected: 1, pages: 1 },
    { market: "KRW-SECRET", status: "ERROR", missing: 0, recorded: 0, rejected: 0, pages: 0, errorCode: "raw secret" },
  ], 200);
  assert.deepEqual(proto.gapFill.call(o), {
    lastRunAt: 200, runs: 2, deferred: 1,
    counts: { FILLED: 2, NO_GAPS: 1, RATE_LIMITED: 1, ERROR: 3, UNKNOWN: 1, PARTIAL: 1 },
    lastByMarket: {
      "KRW-BTC": { lastAttemptAt: 200, status: "RATE_LIMITED", missing: 2, recorded: 0, rejected: 0, pages: 1, errorCode: "RATE_LIMITED" },
      "KRW-SECRET": { lastAttemptAt: 200, status: "ERROR", missing: 0, recorded: 0, rejected: 0, pages: 0 },
    },
    lastErrorCode: "RATE_LIMITED",
  });
});

test("latest per-market outcomes replace prior results, and a deferred run preserves the last actual attempt", () => {
  const o = fresh();
  proto.recordGapFill.call(o, [
    { market: "KRW-BTC", status: "FILLED", missing: 1, recorded: 1, rejected: 0, pages: 1 },
    { market: "KRW-ETH", status: "NO_GAPS", missing: 0, recorded: 0, rejected: 0, pages: 0 },
  ], 100);
  const first = proto.gapFill.call(o);
  proto.noteGapFillDeferred.call(o);
  assert.deepEqual(proto.gapFill.call(o).lastByMarket, first.lastByMarket);
  proto.recordGapFill.call(o, [
    { market: "KRW-BTC", status: "ERROR", missing: 2, recorded: 0, rejected: 1, pages: 1, errorCode: "REQUEST_FAILED" },
  ], 300);
  assert.deepEqual(proto.gapFill.call(o).lastByMarket, {
    "KRW-BTC": { lastAttemptAt: 300, status: "ERROR", missing: 2, recorded: 0, rejected: 1, pages: 1, errorCode: "REQUEST_FAILED" },
    "KRW-ETH": { lastAttemptAt: 100, status: "NO_GAPS", missing: 0, recorded: 0, rejected: 0, pages: 0 },
  });
});

test("gap-fill per-market diagnostics are capped at twenty markets", () => {
  const o = fresh();
  const results = Array.from({ length: 24 }, (_, index) => ({
    market: `KRW-M${index}`, status: "NO_GAPS", missing: 0, recorded: 0, rejected: 0, pages: 0, confirmedAbsent: 0, historyComplete: false,
  }));
  proto.recordGapFill.call(o, results, 100);
  assert.equal(Object.keys(proto.gapFill.call(o).lastByMarket).length, 20);
  assert.equal(proto.gapFill.call(o).lastByMarket["KRW-M0"], undefined, "oldest result is evicted when the bounded market set changes");
  assert.equal(proto.gapFill.call(o).lastByMarket["KRW-M23"].status, "NO_GAPS");
  assert.equal(proto.gapFill.call(o).lastByMarket["KRW-M23"].confirmedAbsent, 0);
  assert.equal(proto.gapFill.call(o).lastByMarket["KRW-M23"].historyComplete, false);
});

test("orchestrator preserves zero and false proof fields while omitting malformed optional values", () => {
  const o = fresh();
  const invalidConfirmedAbsent = [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, "0", null, {}, true];
  const invalidHistoryComplete = [0, 1, "false", null, {}, []];
  const results = [
    { market: "KRW-BTC", status: "FILLED", missing: 0, recorded: 0, rejected: 0, pages: 0, confirmedAbsent: 0, historyComplete: false },
    ...invalidConfirmedAbsent.map((confirmedAbsent, index) => ({ market: `KRW-C${index}`, status: "FILLED", missing: 0, recorded: 0, rejected: 0, pages: 0, confirmedAbsent, historyComplete: true })),
    ...invalidHistoryComplete.map((historyComplete, index) => ({ market: `KRW-H${index}`, status: "FILLED", missing: 0, recorded: 0, rejected: 0, pages: 0, confirmedAbsent: 2, historyComplete })),
    { market: "KRW-OLD", status: "NO_GAPS", missing: 0, recorded: 0, rejected: 0, pages: 0 },
  ];
  proto.recordGapFill.call(o, results, 200);
  const published = proto.gapFill.call(o).lastByMarket;
  assert.deepEqual(published["KRW-BTC"], { lastAttemptAt: 200, status: "FILLED", missing: 0, recorded: 0, rejected: 0, pages: 0, confirmedAbsent: 0, historyComplete: false });
  for (let index = 0; index < invalidConfirmedAbsent.length; index += 1) {
    assert.equal(published[`KRW-C${index}`].confirmedAbsent, undefined, `invalid confirmedAbsent ${String(invalidConfirmedAbsent[index])} is omitted`);
    assert.equal(published[`KRW-C${index}`].historyComplete, true);
  }
  for (let index = 0; index < invalidHistoryComplete.length; index += 1) {
    assert.equal(published[`KRW-H${index}`].confirmedAbsent, 2);
    assert.equal(published[`KRW-H${index}`].historyComplete, undefined, `invalid historyComplete ${String(invalidHistoryComplete[index])} is omitted`);
  }
  assert.deepEqual(published["KRW-OLD"], { lastAttemptAt: 200, status: "NO_GAPS", missing: 0, recorded: 0, rejected: 0, pages: 0 }, "older summaries remain compatible when the optional fields are absent");
});

test("orchestrator preserves valid remaining-gap counts and omits invalid cumulative fields", () => {
  const o = fresh();
  const invalid = [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, "0", null, {}, true];
  const results = [
    { market: "KRW-BTC", status: "PARTIAL", missing: 2, recorded: 1, rejected: 0, pages: 1, absentConfirmedInWindow: 0, fillableMissing: 1 },
    ...invalid.map((absentConfirmedInWindow, index) => ({ market: `KRW-A${index}`, status: "PARTIAL", missing: 2, recorded: 0, rejected: 0, pages: 1, absentConfirmedInWindow, fillableMissing: 2 })),
    ...invalid.map((fillableMissing, index) => ({ market: `KRW-F${index}`, status: "PARTIAL", missing: 2, recorded: 0, rejected: 0, pages: 1, absentConfirmedInWindow: 0, fillableMissing })),
    { market: "KRW-OLD", status: "NO_GAPS", missing: 0, recorded: 0, rejected: 0, pages: 0 },
  ];
  proto.recordGapFill.call(o, results, 200);
  const rows = proto.gapFill.call(o).lastByMarket;
  assert.equal(rows["KRW-BTC"].absentConfirmedInWindow, 0);
  assert.equal(rows["KRW-BTC"].fillableMissing, 1);
  for (let index = 0; index < invalid.length; index += 1) {
    assert.equal(rows[`KRW-A${index}`].absentConfirmedInWindow, undefined);
    assert.equal(rows[`KRW-F${index}`].fillableMissing, undefined);
  }
  assert.deepEqual(rows["KRW-OLD"], { lastAttemptAt: 200, status: "NO_GAPS", missing: 0, recorded: 0, rejected: 0, pages: 0 });
});

test("the composition records every gap-fill run and every deferral", () => {
  const source = fs.readFileSync("apps/cloud/src/researchExperimentComposition.ts", "utf8");
  assert.match(source, /finally \{\s*gapFilling = false;\s*try \{ orchestrator\.recordGapFill\(results, now\(\)(?:, \{ fillMs, readMs, materializeMs \})?\); \} catch/);
  assert.match(source, /if \(!retry\) \{ try \{ orchestrator\.noteGapFillDeferred\(\); \} catch/, "one deferral per scheduled attempt, not per one-second retry");
  assert.match(source, /scheduleGapFill\(true\); \}, 1_000\)/);
  assert.match(fs.readFileSync("apps/cloud/src/runtime.ts", "utf8"), /\.\.\.researchGapFillLiveness\(\),/);
});

function get(port) {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: "/health", headers: { connection: "close" } }, (res) => {
      let body = ""; res.setEncoding("utf8"); res.on("data", (c) => { body += c; }); res.on("end", () => resolve(JSON.parse(body)));
    }).on("error", reject);
  });
}

test("/health publishes only codes and integers for the gap fill", async () => {
  const liveness = { startedAt: 1, lastHeartbeatAt: 1, lastMarketEventAt: null, lastPaperDecisionAt: null, lastPaperOrderAt: null, lastPaperFillAt: null, eventCount: 0, decisionCount: 0, paperOrderCount: 0, paperFillCount: 0, lastError: null,
    researchGapFill: { lastRunAt: 5, runs: 3, deferred: 2, counts: { FILLED: 2, "KRW-BTC secret": 9, ERROR: 1 }, lastErrorCode: "REQUEST_FAILED", extra: "private", lastByMarket: {
      "KRW-BTC": { lastAttemptAt: 4, status: "RATE_LIMITED", missing: 3, recorded: 0, rejected: 0, pages: 1, confirmedAbsent: 0, absentConfirmedInWindow: 2, fillableMissing: 1, historyComplete: false, errorCode: "RATE_LIMITED", extra: "private" },
      "KRW-XRP": { lastAttemptAt: 4, status: "ERROR", missing: 4, recorded: 0, rejected: 1, pages: 2, confirmedAbsent: 5, absentConfirmedInWindow: 4, fillableMissing: 0, historyComplete: true, errorCode: "UPSTREAM_FAILED", rawError: "secret text" },
      "KRW-ETH secret": { status: "ERROR", missing: 1, recorded: 0, rejected: 0, pages: 1 },
      "KRW-DOGE": { status: "COMPLETE", missing: 1, recorded: 1, rejected: 0, pages: 1 },
      "KRW-SOL": { status: "FILLED", missing: -1, recorded: 1, rejected: 0, pages: 1 },
      "KRW-ADA": { lastAttemptAt: 4, status: "FILLED", missing: 0, recorded: 0, rejected: 0, pages: 0, confirmedAbsent: 1.5, historyComplete: "false" },
      "KRW-ETC": { lastAttemptAt: 4, status: "FILLED", missing: 0, recorded: 0, rejected: 0, pages: 0, confirmedAbsent: Number.MAX_SAFE_INTEGER + 1, historyComplete: null },
      "KRW-AVAX": { lastAttemptAt: 4, status: "FILLED", missing: 0, recorded: 0, rejected: 0, pages: 0, confirmedAbsent: -1, historyComplete: 1 },
      "KRW-DOT": { lastAttemptAt: 4, status: "FILLED", missing: 0, recorded: 0, rejected: 0, pages: 0, confirmedAbsent: "0", historyComplete: {} },
    } } };
  const server = startCloudDashboardServer({ tokenVerifier: { verify: () => undefined }, loadDashboard: () => { throw new Error("unused"); }, port: 43000 + Math.floor(Math.random() * 900), runtimeLiveness: () => liveness });
  try {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const body = await get(server.port);
    assert.deepEqual(body.runtime.researchGapFill, { runs: 3, deferred: 2, counts: { FILLED: 2, ERROR: 1 }, lastByMarket: {
      "KRW-BTC": { lastAttemptAt: 4, status: "RATE_LIMITED", missing: 3, recorded: 0, rejected: 0, pages: 1, confirmedAbsent: 0, absentConfirmedInWindow: 2, fillableMissing: 1, historyComplete: false, errorCode: "RATE_LIMITED" },
      "KRW-XRP": { lastAttemptAt: 4, status: "ERROR", missing: 4, recorded: 0, rejected: 1, pages: 2, confirmedAbsent: 5, absentConfirmedInWindow: 4, fillableMissing: 0, historyComplete: true, errorCode: "UPSTREAM_FAILED" },
      "KRW-ADA": { lastAttemptAt: 4, status: "FILLED", missing: 0, recorded: 0, rejected: 0, pages: 0 },
      "KRW-ETC": { lastAttemptAt: 4, status: "FILLED", missing: 0, recorded: 0, rejected: 0, pages: 0 },
      "KRW-AVAX": { lastAttemptAt: 4, status: "FILLED", missing: 0, recorded: 0, rejected: 0, pages: 0 },
      "KRW-DOT": { lastAttemptAt: 4, status: "FILLED", missing: 0, recorded: 0, rejected: 0, pages: 0 },
    }, lastRunAt: 5, lastErrorCode: "REQUEST_FAILED" });
    assert.doesNotMatch(JSON.stringify(body), /secret|private|rawError/);
  } finally {
    await server.stop();
  }
});

test("/health caps per-market diagnostics and rejects rows with invalid counters", async () => {
  const lastByMarket = {
    "KRW-BAD": { lastAttemptAt: 1_900, status: "ERROR", missing: 0, recorded: 0, rejected: -1, pages: 1 },
    ...Object.fromEntries(Array.from({ length: 22 }, (_, index) => [`KRW-M${index}`, {
      lastAttemptAt: 1_900, status: "FILLED", missing: 0, recorded: 0, rejected: 0, pages: 1, confirmedAbsent: 0, absentConfirmedInWindow: 0, fillableMissing: 0, historyComplete: false,
    }])),
  };
  const liveness = { startedAt: 1, lastHeartbeatAt: 1, lastMarketEventAt: null, lastPaperDecisionAt: null, lastPaperOrderAt: null, lastPaperFillAt: null, eventCount: 0, decisionCount: 0, paperOrderCount: 0, paperFillCount: 0, lastError: null,
    researchGapFill: { runs: 1, deferred: 0, counts: {}, lastByMarket } };
  const server = startCloudDashboardServer({ tokenVerifier: { verify: () => undefined }, loadDashboard: () => { throw new Error("unused"); }, port: 43000 + Math.floor(Math.random() * 900), runtimeLiveness: () => liveness });
  try {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const published = (await get(server.port)).runtime.researchGapFill.lastByMarket;
    assert.equal(Object.keys(published).length, 20);
    assert.equal(published["KRW-M0"].status, "FILLED");
    assert.equal(published["KRW-M0"].confirmedAbsent, 0);
    assert.equal(published["KRW-M0"].absentConfirmedInWindow, 0);
    assert.equal(published["KRW-M0"].fillableMissing, 0);
    assert.equal(published["KRW-M0"].historyComplete, false);
    assert.equal(published["KRW-M19"].confirmedAbsent, 0, "optional fields do not reduce the existing 20-market bound");
    assert.equal(published["KRW-M20"], undefined);
    assert.equal(published["KRW-BAD"], undefined, "invalid rows are withdrawn");
  } finally {
    await server.stop();
  }
});

test("/health drops invalid cumulative absence and fillable-gap values without changing valid rows", async () => {
  const invalid = [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, "0", null, {}, true];
  const lastByMarket = {
    "KRW-VALID": { lastAttemptAt: 10, status: "PARTIAL", missing: 2, recorded: 1, rejected: 0, pages: 1, absentConfirmedInWindow: 0, fillableMissing: 1 },
    ...Object.fromEntries(invalid.map((absentConfirmedInWindow, index) => [`KRW-A${index}`, {
      lastAttemptAt: 10, status: "PARTIAL", missing: 2, recorded: 0, rejected: 0, pages: 1, absentConfirmedInWindow, fillableMissing: 2,
    }])),
    ...Object.fromEntries(invalid.map((fillableMissing, index) => [`KRW-F${index}`, {
      lastAttemptAt: 10, status: "PARTIAL", missing: 2, recorded: 0, rejected: 0, pages: 1, absentConfirmedInWindow: 0, fillableMissing,
    }])),
    "KRW-OLD": { lastAttemptAt: 10, status: "NO_GAPS", missing: 0, recorded: 0, rejected: 0, pages: 0 },
  };
  const liveness = { startedAt: 1, lastHeartbeatAt: 1, lastMarketEventAt: null, lastPaperDecisionAt: null, lastPaperOrderAt: null, lastPaperFillAt: null, eventCount: 0, decisionCount: 0, paperOrderCount: 0, paperFillCount: 0, lastError: null,
    researchGapFill: { runs: 1, deferred: 0, counts: {}, lastByMarket } };
  const server = startCloudDashboardServer({ tokenVerifier: { verify: () => undefined }, loadDashboard: () => { throw new Error("unused"); }, port: 43000 + Math.floor(Math.random() * 900), runtimeLiveness: () => liveness });
  try {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const rows = (await get(server.port)).runtime.researchGapFill.lastByMarket;
    assert.equal(rows["KRW-VALID"].absentConfirmedInWindow, 0);
    assert.equal(rows["KRW-VALID"].fillableMissing, 1);
    for (let index = 0; index < invalid.length; index += 1) {
      assert.equal(rows[`KRW-A${index}`].absentConfirmedInWindow, undefined);
      assert.equal(rows[`KRW-F${index}`].fillableMissing, undefined);
    }
    assert.deepEqual(rows["KRW-OLD"], { lastAttemptAt: 10, status: "NO_GAPS", missing: 0, recorded: 0, rejected: 0, pages: 0 }, "older rows without the selected fields remain compatible");
  } finally {
    await server.stop();
  }
});

test("a recorded GapFillResult reaches /health through the runtime without losing zero or false", async () => {
  const o = fresh();
  proto.recordGapFill.call(o, [
    { market: "KRW-BTC", status: "PARTIAL", missing: 5, recorded: 4, rejected: 1, pages: 1, confirmedAbsent: 0, absentConfirmedInWindow: 0, fillableMissing: 1, historyComplete: true },
  ], 2_000);
  const port = 43_000 + Math.floor(Math.random() * 800);
  const handle = startCloudRuntimeFromOptions({
    env: {
      NUSA_CLOUD_DASHBOARD_PORT: String(port),
      NUSA_CLOUD_DASHBOARD_TOKEN: "research-gap-fill-runtime-test-token-32-bytes",
      NUSA_CLOUD_UPBIT_PUBLIC_DATA: "false",
      NUSA_PAPER_ORDER_PATH: "OFF",
    },
    researchAutomation: { gapFill: () => proto.gapFill.call(o), onMarketData: () => undefined },
    deferPaperRuntimeStart: true,
    deferResearchRecovery: true,
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const published = (await get(port)).runtime.researchGapFill.lastByMarket["KRW-BTC"];
    assert.deepEqual(published, {
      lastAttemptAt: 2_000,
      status: "PARTIAL",
      missing: 5,
      recorded: 4,
      rejected: 1,
      pages: 1,
      confirmedAbsent: 0,
      absentConfirmedInWindow: 0,
      fillableMissing: 1,
      historyComplete: true,
    });
  } finally {
    await handle.stop();
  }
});

test("a market key longer than 32 characters is kept out of the per-market map", () => {
  const o = fresh();
  const longKey = `KRW-${"A".repeat(40)}`;
  proto.recordGapFill.call(o, [
    { market: longKey, status: "ERROR", missing: 1, recorded: 0, rejected: 1, pages: 1 },
    { market: "KRW-BTC", status: "FILLED", missing: 1, recorded: 1, rejected: 0, pages: 1 },
  ], 100);
  const keys = Object.keys(proto.gapFill.call(o).lastByMarket ?? {});
  assert.deepEqual(keys, ["KRW-BTC"]);
});
