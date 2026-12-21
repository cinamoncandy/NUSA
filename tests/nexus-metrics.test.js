"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { summarizePr, summarizeAll, median, minutes } = require("../scripts/lib/nexus-metrics");

const pr = { number: 7, created_at: "2026-12-16T15:03:26Z", merged_at: "2026-12-16T15:22:54Z", commits: 2, head: { ref: "x" } };
const runs = [
  { conclusion: "failure", created_at: "2026-12-16T15:03:32Z", updated_at: "2026-12-16T15:07:20Z" },
  { conclusion: "success", created_at: "2026-12-16T15:12:31Z", updated_at: "2026-12-16T15:19:57Z" },
];

test("one PR: lead time, commits, CI failures and the last green CI duration", () => {
  assert.deepEqual(summarizePr(pr, runs), { number: 7, merged: true, leadMinutes: 19, commits: 2, ciRuns: 2, ciFailures: 1, lastGreenCiMinutes: 7 });
});

test("an unmerged PR and missing CI data stay null, never zero", () => {
  const row = summarizePr({ ...pr, merged_at: null }, undefined);
  assert.deepEqual([row.merged, row.leadMinutes, row.ciRuns, row.lastGreenCiMinutes], [false, null, 0, null]);
  assert.equal(minutes(null, "2026-12-16T15:03:26Z"), null);
});

test("roll-up reports the sample size, medians and failure counts", () => {
  const rows = [summarizePr(pr, runs), summarizePr({ ...pr, number: 8, merged_at: "2026-12-16T16:03:26Z" }, [runs[1]])];
  const all = summarizeAll(rows);
  assert.deepEqual([all.n, all.merged, all.prsWithCiFailure, all.totalCiFailures, all.maxLeadMinutes], [2, 2, 1, 1, 60]);
  assert.equal(all.medianLeadMinutes, 40);
  assert.equal(summarizeAll([]).medianLeadMinutes, null);
});

test("median handles odd, even and empty input", () => {
  assert.deepEqual([median([3, 1, 2]), median([1, 2, 3, 4]), median([])], [2, 3, null]);
});
