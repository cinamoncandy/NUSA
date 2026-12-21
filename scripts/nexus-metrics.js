#!/usr/bin/env node
"use strict";

/**
 * Read-only delivery numbers for a list of PRs (lead time created to merged, commits, CI failures, last green CI time).
 *   node scripts/nexus-metrics.js --prs 3585,3587,3590
 * Uses `gh api` reads only. Exit 0 on success, 1 on usage or read error.
 */

const { execFileSync } = require("node:child_process");
const { summarizePr, summarizeAll } = require("./lib/nexus-metrics");

const REPO = "cinamoncandy/nusa";
const gh = (path) => JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));

function main(argv) {
  const index = argv.indexOf("--prs");
  const numbers = (index < 0 ? "" : argv[index + 1] ?? "").split(",").filter((n) => /^[0-9]{1,6}$/.test(n));
  if (numbers.length === 0) { console.error("usage: --prs 3585,3587"); return 1; }
  const rows = numbers.map((n) => {
    const pr = gh(`repos/${REPO}/pulls/${n}`);
    const ci = gh(`repos/${REPO}/actions/workflows/ci.yml/runs?branch=${encodeURIComponent(pr.head.ref)}&event=pull_request&per_page=50`);
    return summarizePr(pr, ci.workflow_runs);
  });
  console.log(JSON.stringify({ rows, summary: summarizeAll(rows) }, null, 2));
  return 0;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) { console.error(String(error?.message ?? error)); process.exitCode = 1; }
}

module.exports = { main };
