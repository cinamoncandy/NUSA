"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { readClosesInSlices, GAP_FILL_READ_SLICE_MINUTES } = require("../dist/apps/cloud/src/researchCandleBackfill.js");

const MIN = 60_000;
const passthrough = (work) => work();
function storeOf(closes, calls) {
  const set = new Set(closes);
  return { read(market, intervalMs, from, to) { calls.push([from, to]); const out = []; for (let c = from; c <= to; c += MIN) if (set.has(c)) out.push({ closeTimeMs: c }); return out; } };
}

test("the sliced window read returns exactly the closes one big read returns, including slice boundaries", async () => {
  const bottom = 1_000 * MIN, top = bottom + 3_500 * MIN;
  const closes = []; for (let c = bottom; c <= top; c += MIN) if (c % (7 * MIN) !== 0) closes.push(c);
  const calls = [];
  const sliced = await readClosesInSlices(passthrough, storeOf(closes, calls), "KRW-BTC", bottom, top, async () => {});
  assert.deepEqual([...sliced].sort((a, b) => a - b), closes);
  assert.ok(calls.length >= 4, "a 3,501-minute window is read in several synchronous calls");
  for (const [from, to] of calls) assert.ok((to - from) / MIN + 1 <= GAP_FILL_READ_SLICE_MINUTES, "no single synchronous read is larger than one slice");
  for (let i = 1; i < calls.length; i += 1) assert.equal(calls[i][0], calls[i - 1][1] + MIN, "slices neither overlap nor leave a gap");
  assert.equal(calls[0][0], bottom);
  assert.equal(calls.at(-1)[1], top);
});

test("the event loop gets a turn between slices and not after the last one", async () => {
  const bottom = 0, top = 2_499 * MIN;
  let turns = 0;
  await readClosesInSlices(passthrough, storeOf([], []), "KRW-BTC", bottom, top, async () => { turns += 1; });
  assert.equal(turns, 2, "2,500 minutes is three slices of 1,000: two yields");
});

test("a window of one minute and an empty window are handled", async () => {
  const calls = [];
  const one = await readClosesInSlices(passthrough, storeOf([5 * MIN], calls), "KRW-BTC", 5 * MIN, 5 * MIN, async () => {});
  assert.deepEqual([...one], [5 * MIN]);
  assert.equal(calls.length, 1);
  const none = await readClosesInSlices(passthrough, storeOf([], []), "KRW-BTC", 6 * MIN, 5 * MIN, async () => {});
  assert.equal(none.size, 0);
});

test("the gap-fill run reads its window through the sliced helper (source pin)", () => {
  const src = fs.readFileSync("apps/cloud/src/researchCandleBackfill.ts", "utf8").replace(/\r\n/g, "\n");
  assert.match(src, /const present = await readClosesInSlices\(windowRead, store, market, bottom, top\);/);
  assert.doesNotMatch(src, /new Set\(storeRead\(\(\) => store\.read\(market, MINUTE_MS, bottom, top\)\)/);
});
