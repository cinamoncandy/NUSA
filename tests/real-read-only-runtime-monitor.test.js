const test = require("node:test");
const assert = require("node:assert/strict");
const {
  REAL_READ_ONLY_REFRESH_INTERVAL_MS,
  REAL_READ_ONLY_RELAY_ORIGIN,
  REAL_READ_ONLY_STALE_AFTER_MS,
  RealReadOnlyRuntimeMonitor,
} = require("../dist/apps/cloud/src/realReadOnlyRuntimeMonitor.js");
const { RealReadOnlyEventRecorder } = require("../dist/apps/cloud/src/realReadOnlyObservabilityPersistence.js");
const { startCloudRuntimeFromOptions } = require("../dist/apps/cloud/src/runtime.js");
const { validateRealReadOnlyObservabilitySnapshot } = require("../dist/packages/contracts/src/realReadOnlyObservability.js");

const NOW = Date.parse("2026-12-12T12:00:00.000Z");
const summary = (overrides = {}) => ({
  provider: "UPBIT",
  mode: "READ_ONLY",
  fetchedAt: new Date(NOW).toISOString(),
  maskedAccountReference: "abcd****wxyz",
  accountFingerprint: "a".repeat(64),
  cash: { currency: "KRW", available: 1000, locked: 20 },
  assets: [{ currency: "BTC", available: 0.1, locked: 0, avgBuyPrice: 100, unitCurrency: "KRW" }],
  ...overrides,
});
const response = (body, overrides = {}) => ({
  ok: true,
  status: 200,
  redirected: false,
  json: async () => body,
  ...overrides,
});

test("runtime monitor performs one authenticated loopback GET and publishes canonical read-only evidence", async () => {
  const requests = [];
  const recorded = [];
  const eventRecorder = new RealReadOnlyEventRecorder();
  const monitor = new RealReadOnlyRuntimeMonitor({
    token: "bridge-token-fixture",
    now: () => NOW,
    fetchImpl: async (url, init) => { requests.push({ url, init }); return response(summary()); },
  });
  monitor.start((event) => { recorded.push(event); eventRecorder.record(event); });
  await monitor.refresh();

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, `${REAL_READ_ONLY_RELAY_ORIGIN}/api/v1/account/summary`);
  assert.equal(requests[0].init.method, "GET");
  assert.equal(requests[0].init.redirect, "error");
  assert.equal(requests[0].init.headers.authorization, "Bearer bridge-token-fixture");
  const snapshot = validateRealReadOnlyObservabilitySnapshot(monitor.getObservabilitySnapshot(eventRecorder.replay()));
  assert.equal(snapshot.connection.code, "CONNECTED");
  assert.equal(snapshot.freshness, "FRESH");
  assert.equal(snapshot.account.maskedAccountReference, "abcd****wxyz");
  assert.equal(snapshot.account.openOrderCount, null);
  assert.equal(snapshot.reconciliation.status, "UNKNOWN");
  assert.equal(snapshot.liveAuthority, "NONE");
  assert.equal(snapshot.productionMutationAllowed, false);
  assert.equal(snapshot.aiAuthority, "ZERO_AUTHORITY");
  assert.equal(snapshot.counters.orderMutationCount, 0);
  assert.equal(snapshot.counters.withdrawalCount, 0);
  assert.deepEqual(recorded.map((event) => event.eventType), ["CONNECTION_ESTABLISHED", "ACCOUNT_REFRESH"]);

  const readiness = monitor.getReadinessObservations();
  assert.equal(readiness.realAccountMonitor.value, "CONNECTED");
  assert.equal(readiness.realAccountMonitor.freshness, "FRESH");
  assert.equal(readiness.accountFingerprint.value, "a".repeat(64));
  assert.equal(readiness.accountFingerprint.freshness, "FRESH");
  assert.equal(JSON.stringify(snapshot).includes("bridge-token-fixture"), false);
  monitor.stop();
  eventRecorder.close();
});

test("missing configuration and relay failures remain non-ready and never echo upstream bodies", async () => {
  let fetchCount = 0;
  const absent = new RealReadOnlyRuntimeMonitor({ fetchImpl: async () => { fetchCount += 1; throw new Error("must not call without a token"); }, now: () => NOW });
  absent.start(() => {});
  assert.equal(fetchCount, 0);
  assert.equal(absent.getObservabilitySnapshot().runtimeStatus, "NOT_CONFIGURED");
  assert.equal(absent.getReadinessObservations().realAccountMonitor.value, "UNKNOWN");
  absent.stop();

  const failed = new RealReadOnlyRuntimeMonitor({ token: "token", now: () => NOW, fetchImpl: async () => response({ token: "private" }, { ok: false, status: 502 }) });
  await failed.refresh();
  const failedSnapshot = validateRealReadOnlyObservabilitySnapshot(failed.getObservabilitySnapshot());
  assert.equal(failedSnapshot.connection.connected, false);
  assert.equal(failedSnapshot.runtimeStatus, "ERROR");
  assert.equal(failedSnapshot.account.maskedAccountReference, null);
  assert.equal(failedSnapshot.credentialReadiness.configured, false);
  assert.equal(JSON.stringify(failedSnapshot).includes("private"), false);
  assert.notEqual(failed.getReadinessObservations().realAccountMonitor.value, "CONNECTED");
  failed.stop();
});

test("stale snapshots and malformed summaries cannot become fresh account evidence", async () => {
  const staleSummary = summary({ fetchedAt: new Date(NOW - REAL_READ_ONLY_STALE_AFTER_MS - 1).toISOString() });
  const stale = new RealReadOnlyRuntimeMonitor({ token: "token", now: () => NOW, fetchImpl: async () => response(staleSummary) });
  await stale.refresh();
  assert.equal(stale.getReadinessObservations().realAccountMonitor.value, "STALE");
  assert.equal(stale.getReadinessObservations().realAccountMonitor.freshness, "STALE");
  assert.equal(stale.getReadinessObservations().accountFingerprint.freshness, "STALE");
  assert.equal(stale.getObservabilitySnapshot().freshness, "STALE");
  stale.stop();

  const malformed = new RealReadOnlyRuntimeMonitor({ token: "token", now: () => NOW, fetchImpl: async () => response(summary({ accountFingerprint: "not-a-fingerprint" })) });
  await malformed.refresh();
  assert.notEqual(malformed.getReadinessObservations().realAccountMonitor.value, "CONNECTED");
  assert.equal(malformed.getReadinessObservations().accountFingerprint.value, "");
  malformed.stop();
});

test("readiness expires after the existing 90-second stale bound", async () => {
  let now = NOW;
  const monitor = new RealReadOnlyRuntimeMonitor({ token: "token", now: () => now, fetchImpl: async () => response(summary()) });
  await monitor.refresh();
  assert.equal(monitor.getReadinessObservations().realAccountMonitor.value, "CONNECTED");
  now += REAL_READ_ONLY_STALE_AFTER_MS + 1;
  assert.equal(monitor.getReadinessObservations().realAccountMonitor.value, "STALE");
  assert.equal(monitor.getReadinessObservations().accountFingerprint.freshness, "STALE");
  assert.equal(REAL_READ_ONLY_REFRESH_INTERVAL_MS, 30_000);
  monitor.stop();
});

test("production composition serves the same fresh account source through readiness and REAL_READ_ONLY GET", async () => {
  const port = 42089;
  const dashboardToken = "real-readonly-runtime-monitor-test-token-32bytes";
  const requests = [];
  const monitor = new RealReadOnlyRuntimeMonitor({
    token: "bridge-token-fixture",
    now: () => NOW,
    fetchImpl: async (url, init) => { requests.push({ url, init }); return response(summary()); },
  });
  const handle = startCloudRuntimeFromOptions({
    env: {
      NUSA_CLOUD_DASHBOARD_PORT: String(port),
      NUSA_CLOUD_DASHBOARD_TOKEN: dashboardToken,
      NUSA_CLOUD_UPBIT_PUBLIC_DATA: "false",
      NUSA_CLOUD_STATE_DB_PATH: ":memory:",
    },
    realReadOnlyRuntimeMonitor: monitor,
  });
  try {
    await monitor.refresh();
    const source = handle.getLiveReadinessSourceSnapshot();
    assert.equal(source.realAccountMonitor, "CONNECTED");
    assert.equal(source.freshness.realAccountMonitor, "FRESH");
    assert.equal(source.accountFingerprint, "a".repeat(64));
    assert.equal(source.freshness.accountFingerprint, "FRESH");
    assert.equal(source.authority.liveAuthority, "NONE");
    assert.equal(source.authority.productionMutationAllowed, false);

    const headers = { authorization: `Bearer ${dashboardToken}` };
    const realResponse = await fetch(`http://127.0.0.1:${port}/api/real-readonly-operations`, { headers });
    assert.equal(realResponse.status, 200);
    const realBody = await realResponse.json();
    assert.equal(realBody.mode, "REAL_READ_ONLY");
    assert.equal(realBody.connection.code, "CONNECTED");
    assert.equal(realBody.liveAuthority, "NONE");
    assert.equal(realBody.productionMutationAllowed, false);

    const readinessResponse = await fetch(`http://127.0.0.1:${port}/api/live-readiness`, { headers });
    assert.equal(readinessResponse.status, 200);
    const readinessBody = await readinessResponse.json();
    assert.equal(readinessBody.realAccountMonitor, "CONNECTED");
    assert.equal(readinessBody.accountFingerprint, "a".repeat(64));
    assert.equal(readinessBody.liveAuthority, "NONE");
    assert.equal(readinessBody.productionMutationAllowed, false);
    assert.ok(requests.every(({ url, init }) => url === `${REAL_READ_ONLY_RELAY_ORIGIN}/api/v1/account/summary` && init.method === "GET"));
  } finally {
    await handle.stop();
  }
});
