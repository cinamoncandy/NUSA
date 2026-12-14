const test = require("node:test");
const assert = require("node:assert/strict");
const { computeOrderbookImbalanceFeature, computeOrderbookFlowImbalance } = require("../dist/apps/cloud/src/alpha/orderbook/OrderbookImbalanceFeature.js");

const snapshot = {
  snapshotId: "OB-1",
  market: "BTCUSDT",
  capturedAt: "2026-01-01T00:00:00.000Z",
  bids: [{ price: 100, quantity: 5 }, { price: 99, quantity: 3 }, { price: 98, quantity: 2 }],
  asks: [{ price: 101, quantity: 2 }, { price: 102, quantity: 2 }, { price: 103, quantity: 1 }],
  sequence: 10,
  source: "TEST"
};
const policy = { featureVersion: 1, depthLevels: 3, minimumTotalQuantity: 1, maximumSpreadRate: 0.02, staleAfterMs: 1000 };

test("computes deterministic immutable orderbook features", () => {
  const first = computeOrderbookImbalanceFeature(snapshot, "2026-01-01T00:00:00.500Z", policy);
  const second = computeOrderbookImbalanceFeature(snapshot, "2026-01-01T00:00:00.500Z", policy);
  assert.deepEqual(first, second);
  assert.equal(first.eligible, true);
  assert.equal(first.bookImbalance, 0.333333333);
  assert.equal(first.queueImbalance, 0.428571429);
  assert.equal(first.microprice, 100.714285714);
  assert.match(first.contentHash, /^[a-f0-9]{64}$/);
  assert.ok(Object.isFrozen(first));
});

test("fails closed for stale and structurally invalid books", () => {
  const stale = computeOrderbookImbalanceFeature(snapshot, "2026-01-01T00:00:02.000Z", policy);
  assert.equal(stale.eligible, false);
  assert.ok(stale.reasons.includes("SNAPSHOT_STALE"));
  assert.throws(() => computeOrderbookImbalanceFeature({ ...snapshot, asks: [{ price: 100, quantity: 1 }] }, "2026-01-01T00:00:00.500Z", policy), /crossed or locked/);
  assert.throws(() => computeOrderbookImbalanceFeature({ ...snapshot, bids: [{ price: 99, quantity: 1 }, { price: 100, quantity: 1 }] }, "2026-01-01T00:00:00.500Z", policy), /descending/);
});

test("computes full event OFI for fixed prices and best-price moves deterministically", () => {
  const events = [
    { ...snapshot, capturedAt: "2026-01-01T00:00:00.000Z", receivedAt: "2026-01-01T00:00:00.100Z", sequence: 10, bids: [{ price: 100, quantity: 5 }], asks: [{ price: 101, quantity: 4 }] },
    { ...snapshot, capturedAt: "2026-01-01T00:00:01.000Z", receivedAt: "2026-01-01T00:00:01.100Z", sequence: 11, bids: [{ price: 100, quantity: 7 }], asks: [{ price: 101, quantity: 3 }] },
    { ...snapshot, capturedAt: "2026-01-01T00:00:02.000Z", receivedAt: "2026-01-01T00:00:02.100Z", sequence: 12, bids: [{ price: 101, quantity: 2 }], asks: [{ price: 102, quantity: 6 }] },
    { ...snapshot, capturedAt: "2026-01-01T00:00:03.000Z", receivedAt: "2026-01-01T00:00:03.100Z", sequence: 13, bids: [{ price: 100, quantity: 8 }], asks: [{ price: 101, quantity: 4 }] }
  ];
  const result = computeOrderbookFlowImbalance(events);
  assert.deepEqual(result.eventContributions.map(event => event.value), [3, 5, -6]);
  assert.deepEqual(result.eventContributions.map(event => [event.sourceTime, event.availableAt]), [
    [events[1].capturedAt, events[1].receivedAt],
    [events[2].capturedAt, events[2].receivedAt],
    [events[3].capturedAt, events[3].receivedAt]
  ]);
  assert.equal(result.sum, 2);
  assert.equal(result.eventCount, 3);
  assert.equal(result.firstSequence, 10);
  assert.equal(result.lastSequence, 13);
  assert.equal(result.availableAt, "2026-01-01T00:00:03.100Z");
  assert.deepEqual(result, computeOrderbookFlowImbalance(events));
  assert.match(result.contentHash, /^[a-f0-9]{64}$/);
});

test("refuses OFI replay across missing, duplicate, unordered, or cross-source events", () => {
  const first = { ...snapshot, capturedAt: "2026-01-01T00:00:00.000Z", receivedAt: "2026-01-01T00:00:00.100Z", sequence: 10 };
  const next = { ...snapshot, capturedAt: "2026-01-01T00:00:01.000Z", receivedAt: "2026-01-01T00:00:01.100Z", sequence: 11 };
  assert.throws(() => computeOrderbookFlowImbalance([first, { ...next, sequence: 12 }]), /sequence gap or duplicate/);
  assert.throws(() => computeOrderbookFlowImbalance([first, { ...next, sequence: 10 }]), /sequence gap or duplicate/);
  assert.throws(() => computeOrderbookFlowImbalance([first, { ...next, capturedAt: first.capturedAt }]), /strictly increasing/);
  assert.throws(() => computeOrderbookFlowImbalance([first, { ...next, source: "OTHER" }]), /market and source must remain constant/);
  assert.throws(() => computeOrderbookFlowImbalance([{ ...first, sequence: null }, next]), /event sequence is required/);
  assert.throws(() => computeOrderbookFlowImbalance([first, { ...next, receivedAt: "2026-01-01T00:00:00.050Z" }]), /availability timestamps/);
});

test("requires explicit timezone offsets for event and availability timestamps", () => {
  const first = { ...snapshot, capturedAt: "2026-01-01T00:00:00.000Z", receivedAt: "2026-01-01T00:00:00.100Z", sequence: 10 };
  const next = { ...snapshot, capturedAt: "2026-01-01T00:00:01.000Z", receivedAt: "2026-01-01T00:00:01.100Z", sequence: 11 };
  assert.throws(() => computeOrderbookFlowImbalance([first, { ...next, capturedAt: "2026-01-01T00:00:01.000" }]), /explicit ISO UTC offset/);
  assert.throws(() => computeOrderbookFlowImbalance([first, { ...next, receivedAt: "2026-01-01T00:00:01.100" }]), /explicit ISO UTC offset/);
});

test("rejects impossible calendar dates and clock values in source and availability timestamps", () => {
  const first = { ...snapshot, capturedAt: "2026-01-01T00:00:00.000Z", receivedAt: "2026-01-01T00:00:00.100Z", sequence: 10 };
  const next = { ...snapshot, capturedAt: "2026-01-01T00:00:01.000Z", receivedAt: "2026-01-01T00:00:01.100Z", sequence: 11 };
  assert.throws(() => computeOrderbookFlowImbalance([first, { ...next, capturedAt: "2026-02-30T00:00:01Z" }]), /valid calendar timestamp/);
  assert.throws(() => computeOrderbookFlowImbalance([first, { ...next, receivedAt: "2025-02-29T00:00:01Z" }]), /valid calendar timestamp/);
  assert.throws(() => computeOrderbookFlowImbalance([first, { ...next, capturedAt: "2026-01-01T24:00:00Z" }]), /valid calendar timestamp/);
  assert.throws(() => computeOrderbookFlowImbalance([first, { ...next, receivedAt: "2026-01-01T00:00:01+24:00" }]), /valid calendar timestamp/);
});

test("rejects non-finite derived OFI even when source quantities are finite", () => {
  const first = {
    ...snapshot,
    capturedAt: "2026-01-01T00:00:00.000Z",
    receivedAt: "2026-01-01T00:00:00.100Z",
    sequence: 10,
    bids: [{ price: 100, quantity: 0 }],
    asks: [{ price: 101, quantity: 1e308 }]
  };
  const next = {
    ...snapshot,
    capturedAt: "2026-01-01T00:00:01.000Z",
    receivedAt: "2026-01-01T00:00:01.100Z",
    sequence: 11,
    bids: [{ price: 100, quantity: 1e308 }],
    asks: [{ price: 101, quantity: 0 }]
  };
  assert.throws(() => computeOrderbookFlowImbalance([first, next]), /rounded value must be finite/);
});
