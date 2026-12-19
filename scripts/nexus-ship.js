#!/usr/bin/env node
"use strict";

/**
 * Wait for a PR to be merged by the release path and print the release SHA once the only CI run a host release needs has succeeded.
 *
 *   node scripts/nexus-ship.js --pr <number> [--ready] [--rerun-audit] [--recover] [--max-seconds 570]
 *
 * Reads through `gh api` (REST). Acts only on request: --ready marks a Draft PR Ready once its exact head has one completed green CI run (the
 * owner's standing pre-authorization for the author's own PRs); --rerun-audit reruns the failed jobs of a failed first-attempt audit once;
 * --recover converts to draft and back to Ready once when no audit started. It never merges, approves or releases.
 * Exit codes: 0 DONE (release SHA printed), 2 STOP (reason printed), 3 still waiting (call again), 1 usage or read error.
 */

const { execFileSync } = require("node:child_process");
const { ship } = require("./lib/nexus-ship");

const REPO = "cinamoncandy/nusa";
const gh = (args, method) => JSON.parse(execFileSync("gh", ["api", ...(method ? ["-X", method] : []), ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }) || "null");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function reader() {
  return async (n) => {
    const pr = gh([`repos/${REPO}/pulls/${n}`]);
    const head = pr.head.sha;
    const merged = pr.merged === true;
    const runs = gh([`repos/${REPO}/commits/${head}/check-runs?per_page=100`]).check_runs;
    const checks = { total: runs.length, pending: runs.filter((r) => r.status !== "completed").length, failed: runs.filter((r) => r.conclusion === "failure" || r.conclusion === "timed_out").length };
    const ciCompleted = merged ? 1 : gh([`repos/${REPO}/actions/workflows/ci.yml/runs?event=pull_request&status=completed&head_sha=${head}`]).total_count;
    const auditRuns = gh([`repos/${REPO}/actions/workflows/autopilot-deterministic-audit-release.yml/runs?per_page=30`]).workflow_runs
      .filter((r) => typeof r.display_title === "string" && r.display_title.startsWith(`audit:${n}:`) && r.display_title.endsWith(head))
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((r) => ({ id: r.id, status: r.status, conclusion: r.conclusion, attempt: r.run_attempt }));
    let mainCi = null;
    if (merged && pr.merge_commit_sha) {
      const push = gh([`repos/${REPO}/actions/workflows/ci.yml/runs?event=push&head_sha=${pr.merge_commit_sha}&per_page=5`]).workflow_runs[0];
      mainCi = push ? { status: push.status, conclusion: push.conclusion } : null;
    }
    const releases = gh([`repos/${REPO}/actions/workflows/paper-host-release.yml/runs?per_page=5`]).workflow_runs;
    const releaseRunning = releases.some((r) => r.status === "queued" || r.status === "in_progress" || r.status === "waiting" || r.status === "pending");
    return { releaseRunning, pr: { state: pr.state, merged, draft: pr.draft === true, head, mergeSha: pr.merge_commit_sha ?? null }, checks, ciCompleted, audits: auditRuns, mainCi };
  };
}

async function main(argv) {
  const flag = (name) => argv.includes(`--${name}`);
  const value = (name) => { const i = argv.indexOf(`--${name}`); return i < 0 ? undefined : argv[i + 1]; };
  const n = value("pr");
  if (!/^[0-9]{1,6}$/.test(n ?? "")) { console.error("usage: --pr <number> [--ready] [--rerun-audit] [--recover] [--max-seconds 570]"); return 1; }
  const maxSeconds = Number(value("max-seconds") ?? 570);
  if (!Number.isFinite(maxSeconds) || maxSeconds < 15 || maxSeconds > 3600) { console.error("--max-seconds must be 15 to 3600"); return 1; }
  const deps = {
    read: reader(), now: Date.now, sleep, log: (line) => console.log(line),
    act: async (name, detail) => {
      if (name === "ready") gh([`repos/${REPO}/pulls/${n}/ccr/ready_for_review`], "POST");
      else if (name === "rerun-audit") gh([`repos/${REPO}/actions/runs/${detail.runId}/rerun-failed-jobs`], "POST");
      else if (name === "recover") { gh([`repos/${REPO}/pulls/${n}/ccr/convert_to_draft`], "POST"); await sleep(15_000); gh([`repos/${REPO}/pulls/${n}/ccr/ready_for_review`], "POST"); }
    },
  };
  const result = await ship({ prNumber: Number(n), opts: { ready: flag("ready"), rerunAudit: flag("rerun-audit"), recover: flag("recover") }, maxMs: maxSeconds * 1000, deps });
  console.log(JSON.stringify({ result: result.action, reason: result.reason, head: result.head, ...(result.releaseSha ? { releaseSha: result.releaseSha } : {}), minutes: result.minutes }));
  return result.action === "DONE" ? 0 : result.action === "STOP" ? 2 : 3;
}

if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => { console.error(String(error?.message ?? error)); process.exitCode = 1; });

module.exports = { main };
