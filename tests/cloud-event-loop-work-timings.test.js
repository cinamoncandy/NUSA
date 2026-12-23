"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createEventLoopWorkTracker } = require("../dist/apps/cloud/src/eventLoopStallMonitor.js");

function clock() { let t = 0; return { now: () => t, advance: (ms) => { t += ms; } }; }

test("synchronous segments are timed by their own label and the async operation around them", () => {
  const c = clock();
  const tracker = createEventLoopWorkTracker(c.now);
  const restore = tracker.enter("GAP_FILL_RUN");
  tracker.withSynchronousWork("RESEARCH_STORE_READ", () => c.advance(40));
  tracker.withSynchronousWork("RESEARCH_STORE_READ", () => c.advance(300));
  restore();
  const manifest = tracker.enter("RESEARCH_MANIFEST_BUILD");
  tracker.withSynchronousWork("RESEARCH_STORE_READ", () => c.advance(1200));
  manifest();
  tracker.withSynchronousWork("OBSERVATION_WRITE", () => c.advance(5));
  const t = tracker.workTimings();
  assert.deepEqual(t.RESEARCH_STORE_READ.GAP_FILL_RUN, { count: 2, totalMs: 340, maxMs: 300, over50Ms: 1, over250Ms: 1, over1000Ms: 0 });
  assert.deepEqual(t.RESEARCH_STORE_READ.RESEARCH_MANIFEST_BUILD, { count: 1, totalMs: 1200, maxMs: 1200, over50Ms: 1, over250Ms: 1, over1000Ms: 1 });
  assert.deepEqual(t.OBSERVATION_WRITE.IDLE, { count: 1, totalMs: 5, maxMs: 5, over50Ms: 0, over250Ms: 0, over1000Ms: 0 });
});

test("a nested segment is attributed to the enclosing synchronous label; timings survive the monitor's per-sample reset", () => {
  const c = clock();
  const tracker = createEventLoopWorkTracker(c.now);
  tracker.withSynchronousWork("GAP_FILL_WRITE", () => { c.advance(10); tracker.withSynchronousWork("RESEARCH_STORE_READ", () => c.advance(60)); });
  assert.deepEqual(tracker.takeSynchronousWorkSample(), { workName: "GAP_FILL_WRITE", durationMs: 70 });
  assert.equal(tracker.takeSynchronousWorkSample(), null, "the sample resets");
  const t = tracker.workTimings();
  assert.equal(t.RESEARCH_STORE_READ.GAP_FILL_WRITE.count, 1, "cumulative timings do not reset");
  assert.equal(t.GAP_FILL_WRITE.IDLE.maxMs, 70);
});

test("a failing segment is still timed and its error still reaches the caller; unknown labels are not recorded", () => {
  const c = clock();
  const tracker = createEventLoopWorkTracker(c.now);
  assert.throws(() => tracker.withSynchronousWork("RESEARCH_STORE_READ", () => { c.advance(20); throw new Error("boom"); }), /boom/);
  assert.equal(tracker.workTimings().RESEARCH_STORE_READ.IDLE.count, 1);
  tracker.withSynchronousWork("market KRW-BTC", () => c.advance(99));
  assert.deepEqual(Object.keys(tracker.workTimings()), ["RESEARCH_STORE_READ"]);
});

test("source pins: the runtime puts the timings into /health and the server keeps only fixed labels and six whole numbers", () => {
  const runtime = fs.readFileSync("apps/cloud/src/runtime.ts", "utf8").replace(/\r\n/g, "\n");
  assert.match(runtime, /\.\.\.stallMonitor\.snapshot\(\),\n\s*eventLoopWorkTimings: workTracker\.workTimings\(\),/);
  const server = fs.readFileSync("apps/cloud/src/server.ts", "utf8").replace(/\r\n/g, "\n");
  assert.match(server, /for \(const work of EVENT_LOOP_WORK_NAMES\)/);
  assert.match(server, /for \(const active of EVENT_LOOP_ACTIVE_WORK_NAMES\)/);
  assert.match(server, /fields\.every\(\(f\) => Number\.isSafeInteger\(t\[f\]\) && Number\(t\[f\]\) >= 0\)/);
});

test("measurement labels (2026-12-15): the receipt check and the experiment candle reads have their own fixed labels", () => {
  const { EVENT_LOOP_WORK_NAMES } = require("../dist/apps/cloud/src/eventLoopStallMonitor.js");
  assert.ok(EVENT_LOOP_WORK_NAMES.includes("RESEARCH_RECEIPT_VERIFY"));
  assert.ok(EVENT_LOOP_WORK_NAMES.includes("RESEARCH_EXPERIMENT_READ"));
  assert.ok(EVENT_LOOP_WORK_NAMES.includes("MARKET_STRUCTURE_INGEST"), "the market structure refresh is labelled, not UNATTRIBUTED");
  assert.ok(EVENT_LOOP_WORK_NAMES.includes("GAP_FILL_WINDOW_READ") && EVENT_LOOP_WORK_NAMES.includes("RESEARCH_ABSENCE_LIST"));
  assert.ok(EVENT_LOOP_WORK_NAMES.includes("RESEARCH_EDGE_READ") && EVENT_LOOP_WORK_NAMES.includes("RESEARCH_PAGE_READ"));
  assert.ok(["RESEARCH_MANIFEST_DERIVE", "RESEARCH_MATERIAL_REFS", "RESEARCH_MATERIAL_VERIFY"].every((name) => EVENT_LOOP_WORK_NAMES.includes(name)), "the manifest build is split into derive, receipt list and receipt verify");
  assert.ok(["RESEARCH_BASE_SLICE_READ", "RESEARCH_BARS_READ"].every((name) => EVENT_LOOP_WORK_NAMES.includes(name)), "the base slice read and the bar read are labelled apart");
  assert.ok(["RESEARCH_VALIDATE_READ", "RESEARCH_SERIES_STATS_READ", "RESEARCH_MANIFEST_META_READ"].every((name) => EVENT_LOOP_WORK_NAMES.includes(name)), "the remaining build read sites are labelled apart");
  const c = clock();
  const tracker = createEventLoopWorkTracker(c.now);
  tracker.withSynchronousWork("RESEARCH_RECEIPT_VERIFY", () => c.advance(1500));
  tracker.withSynchronousWork("RESEARCH_EXPERIMENT_READ", () => c.advance(300));
  const t = tracker.workTimings();
  assert.equal(t.RESEARCH_RECEIPT_VERIFY.IDLE.over1000Ms, 1);
  assert.equal(t.RESEARCH_EXPERIMENT_READ.IDLE.over250Ms, 1);
  const read = (f) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");
  assert.match(read("apps/cloud/src/researchCandleBackfill.ts"), /verifyRead\(\(\) => store\.read!\(market, MINUTE_MS, targetStart, end\)\)/);
  assert.match(read("apps/cloud/src/researchCandleBackfill.ts"), /verifyRead\(\(\) => store\.hasMaterialCoverage!/);
  assert.match(read("apps/cloud/src/researchExperimentComposition.ts"), /withSynchronousWork\("RESEARCH_EXPERIMENT_READ"/);
  assert.match(read("apps/cloud/src/researchExperimentComposition.ts"), /candles: experimentBars, holdout/);
});
