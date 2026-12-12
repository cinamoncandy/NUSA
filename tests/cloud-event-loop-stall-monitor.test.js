const test = require("node:test");
const assert = require("node:assert/strict");
const { createEventLoopStallMonitor, createEventLoopWorkTracker } = require("../dist/apps/cloud/src/eventLoopStallMonitor.js");

function clock(start = 1_000_000) {
  let value = start;
  return { now: () => value, advance: (ms) => { value += ms; } };
}

const workCounts = (overrides = {}) => ({ RESEARCH_MANIFEST_BUILD: 0, GAP_FILL_RUN: 0, GAP_FILL_WRITE: 0, RESEARCH_STORE_READ: 0, OBSERVATION_WRITE: 0, UNATTRIBUTED: 0, ...overrides });

test("on-time samples report no stall", () => {
  const c = clock();
  const monitor = createEventLoopStallMonitor({ intervalMs: 250, thresholdMs: 1_000, now: c.now });
  for (let i = 0; i < 20; i += 1) { c.advance(250); monitor.sample(); }
  assert.deepEqual(monitor.snapshot(), { eventLoopMaxStallMs: 0, eventLoopStallCount: 0, lastEventLoopStallAt: null, eventLoopCurrentWorkName: "IDLE", lastEventLoopStallWorkName: null, eventLoopMaxStallWorkName: null, eventLoopStallCountByWork: workCounts() });
});

test("a late sample records the maximum, counts only stalls over the threshold, and remembers when", () => {
  const c = clock();
  const monitor = createEventLoopStallMonitor({ intervalMs: 250, thresholdMs: 1_000, now: c.now });
  c.advance(250); monitor.sample();
  c.advance(250 + 400); monitor.sample(); // late by 400 ms: below the threshold
  assert.equal(monitor.snapshot().eventLoopStallCount, 0);
  assert.equal(monitor.snapshot().eventLoopMaxStallMs, 400);
  c.advance(250 + 6_000); monitor.sample(); // the 6 s stall seen on the host
  const at = c.now();
  c.advance(250 + 35_000); monitor.sample(); // long enough to lose the 30 s writer lease
  const snapshot = monitor.snapshot();
  assert.equal(snapshot.eventLoopStallCount, 2);
  assert.equal(snapshot.eventLoopMaxStallMs, 35_000);
  assert.equal(snapshot.eventLoopMaxStallWorkName, "UNATTRIBUTED");
  assert.deepEqual(snapshot.eventLoopStallCountByWork, workCounts({ UNATTRIBUTED: 2 }));
  assert.equal(snapshot.lastEventLoopStallAt, c.now());
  assert.ok(snapshot.lastEventLoopStallAt > at);
});

test("a backwards clock step is ignored and the snapshot carries only bounded display values", () => {
  const c = clock();
  const monitor = createEventLoopStallMonitor({ intervalMs: 250, thresholdMs: 1_000, now: c.now });
  c.advance(-5_000); monitor.sample();
  c.advance(250); monitor.sample();
  const snapshot = monitor.snapshot();
  assert.equal(snapshot.eventLoopMaxStallMs, 0);
  assert.ok(Object.isFrozen(snapshot));
  assert.equal(snapshot.eventLoopCurrentWorkName, "IDLE");
  assert.equal(snapshot.lastEventLoopStallWorkName, null);
  assert.equal(snapshot.eventLoopMaxStallWorkName, null);
  assert.deepEqual(snapshot.eventLoopStallCountByWork, workCounts());
  for (const [key, value] of Object.entries(snapshot)) {
    if (key.endsWith("WorkName")) assert.ok(value === null || value === "IDLE");
    else if (key === "eventLoopStallCountByWork") assert.deepEqual(value, workCounts());
    else assert.ok(value === null || typeof value === "number");
  }
});

test("a threshold stall records the active fixed work name and emits one bounded event", () => {
  const c = clock();
  let active = "RESEARCH_MANIFEST_BUILD";
  const events = [];
  const monitor = createEventLoopStallMonitor({ intervalMs: 250, thresholdMs: 1_000, now: c.now, currentWorkName: () => active, onStall: (event) => events.push(event) });
  c.advance(250 + 4_500);
  monitor.sample();
  assert.deepEqual(monitor.snapshot(), {
    eventLoopMaxStallMs: 4_500,
    eventLoopStallCount: 1,
    lastEventLoopStallAt: c.now(),
    eventLoopCurrentWorkName: "RESEARCH_MANIFEST_BUILD",
    lastEventLoopStallWorkName: "RESEARCH_MANIFEST_BUILD",
    eventLoopMaxStallWorkName: "RESEARCH_MANIFEST_BUILD",
    eventLoopStallCountByWork: workCounts({ RESEARCH_MANIFEST_BUILD: 1 }),
  });
  assert.deepEqual(events, [{ at: c.now(), durationMs: 4_500, workName: "RESEARCH_MANIFEST_BUILD" }]);
  active = null;
  c.advance(250 + 2_000);
  monitor.sample();
  assert.equal(monitor.snapshot().eventLoopMaxStallMs, 4_500);
  assert.equal(monitor.snapshot().eventLoopMaxStallWorkName, "RESEARCH_MANIFEST_BUILD", "the maximum stall keeps its original work label after a smaller later stall");
  assert.equal(monitor.snapshot().lastEventLoopStallWorkName, "UNATTRIBUTED");
  assert.deepEqual(monitor.snapshot().eventLoopStallCountByWork, workCounts({ RESEARCH_MANIFEST_BUILD: 1, UNATTRIBUTED: 1 }));
  assert.equal(events[1].workName, "UNATTRIBUTED");
});

test("a synchronous fixed work label attributes a blocking segment and survives later smaller stalls", () => {
  const c = clock();
  const tracker = createEventLoopWorkTracker(c.now);
  const monitor = createEventLoopStallMonitor({ intervalMs: 250, thresholdMs: 1_000, now: c.now, currentWorkName: () => tracker.currentWorkName(), takeSynchronousWorkSample: () => tracker.takeSynchronousWorkSample() });
  tracker.withSynchronousWork("GAP_FILL_WRITE", () => c.advance(2_000));
  monitor.sample();
  assert.equal(monitor.snapshot().eventLoopMaxStallWorkName, "GAP_FILL_WRITE");
  assert.deepEqual(monitor.snapshot().eventLoopStallCountByWork, workCounts({ GAP_FILL_WRITE: 1 }));
  tracker.withSynchronousWork("RESEARCH_STORE_READ", () => c.advance(1_000));
  monitor.sample();
  assert.equal(monitor.snapshot().eventLoopMaxStallWorkName, "GAP_FILL_WRITE");
  assert.deepEqual(monitor.snapshot().eventLoopStallCountByWork, workCounts({ GAP_FILL_WRITE: 1 }));
});

test("unknown active labels are attributed as UNATTRIBUTED in the max and stall counts", () => {
  const c = clock();
  const monitor = createEventLoopStallMonitor({ intervalMs: 250, thresholdMs: 1_000, now: c.now, currentWorkName: () => "KRW-BTC private" });
  c.advance(250 + 1_500);
  monitor.sample();
  assert.equal(monitor.snapshot().eventLoopMaxStallWorkName, "UNATTRIBUTED");
  assert.deepEqual(monitor.snapshot().eventLoopStallCountByWork, workCounts({ UNATTRIBUTED: 1 }));
});

test("start is idempotent, the timer does not keep the process alive, and stop clears it", () => {
  const monitor = createEventLoopStallMonitor({ intervalMs: 5 });
  monitor.start();
  monitor.start();
  monitor.stop();
  monitor.stop();
  assert.equal(monitor.snapshot().eventLoopStallCount, 0);
});
