"use strict";

/**
 * NEXUS measurement helper: per-PR delivery numbers from data GitHub already holds. Pure functions, no I/O, no authority.
 * It measures time and failure counts only. PR count, code size and report count are NOT performance and are not computed here.
 */

const minutes = (from, to) => (from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 60_000) : null);

/** pr: { number, created_at, merged_at, commits, head: { ref } }; ciRuns: [{ conclusion, created_at, updated_at, head_sha }] of the PR branch. */
function summarizePr(pr, ciRuns) {
  const runs = Array.isArray(ciRuns) ? ciRuns : [];
  const failed = runs.filter((r) => r.conclusion === "failure");
  const lastGreen = runs.filter((r) => r.conclusion === "success").sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  return {
    number: pr.number,
    merged: pr.merged_at != null,
    leadMinutes: minutes(pr.created_at, pr.merged_at),
    commits: pr.commits ?? null,
    ciRuns: runs.length,
    ciFailures: failed.length,
    lastGreenCiMinutes: lastGreen ? minutes(lastGreen.created_at, lastGreen.updated_at) : null,
  };
}

const median = (values) => {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
};

/** Roll-up. `n` is always reported so a tiny sample is never mistaken for a trend. */
function summarizeAll(rows) {
  const merged = rows.filter((r) => r.merged);
  return {
    n: rows.length,
    merged: merged.length,
    medianLeadMinutes: median(merged.map((r) => r.leadMinutes)),
    maxLeadMinutes: merged.length === 0 ? null : Math.max(...merged.map((r) => r.leadMinutes ?? 0)),
    prsWithCiFailure: rows.filter((r) => r.ciFailures > 0).length,
    totalCiFailures: rows.reduce((sum, r) => sum + r.ciFailures, 0),
    medianLastGreenCiMinutes: median(rows.map((r) => r.lastGreenCiMinutes)),
  };
}

module.exports = { summarizePr, summarizeAll, median, minutes };
