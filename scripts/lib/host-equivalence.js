"use strict";

/**
 * Is the PAPER host already running everything the expected main SHA would run?
 *
 * The Deployment Convergence Receipt used to require a successful PAPER Host Release for the EXACT main SHA. Main moves on with commits that
 * change nothing the host executes (docs, work orders, tests, app and desktop code, development tooling), and those are never released, so the
 * receipt for them could not converge (3 of the last 6 receipts failed that way). This decides equivalence conservatively: the newest successful,
 * non-stage-only host release must be an ancestor of (or equal to) the expected SHA, and every file changed since then must be classified NOT_HOST
 * by the same rules as `nexus release-need`. Anything unknown, any runtime or dependency file, a truncated file list or any missing fact means
 * NOT equivalent. It reads facts only; it never starts a release and the receipt still states which basis it used.
 */

const { judge } = require("./nexus-release-need");

const MAX_FILES = 300; // the GitHub compare API lists at most 300 files per page: a full page may be truncated, so it counts as unknown

/**
 * latestDeploy = { runId, headSha, backupSucceeded, releaseSucceeded } | null (newest successful PAPER Host Release run and its job outcomes)
 * compare = { status, files: [path] } | null (GitHub compare of headSha...expectedSha)
 */
function evaluateHostEquivalence({ expectedSha, latestDeploy, compare }) {
  const no = (reason, extra = {}) => ({ equivalent: false, reason, ...extra });
  if (!/^[0-9a-f]{40}$/i.test(expectedSha ?? "")) return no("EXPECTED_SHA_INVALID");
  if (latestDeploy == null) return no("NO_SUCCESSFUL_HOST_DEPLOYMENT");
  if (!/^[0-9a-f]{40}$/i.test(latestDeploy.headSha ?? "")) return no("HOST_SHA_INVALID");
  const base = { hostSha: latestDeploy.headSha, hostRunId: latestDeploy.runId };
  if (latestDeploy.backupSucceeded !== true || latestDeploy.releaseSucceeded !== true) return no("LATEST_RUN_DID_NOT_DEPLOY", base);
  if (latestDeploy.headSha.toLowerCase() === expectedSha.toLowerCase()) return { equivalent: true, reason: "EXACT_SHA_DEPLOYED", ...base, changedFiles: 0 };
  if (compare == null || !Array.isArray(compare.files)) return no("COMPARE_UNAVAILABLE", base);
  if (compare.status !== "ahead" && compare.status !== "identical") return no("HOST_NOT_ANCESTOR_OF_EXPECTED", { ...base, compareStatus: compare.status });
  if (compare.files.length >= MAX_FILES) return no("FILE_LIST_MAY_BE_TRUNCATED", { ...base, changedFiles: compare.files.length });
  const result = judge(compare.files);
  if (result.verdict !== "NOT_REQUIRED") return no(`HOST_RUNS_CHANGED_CODE_${result.verdict}`, { ...base, changedFiles: compare.files.length, runtimeFiles: result.runtimeFiles.slice(0, 5), unknownFiles: result.unknownFiles.slice(0, 5), dependencyFiles: result.dependencyFiles.slice(0, 5) });
  return { equivalent: true, reason: "ONLY_NON_HOST_FILES_CHANGED", ...base, changedFiles: compare.files.length };
}

module.exports = { evaluateHostEquivalence, MAX_FILES };
