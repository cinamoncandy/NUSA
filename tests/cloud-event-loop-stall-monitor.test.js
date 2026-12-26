const test = require("node:test");
const assert = require("node:assert/strict");
const { createEventLoopStallMonitor, createEventLoopWorkTracker } = require("../dist/apps/cloud/src/eventLoopStallMonitor.js");

function clock(start = 1_000_000) {
  let value = start;
  return { now: () => value, advance: (ms) => { value += ms; } };
}

const workCounts = (overrides = {}) => ({ RESEARCH_MANIFEST_BUILD: 0, GAP_FILL_RUN: 0, GAP_FILL_WRITE: 0, RESEARCH_STORE_READ: 0, RESEARCH_RECEIPT_VERIFY: 0, RESEARCH_EXPERIMENT_READ: 0, GAP_FILL_WINDOW_READ: 0, RESEARCH_ABSENCE_LIST: 0, RESEARCH_EDGE_READ: 0, RESEARCH_PAGE_READ: 0, RESEARCH_MANIFEST_DERIVE: 0, RESEARCH_MATERIAL_REFS: 0, RESEARCH_MATERIAL_VERIFY: 0, RESEARCH_BASE_SLICE_READ: 0, RESEARCH_BARS_READ: 0, RESEARCH_VALIDATE_READ: 0, RESEARCH_SERIES_STATS_READ: 0, RESEARCH_MANIFEST_META_READ: 0, OBSERVATION_WRITE: 0, MARKET_STRUCTURE_INGEST: 0, MARKET_OBSERVATION_WRITE: 0, PAPER_LEARNING_WRITE: 0, DASHBOARD_HYDRATE: 0, UNATTRIBUTED: 0, ...overrides });
const activeWorkCounts = (overrides = {}) => ({ RESEARCH_MANIFEST_BUILD: 0, GAP_FILL_RUN: 0, GAP_FILL_WRITE: 0, RESEARCH_STORE_READ: 0, RESEARCH_RECEIPT_VERIFY: 0, RESEARCH_EXPERIMENT_READ: 0, GAP_FILL_WINDOW_READ: 0, RESEARCH_ABSENCE_LIST: 0, RESEARCH_EDGE_READ: 0, RESEARCH_PAGE_READ: 0, RESEARCH_MANIFEST_DERIVE: 0, RESEARCH_MATERIAL_REFS: 0, RESEARCH_MATERIAL_VERIFY: 0, RESEARCH_BASE_SLICE_READ: 0, RESEARCH_BARS_READ: 0, RESEARCH_VALIDATE_READ: 0, RESEARCH_SERIES_STATS_READ: 0, RESEARCH_MANIFEST_META_READ: 0, OBSERVATION_WRITE: 0, MARKET_STRUCTURE_INGEST: 0, MARKET_OBSERVATION_WRITE: 0, PAPER_LEARNING_WRITE: 0, DASHBOARD_HYDRATE: 0, IDLE: 0, ...overrides });

test("on-time samples report no stall", () => {
  const c = clock();
  const monitor = createEventLoopStallMonitor({ intervalMs: 250, thresholdMs: 1_000, now: c.now });
  for (let i = 0; i < 20; i += 1) { c.advance(250); monitor.sample(); }
  assert.deepEqual(monitor.snapshot(), { eventLoopMaxStallMs: 0, eventLoopStallCount: 0, lastEventLoopStallAt: null, eventLoopCurrentWorkName: "IDLE", lastEventLoopStallWorkName: null, lastEventLoopStallActiveWorkName: null, eventLoopMaxStallWorkName: null, eventLoopMaxStallActiveWorkName: null, eventLoopStallCountByWork: workCounts(), eventLoopStallCountByActiveWork: activeWorkCounts() });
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
  assert.equal(snapshot.eventLoopMaxStallActiveWorkName, "IDLE");
  assert.deepEqual(snapshot.eventLoopStallCountByWork, workCounts({ UNATTRIBUTED: 2 }));
  assert.deepEqual(snapshot.eventLoopStallCountByActiveWork, activeWorkCounts({ IDLE: 2 }));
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
  assert.equal(snapshot.lastEventLoopStallActiveWorkName, null);
  assert.equal(snapshot.eventLoopMaxStallWorkName, null);
  assert.equal(snapshot.eventLoopMaxStallActiveWorkName, null);
  assert.deepEqual(snapshot.eventLoopStallCountByWork, workCounts());
  assert.deepEqual(snapshot.eventLoopStallCountByActiveWork, activeWorkCounts());
  for (const [key, value] of Object.entries(snapshot)) {
    if (key.endsWith("WorkName")) assert.ok(value === null || value === "IDLE");
    else if (key === "eventLoopStallCountByWork") assert.deepEqual(value, workCounts());
    else if (key === "eventLoopStallCountByActiveWork") assert.deepEqual(value, activeWorkCounts());
    else assert.ok(value === null || typeof value === "number");
  }
});

test("a threshold stall separates direct attribution from the active correlation label", () => {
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
    lastEventLoopStallWorkName: "UNATTRIBUTED",
    lastEventLoopStallActiveWorkName: "RESEARCH_MANIFEST_BUILD",
    eventLoopMaxStallWorkName: "UNATTRIBUTED",
    eventLoopMaxStallActiveWorkName: "RESEARCH_MANIFEST_BUILD",
    eventLoopStallCountByWork: workCounts({ UNATTRIBUTED: 1 }),
    eventLoopStallCountByActiveWork: activeWorkCounts({ RESEARCH_MANIFEST_BUILD: 1 }),
  });
  assert.deepEqual(events, [{ at: c.now(), durationMs: 4_500, workName: "UNATTRIBUTED", ioPressureDeltaMs: null, cpuDeltaMs: null }]);
  active = null;
  c.advance(250 + 2_000);
  monitor.sample();
  assert.equal(monitor.snapshot().eventLoopMaxStallMs, 4_500);
  assert.equal(monitor.snapshot().eventLoopMaxStallWorkName, "UNATTRIBUTED", "the maximum keeps its direct-attribution result");
  assert.equal(monitor.snapshot().eventLoopMaxStallActiveWorkName, "RESEARCH_MANIFEST_BUILD", "the maximum keeps its active correlation label");
  assert.equal(monitor.snapshot().lastEventLoopStallWorkName, "UNATTRIBUTED");
  assert.equal(monitor.snapshot().lastEventLoopStallActiveWorkName, "IDLE");
  assert.deepEqual(monitor.snapshot().eventLoopStallCountByWork, workCounts({ UNATTRIBUTED: 2 }));
  assert.deepEqual(monitor.snapshot().eventLoopStallCountByActiveWork, activeWorkCounts({ RESEARCH_MANIFEST_BUILD: 1, IDLE: 1 }));
  assert.equal(events[1].workName, "UNATTRIBUTED");
});

test("a synchronous fixed work label attributes a blocking segment and survives later smaller stalls", () => {
  const c = clock();
  const tracker = createEventLoopWorkTracker(c.now);
  const monitor = createEventLoopStallMonitor({ intervalMs: 250, thresholdMs: 1_000, now: c.now, currentWorkName: () => tracker.currentWorkName(), takeSynchronousWorkSample: () => tracker.takeSynchronousWorkSample() });
  tracker.withSynchronousWork("GAP_FILL_WRITE", () => c.advance(2_000));
  monitor.sample();
  assert.equal(monitor.snapshot().eventLoopMaxStallWorkName, "GAP_FILL_WRITE");
  assert.equal(monitor.snapshot().eventLoopMaxStallActiveWorkName, "IDLE");
  assert.deepEqual(monitor.snapshot().eventLoopStallCountByWork, workCounts({ GAP_FILL_WRITE: 1 }));
  assert.deepEqual(monitor.snapshot().eventLoopStallCountByActiveWork, activeWorkCounts({ IDLE: 1 }));
  tracker.withSynchronousWork("RESEARCH_STORE_READ", () => c.advance(1_000));
  monitor.sample();
  assert.equal(monitor.snapshot().eventLoopMaxStallWorkName, "GAP_FILL_WRITE");
  assert.deepEqual(monitor.snapshot().eventLoopStallCountByWork, workCounts({ GAP_FILL_WRITE: 1 }));
});

test("an async gap-fill label is correlation only when no synchronous segment covers the stall", () => {
  const c = clock();
  const tracker = createEventLoopWorkTracker(c.now);
  const monitor = createEventLoopStallMonitor({ intervalMs: 250, thresholdMs: 1_000, now: c.now, currentWorkName: () => tracker.currentWorkName(), takeSynchronousWorkSample: () => tracker.takeSynchronousWorkSample() });
  const restoreGapFill = tracker.enter("GAP_FILL_RUN");
  tracker.withSynchronousWork("OBSERVATION_WRITE", () => c.advance(500));
  c.advance(4_250);
  monitor.sample();
  restoreGapFill();
  const snapshot = monitor.snapshot();
  assert.equal(snapshot.eventLoopMaxStallWorkName, "UNATTRIBUTED");
  assert.equal(snapshot.eventLoopMaxStallActiveWorkName, "GAP_FILL_RUN");
  assert.deepEqual(snapshot.eventLoopStallCountByWork, workCounts({ UNATTRIBUTED: 1 }));
  assert.deepEqual(snapshot.eventLoopStallCountByActiveWork, activeWorkCounts({ GAP_FILL_RUN: 1 }));
});

test("out-of-order async scope completion preserves the newest still-active work label", () => {
  const tracker = createEventLoopWorkTracker();
  const restoreA = tracker.enter("GAP_FILL_RUN");
  const restoreB = tracker.enter("RESEARCH_MANIFEST_BUILD");
  assert.equal(tracker.currentWorkName(), "RESEARCH_MANIFEST_BUILD");
  restoreA();
  assert.equal(tracker.currentWorkName(), "RESEARCH_MANIFEST_BUILD", "finishing A must not erase B");
  restoreB();
  assert.equal(tracker.currentWorkName(), null, "finishing B must not resurrect completed A");
  restoreA();
  restoreB();
  assert.equal(tracker.currentWorkName(), null, "restoring the same scope twice is harmless");
});

test("unknown active labels do not leak or become direct attribution", () => {
  const c = clock();
  const monitor = createEventLoopStallMonitor({ intervalMs: 250, thresholdMs: 1_000, now: c.now, currentWorkName: () => "KRW-BTC private" });
  c.advance(250 + 1_500);
  monitor.sample();
  assert.equal(monitor.snapshot().eventLoopMaxStallWorkName, "UNATTRIBUTED");
  assert.equal(monitor.snapshot().eventLoopMaxStallActiveWorkName, "IDLE");
  assert.deepEqual(monitor.snapshot().eventLoopStallCountByWork, workCounts({ UNATTRIBUTED: 1 }));
  assert.deepEqual(monitor.snapshot().eventLoopStallCountByActiveWork, activeWorkCounts({ IDLE: 1 }));
});

test("start is idempotent, the timer does not keep the process alive, and stop clears it", () => {
  const monitor = createEventLoopStallMonitor({ intervalMs: 5 });
  monitor.start();
  monitor.start();
  monitor.stop();
  monitor.stop();
  assert.equal(monitor.snapshot().eventLoopStallCount, 0);
});

test("a stall event carries the host I/O wait that accumulated during the stall, and null when it cannot be read", () => {
  const c = clock();
  let io = 5_000;
  const events = [];
  const monitor = createEventLoopStallMonitor({ intervalMs: 250, thresholdMs: 1_000, now: c.now, hostIoPressureMs: () => io, onStall: (e) => events.push(e) });
  monitor.start();
  c.advance(250); io += 3; monitor.sample();            // a calm tick: 3 ms of background I/O wait
  c.advance(250 + 3_000); io += 2_900; monitor.sample(); // a 3 s stall during which the disk was waited on for 2.9 s
  c.advance(250 + 2_000); io += 40; monitor.sample();   // a 2 s stall with almost no I/O wait: not the disk
  assert.deepEqual(events.map((e) => [e.durationMs, e.ioPressureDeltaMs]), [[3000, 2900], [2000, 40]]);
  monitor.stop();
});

test("without a readable I/O pressure source the stall is still recorded and the field is null; a counter that goes backwards is not trusted", () => {
  const c = clock();
  const events = [];
  const noSource = createEventLoopStallMonitor({ intervalMs: 250, thresholdMs: 1_000, now: c.now, hostIoPressureMs: () => null, onStall: (e) => events.push(e) });
  noSource.start(); c.advance(250 + 1_500); noSource.sample();
  const values = [10_000, 9_000];
  const c2 = clock();
  const backwards = createEventLoopStallMonitor({ intervalMs: 250, thresholdMs: 1_000, now: c2.now, hostIoPressureMs: () => values.shift() ?? null, onStall: (e) => events.push(e) });
  backwards.start(); c2.advance(250); backwards.sample(); c2.advance(250 + 1_500); backwards.sample();
  assert.deepEqual(events.map((e) => e.ioPressureDeltaMs), [null, null]);
  const throwing = createEventLoopStallMonitor({ intervalMs: 250, thresholdMs: 1_000, now: clock().now, hostIoPressureMs: () => { throw new Error("no proc"); } });
  assert.doesNotThrow(() => throwing.sample());
});

test("a stall event carries the CPU time the process used during the stall: computing versus not being given a CPU", () => {
  const c = clock();
  let cpu = 100;
  const events = [];
  const monitor = createEventLoopStallMonitor({ intervalMs: 250, thresholdMs: 1_000, now: c.now, processCpuMs: () => cpu, onStall: (e) => events.push(e) });
  monitor.start();
  c.advance(250); cpu += 4; monitor.sample();
  c.advance(250 + 3_000); cpu += 2_950; monitor.sample();   // 3 s stall, 2.95 s of CPU: the process was computing
  c.advance(250 + 2_000); cpu += 30; monitor.sample();      // 2 s stall, 30 ms of CPU: the process was not running
  assert.deepEqual(events.map((e) => [e.durationMs, e.cpuDeltaMs]), [[3000, 2950], [2000, 30]]);
  const none = []; const broken = createEventLoopStallMonitor({ intervalMs: 250, thresholdMs: 1_000, now: clock().now, processCpuMs: () => { throw new Error("x"); }, onStall: (e) => none.push(e) });
  assert.doesNotThrow(() => broken.sample());
});
