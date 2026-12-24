#!/usr/bin/env node
"use strict";

/**
 * Read-only check of a PAPER Host Release run: did the run receive the SHA the owner was told to use?
 *
 *   node scripts/nexus-release-check.js --expected <40-char sha> [--run <run id>]
 *
 * Without --run it reads the newest run of paper-host-release.yml. Reads the Build job log through `gh api` only.
 * Exit codes: 0 MATCH, 2 not a match (reason printed), 1 usage or read error. It never starts, cancels or reruns anything.
 */

const { execFileSync } = require("node:child_process");
const { judgeSource } = require("./lib/nexus-release-check");

const REPO = "cinamoncandy/nusa";
const gh = (args) => execFileSync("gh", ["api", ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

function main(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 2) flags[argv[i].replace(/^--/, "")] = argv[i + 1];
  if (!flags.expected) { console.error("usage: --expected <sha> [--run <id>]"); return 1; }
  const runId = flags.run ?? gh([`repos/${REPO}/actions/workflows/paper-host-release.yml/runs?per_page=1`, "--jq", ".workflow_runs[0].id"]).trim();
  const jobId = gh([`repos/${REPO}/actions/runs/${runId}/jobs`, "--jq", ".jobs[0].id"]).trim();
  const verdict = judgeSource(flags.expected, gh([`repos/${REPO}/actions/jobs/${jobId}/logs`]));
  console.log(JSON.stringify({ runId, ...verdict }, null, 2));
  return verdict.verdict === "MATCH" ? 0 : 2;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) { console.error(String(error?.message ?? error)); process.exitCode = 1; }
}

module.exports = { main };
