"use strict";

/**
 * Wait-and-advance logic for "get this PR merged and tell me the release SHA", written once so it is not improvised as a hand-made
 * polling loop for every PR. Measured on 2026-12-19: 26 percent of Bash calls were wait loops, two audit runs failed because a
 * draft toggle was made right after CI completed (the audit starts by itself from the CI completion), and the release SHA was given
 * on average 14 minutes after the only CI run a release needs (ci.yml on main) had succeeded.
 *
 * Pure decision function plus a loop with injected reads, actions, clock and sleep (so it is testable without GitHub).
 * It never merges, approves or releases, and never converts a PR back to draft unless asked with `recover`.
 */

const SETTLE_MS = 20_000; // after the last check completed: the completed-run listing needs a moment before Ready is safe
const NO_AUDIT_GRACE_MS = 120_000; // an audit run for the head normally starts within seconds of CI completion or Ready

/**
 * state = {
 *   pr: { state, merged, draft, head, mergeSha },
 *   checks: { total, pending, failed },          // check runs of the current head
 *   ciCompleted: number,                          // completed ci.yml pull_request runs listed for the current head
 *   audits: [{ id, status, conclusion, attempt }],// audit runs for this PR and head
 *   mainCi: { status, conclusion } | null,        // ci.yml push run of the merge commit (only read after merge)
 *   sinceCiMs: number | null,                     // time since the head's CI was first seen complete by this loop
 *   releaseRunning: boolean,                      // a PAPER Host Release run is queued or in progress (its backup lasts about 15 minutes)
 * }
 * opts = { ready, rerunAudit, recover }
 */
function decide(state, opts = {}) {
  const { pr, checks, audits } = state;
  if (pr.merged) {
    if (state.mainCi == null || state.mainCi.status !== "completed") return { action: "WAIT", reason: "MAIN_CI_RUNNING" };
    if (state.mainCi.conclusion === "success") return { action: "DONE", reason: "RELEASE_SHA_READY", releaseSha: pr.mergeSha };
    return { action: "STOP", reason: "MAIN_CI_FAILED" };
  }
  if (pr.state !== "open") return { action: "STOP", reason: "PR_CLOSED" };
  if (checks.failed > 0) return { action: "STOP", reason: "CI_FAILED" };
  if (checks.total === 0 || checks.pending > 0) return { action: "WAIT", reason: "CI_RUNNING" };
  if (state.ciCompleted === 0) return { action: "WAIT", reason: "CI_LISTING" };
  if (state.ciCompleted > 1) return { action: "STOP", reason: "CI_RUNS_AMBIGUOUS" };
  const latestAudit = audits.length === 0 ? null : audits[audits.length - 1];
  // An audit run for this head owns the PR from here on: do not touch draft state, labels or the head while it runs.
  if (latestAudit !== null && latestAudit.status !== "completed") return { action: "WAIT", reason: "AUDIT_RUNNING" };
  if (latestAudit !== null && latestAudit.conclusion === "success") return { action: "WAIT", reason: "AUDIT_PASSED_MERGE_PENDING" };
  if (latestAudit !== null) {
    if (opts.rerunAudit && latestAudit.attempt === 1) return { action: "RERUN_AUDIT", reason: "AUDIT_FAILED_FIRST_ATTEMPT", runId: latestAudit.id };
    return { action: "STOP", reason: "AUDIT_FAILED" };
  }
  // A merge moves protected main, and a host release that finds main moved after its backup is skipped (SKIPPED_MAIN_MOVED, 2026-12-19: the
  // owner's 16-minute backup was wasted). While a release runs, nothing here marks a PR Ready or recovers one.
  if (state.releaseRunning === true && (pr.draft || opts.recover) && latestAudit === null) return { action: "WAIT", reason: "RELEASE_IN_PROGRESS" };
  if (pr.draft) {
    if (!opts.ready) return { action: "STOP", reason: "NEEDS_READY" };
    if (state.sinceCiMs === null || state.sinceCiMs < SETTLE_MS) return { action: "WAIT", reason: "SETTLING" };
    return { action: "READY", reason: "CI_COMPLETE_ONCE" };
  }
  if (state.sinceCiMs !== null && state.sinceCiMs < NO_AUDIT_GRACE_MS) return { action: "WAIT", reason: "AUDIT_STARTING" };
  if (opts.recover) return { action: "RECOVER", reason: "NO_AUDIT_STARTED" };
  return { action: "STOP", reason: "NO_AUDIT_STARTED" };
}

/**
 * Polls until the PR is merged and the main CI of the merge commit has succeeded (DONE), a stop condition holds, or maxMs passes.
 * deps = { read(prNumber, head?), act(name, detail), now(), sleep(ms), log(line) }
 */
async function ship({ prNumber, opts = {}, maxMs = 570_000, pollMs = 15_000, deps }) {
  const started = deps.now();
  let ciSeenAt = null; let ciSeenHead = null; let lastKey = "";
  for (;;) {
    const state = await deps.read(prNumber);
    if (ciSeenHead !== state.pr.head) { ciSeenHead = state.pr.head; ciSeenAt = null; } // a new head (for example an automatic merge of main) starts again
    const ciDone = !state.pr.merged && state.checks.total > 0 && state.checks.pending === 0 && state.checks.failed === 0 && state.ciCompleted >= 1;
    if (ciDone && ciSeenAt === null) ciSeenAt = deps.now();
    if (!ciDone) ciSeenAt = null;
    const decision = decide({ ...state, sinceCiMs: ciSeenAt === null ? null : deps.now() - ciSeenAt }, opts);
    const key = `${state.pr.head.slice(0, 8)}:${decision.action}:${decision.reason}`;
    if (key !== lastKey) { deps.log(JSON.stringify({ at: new Date(deps.now()).toISOString().slice(11, 19), head: state.pr.head.slice(0, 8), ...decision })); lastKey = key; }
    if (decision.action === "DONE" || decision.action === "STOP") return { ...decision, head: state.pr.head, minutes: Math.round((deps.now() - started) / 60_000) };
    if (decision.action === "READY") { await deps.act("ready", {}); ciSeenAt = deps.now(); } // the audit grace period starts again at Ready
    if (decision.action === "RERUN_AUDIT") await deps.act("rerun-audit", { runId: decision.runId });
    if (decision.action === "RECOVER") { await deps.act("recover", {}); ciSeenAt = deps.now(); }
    if (deps.now() - started >= maxMs) return { action: "WAIT", reason: "STILL_WAITING", head: state.pr.head, minutes: Math.round((deps.now() - started) / 60_000) };
    await deps.sleep(pollMs);
  }
}

module.exports = { decide, ship, SETTLE_MS, NO_AUDIT_GRACE_MS };
