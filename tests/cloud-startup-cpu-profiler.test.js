"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { summarizeCpuProfile, createStartupCpuProfiler, shortScriptName } = require("../dist/apps/cloud/src/startupCpuProfiler.js");

const frame = (functionName, url, lineNumber) => ({ functionName, url, lineNumber });
// root -> main(app) -> heavy(app) ; root -> (idle) ; main -> node internal
const profile = () => ({
  startTime: 0, endTime: 130_000_000,
  nodes: [
    { id: 1, callFrame: frame("(root)", "", 0), children: [2, 5] },
    { id: 2, callFrame: frame("main", "file:///srv/nusa/dist/apps/cloud/src/runtime.js", 9), children: [3, 4] },
    { id: 3, callFrame: frame("heavyLoop", "file:///srv/nusa/dist/packages/storage/src/heavy.js", 41) },
    { id: 4, callFrame: frame("hash", "node:internal/crypto", 3) },
    { id: 5, callFrame: frame("(idle)", "", 0) },
  ],
  // each sample lasts the following delta (1 s); 70 s in heavy, 5 s in hash, 55 s idle; minute buckets by elapsed time
  samples: [...Array(70).fill(3), ...Array(5).fill(4), ...Array(55).fill(5)],
  timeDeltas: Array(131).fill(1_000_000),
});

test("busiest functions are ranked by own time and by inclusive application time, idle is not busy", () => {
  const s = summarizeCpuProfile(profile());
  assert.equal(s.idleMs + s.busyMs, 130_000);
  assert.equal(s.busyMs, 75_000);
  assert.equal(s.topSelf[0].fn, "heavyLoop");
  assert.equal(s.topSelf[0].ms, 70_000);
  assert.equal(s.topSelf[0].file, "packages/storage/src/heavy.js");
  assert.equal(s.topSelf[0].line, 42);
  assert.deepEqual(s.topInclusiveApp.map((e) => [e.fn, e.ms]), [["main", 75_000], ["heavyLoop", 70_000]]);
  assert.equal(s.busyMsPerMinute.length, 2);
  assert.ok(s.busyMsPerMinute[0] > s.busyMsPerMinute[1]);
});

test("function and file text cannot carry anything but plain characters", () => {
  const p = profile();
  p.nodes[2] = { id: 3, callFrame: frame("evil\nname\"{secret}", "file:///x/dist/a b.js?token=abc", 0) };
  const s = summarizeCpuProfile(p);
  assert.match(s.topSelf[0].fn, /^[A-Za-z0-9_$./@<>() ?-]*$/);
  assert.equal(shortScriptName("file:///x/dist/a.js?token=abc#h"), "a.js");
});

test("the profiler starts, stops after its window, reports once, and fails open", async () => {
  const calls = []; let summary = 0; let timerFn; let unavailable = 0;
  const fake = {
    connect() { calls.push("connect"); }, disconnect() { calls.push("disconnect"); },
    post(method, params, cb) { calls.push(method); cb(null, method === "Profiler.stop" ? { profile: profile() } : {}); },
  };
  const p = createStartupCpuProfiler({
    createSession: () => fake, onSummary: () => { summary += 1; }, onUnavailable: () => { unavailable += 1; },
    setTimer: (fn) => { timerFn = fn; return { unref() {} }; }, clearTimer: () => {},
  });
  p.start(); await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, ["connect", "Profiler.enable", "Profiler.setSamplingInterval", "Profiler.start"]);
  timerFn(); await new Promise((r) => setImmediate(r)); p.stop(); await new Promise((r) => setImmediate(r));
  assert.equal(summary, 1); assert.equal(unavailable, 0);
  assert.equal(calls.at(-1), "disconnect");

  let down = 0;
  createStartupCpuProfiler({ createSession: () => ({ connect() { throw new Error("no inspector"); } }), onSummary() {}, onUnavailable: () => { down += 1; } }).start();
  assert.equal(down, 1);
});
