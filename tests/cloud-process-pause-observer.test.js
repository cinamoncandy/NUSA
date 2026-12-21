"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { constants } = require("node:perf_hooks");
const { createProcessPauseObserver } = require("../dist/apps/cloud/src/processPauseObserver.js");

const MAJOR = constants.NODE_PERFORMANCE_GC_MAJOR; const MINOR = constants.NODE_PERFORMANCE_GC_MINOR;
const NON_MINOR = [constants.NODE_PERFORMANCE_GC_INCREMENTAL, constants.NODE_PERFORMANCE_GC_WEAKCB].filter(Number.isInteger);
const heap = () => ({ used_heap_size: 300 * 1_048_576, heap_size_limit: 2048 * 1_048_576 });

test("major and minor pauses are counted apart and the last major time is kept", () => {
  const o = createProcessPauseObserver({ heapStats: heap });
  o.record(MINOR, 3.4, 10); o.record(MINOR, 9.6, 20); o.record(MAJOR, 450.2, 30); o.record(MAJOR, 120, 40);
  assert.deepEqual(o.snapshot(), { gcMajorCount: 2, gcMajorTotalMs: 570, gcMajorMaxMs: 450, gcMinorCount: 2, gcMinorTotalMs: 13, gcMinorMaxMs: 10, lastMajorGcAt: 40, heapUsedMb: 300, heapLimitMb: 2048 });
});

test("nothing seen is zero and null, and bad durations are ignored", () => {
  const o = createProcessPauseObserver({ heapStats: heap });
  o.record(MAJOR, -5, 1); o.record(MAJOR, NaN, 2);
  const s = o.snapshot();
  assert.deepEqual([s.gcMajorCount, s.gcMinorCount, s.lastMajorGcAt], [0, 0, null]);
  assert.ok(Object.values(s).every((v) => v === null || Number.isSafeInteger(v)), "whole numbers only");
});

test("incremental, weak callback, and unknown GC kinds are not mislabeled as minor", () => {
  const o = createProcessPauseObserver({ heapStats: heap });
  for (const kind of [...NON_MINOR, -1, 999]) o.record(kind, 20, 30);
  assert.equal(o.snapshot().gcMinorCount, 0);
  assert.equal(o.snapshot().gcMinorTotalMs, 0);
});

test("entries from the observer are recorded, and a failing observer never throws into the runtime", () => {
  let feed;
  const o = createProcessPauseObserver({ now: () => 777, heapStats: heap, createObserver: (on) => { feed = on; return { observe() {}, disconnect() {} }; } });
  o.start(); feed([{ duration: 200, detail: { kind: MAJOR } }, { duration: 4, detail: { kind: MINOR } }]);
  assert.deepEqual([o.snapshot().gcMajorMaxMs, o.snapshot().gcMinorCount, o.snapshot().lastMajorGcAt], [200, 1, 777]);
  const broken = createProcessPauseObserver({ heapStats: heap, createObserver: () => { throw new Error("no gc entries here"); } });
  assert.doesNotThrow(() => { broken.start(); broken.stop(); });
  assert.equal(broken.snapshot().gcMajorCount, 0);
});

test("the real observer starts and stops in this Node without error", () => {
  const o = createProcessPauseObserver(); o.start(); o.stop();
  assert.ok(o.snapshot().heapLimitMb > 0);
});
