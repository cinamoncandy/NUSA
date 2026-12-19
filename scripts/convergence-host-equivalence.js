#!/usr/bin/env node
"use strict";

/**
 * Prints one JSON line: is the PAPER host equivalent to --expected (see lib/host-equivalence.js)? Reads through `gh api` (REST) only.
 *   node scripts/convergence-host-equivalence.js --expected <40-char sha>
 * Exit 0 always when it could evaluate (the answer is in the JSON); 1 on usage error. Any read failure prints equivalent=false.
 */

const { execFileSync } = require("node:child_process");
const { evaluateHostEquivalence } = require("./lib/host-equivalence");

const REPO = process.env.GITHUB_REPOSITORY || "cinamoncandy/nusa";
const gh = (path) => JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));

function readFacts(expectedSha) {
  const runs = gh(`repos/${REPO}/actions/workflows/paper-host-release.yml/runs?status=success&per_page=10`).workflow_runs
    .filter((r) => r.status === "completed" && r.conclusion === "success")
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const newest = runs[0];
  if (newest === undefined) return { expectedSha, latestDeploy: null, compare: null };
  const jobs = gh(`repos/${REPO}/actions/runs/${newest.id}/jobs?per_page=30`).jobs;
  const ok = (prefix) => jobs.some((j) => j.name.startsWith(prefix) && j.conclusion === "success");
  const latestDeploy = { runId: newest.id, headSha: newest.head_sha, backupSucceeded: ok("Back up"), releaseSucceeded: ok("Release exact-main") };
  let compare = null;
  if (newest.head_sha.toLowerCase() !== expectedSha.toLowerCase()) {
    const c = gh(`repos/${REPO}/compare/${newest.head_sha}...${expectedSha}?per_page=100`);
    compare = { status: c.status, files: (c.files ?? []).map((f) => f.filename) };
  }
  return { expectedSha, latestDeploy, compare };
}

function main(argv) {
  const i = argv.indexOf("--expected");
  const expected = i < 0 ? "" : argv[i + 1] ?? "";
  if (!/^[0-9a-fA-F]{40}$/.test(expected)) { console.error("usage: --expected <40-char sha>"); return 1; }
  let result;
  try { result = evaluateHostEquivalence(readFacts(expected)); } catch (error) { result = { equivalent: false, reason: "EVALUATION_FAILED" }; }
  console.log(JSON.stringify(result));
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { main };
