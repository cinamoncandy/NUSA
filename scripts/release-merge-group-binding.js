#!/usr/bin/env node
"use strict";

// Binds a GitHub merge_group event to one exact, already-audited pull request.
// The caller fetches every value from GitHub; this module performs no writes.
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

const SHA = /^[0-9a-f]{40}$/i;
const AUTH_CONTEXT = "nusa/release-authorized";
const RELEASE_APP = "nusa-release-authority[bot]";
const WORKFLOW_NAME = "Autopilot Deterministic Audit Release";
const WORKFLOW_PATH = ".github/workflows/autopilot-deterministic-audit-release.yml";

function reject(code) {
  throw new Error(code);
}

function parseQueueRef(ref) {
  const match = /^refs\/heads\/gh-readonly-queue\/main\/pr-([1-9][0-9]*)-([0-9a-f]{7,40})$/i.exec(String(ref || ""));
  if (!match) reject("QUEUE_REF_INVALID_OR_NOT_SINGLE_PR");
  const number = Number(match[1]);
  if (!Number.isSafeInteger(number) || number <= 0) reject("PR_NUMBER_INVALID");
  return number;
}

function flattenIssues(input) {
  if (!Array.isArray(input)) reject("OPEN_ISSUES_INVALID");
  return input.flatMap((item) => Array.isArray(item) ? item : [item]);
}

function hasP0Blocker(issues, closingIssueNumbers) {
  const critical = flattenIssues(issues)
    .filter((issue) => issue && !issue.pull_request && issue.state === "open" &&
      /^P0(?:\s|:)/i.test(String(issue.title || "")) && /\bRefs\s+#903\b/i.test(String(issue.body || "")));
  const closingReferences = new Set(closingIssueNumbers);
  return critical.some((issue) => !closingReferences.has(issue.number));
}

function bindMergeGroup(input) {
  const value = input || {};
  const event = value.event || {};
  const group = event.merge_group || {};
  const repository = value.repository;
  if (event.action !== "checks_requested" || !repository || !/^[^/]+\/[^/]+$/.test(repository)) reject("EVENT_INVALID");
  if (event.repository?.full_name !== repository) reject("REPOSITORY_MISMATCH");
  const prNumber = parseQueueRef(group.head_ref);
  const groupSha = group.head_sha;
  const baseSha = group.base_sha;
  if (group.base_ref !== "refs/heads/main" || !SHA.test(String(groupSha || "")) || !SHA.test(String(baseSha || ""))) reject("GROUP_IDENTITY_INVALID");
  if (group.head_commit && typeof group.head_commit === "object") {
    const eventCommit = group.head_commit.id || group.head_commit.sha;
    if (eventCommit && eventCommit.toLowerCase() !== groupSha.toLowerCase()) reject("EVENT_HEAD_COMMIT_MISMATCH");
  }
  const pr = value.pullRequest || {};
  if (Number(pr.number) !== prNumber || pr.state !== "open" || pr.draft !== false) reject("PULL_REQUEST_NOT_RELEASEABLE");
  if (pr.base?.repo?.full_name !== repository || pr.base?.ref !== "main" || pr.base?.sha !== baseSha) reject("PULL_REQUEST_BASE_MISMATCH");
  const headSha = pr.head?.sha;
  if (!SHA.test(String(headSha || "")) || !Array.isArray(pr.labels) || pr.labels.some((label) => !label || typeof label.name !== "string")) reject("PULL_REQUEST_SHAPE_INVALID");
  if (pr.labels.some((label) => label.name.toLowerCase() === "hold")) reject("PULL_REQUEST_HOLD");
  if (value.currentMainSha !== baseSha) reject("STALE_MAIN_BASE");
  const commit = value.groupCommit || {};
  if (commit.sha !== groupSha || !Array.isArray(commit.parents) || commit.parents.length !== 2 ||
      commit.parents[0]?.sha !== baseSha || commit.parents[1]?.sha !== headSha) reject("GROUP_PARENTS_MISMATCH");
  if (!Array.isArray(value.statuses)) reject("ADMISSION_STATUS_INVALID");
  const latest = value.statuses.filter((status) => status && status.context === AUTH_CONTEXT).sort((a, b) => Number(a.id) - Number(b.id)).at(-1);
  if (!latest || !Number.isSafeInteger(latest.id) || latest.id <= 0 || latest.state !== "success" ||
      latest.creator?.login !== RELEASE_APP || latest.description !== "canonical Audit PASS; pr=" + prNumber + "; base=" + baseSha) reject("ADMISSION_STATUS_NOT_CURRENT");
  // The canonical Release run is waiting for this merge-group check and the
  // resulting queue merge, so its live run is expected to still be in_progress.
  const releaseRunActive = value.releaseRun?.status === "in_progress" &&
    (value.releaseRun?.conclusion === null || value.releaseRun?.conclusion === undefined);
  const releaseRunFinishedSuccessfully = value.releaseRun?.status === "completed" && value.releaseRun?.conclusion === "success";
  if (!value.releaseRun || value.releaseRun.name !== WORKFLOW_NAME || value.releaseRun.path !== WORKFLOW_PATH ||
      value.releaseRun.event !== "repository_dispatch" || (!releaseRunActive && !releaseRunFinishedSuccessfully) ||
      value.releaseRun.repository?.full_name !== repository ||
      latest.target_url !== value.releaseRun.html_url) reject("ADMISSION_RUN_INVALID");
  if (value.closingIssueReferencesComplete !== true || !Array.isArray(value.closingIssueNumbers) ||
      value.closingIssueNumbers.length > 100 ||
      value.closingIssueNumbers.some((number) => !Number.isSafeInteger(number) || number <= 0)) reject("CLOSING_ISSUE_REFERENCE_LIST_INCOMPLETE");
  if (!Array.isArray(value.openIssues) || hasP0Blocker(value.openIssues, value.closingIssueNumbers)) reject("CANONICAL_P0_BLOCKER");
  if (!Number.isSafeInteger(value.unresolvedReviewThreadCount) || value.unresolvedReviewThreadCount !== 0) reject("UNRESOLVED_REVIEW_THREADS");
  return Object.freeze({ prNumber, prHeadSha: headSha, groupSha, auditedBase: baseSha });
}

function ghJson(route, args = []) {
  const output = execFileSync("gh", ["api", route, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return JSON.parse(output);
}

function main() {
  const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const repository = process.env.GITHUB_REPOSITORY;
  const group = event.merge_group || {};
  const prNumber = parseQueueRef(group.head_ref);
  const pr = ghJson("repos/" + repository + "/pulls/" + prNumber);
  const main = ghJson("repos/" + repository + "/branches/main");
  const groupCommit = ghJson("repos/" + repository + "/commits/" + group.head_sha);
  const statuses = ghJson("repos/" + repository + "/commits/" + pr.head.sha + "/statuses?per_page=100");
  const latest = statuses.filter((status) => status && status.context === AUTH_CONTEXT).sort((a, b) => Number(a.id) - Number(b.id)).at(-1);
  if (!latest || typeof latest.target_url !== "string") reject("ADMISSION_TARGET_MISSING");
  const target = new URL(latest.target_url);
  const runPrefix = "/" + repository + "/actions/runs/";
  if (target.origin !== process.env.GITHUB_SERVER_URL || !target.pathname.startsWith(runPrefix)) reject("ADMISSION_TARGET_INVALID");
  const runId = target.pathname.slice(runPrefix.length);
  if (!/^[1-9][0-9]*$/.test(runId)) reject("ADMISSION_RUN_ID_INVALID");
  const releaseRun = ghJson("repos/" + repository + "/actions/runs/" + runId);
  const issueOutput = execFileSync("gh", ["api", "--paginate", "--slurp", "repos/" + repository + "/issues?state=open&per_page=100"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const openIssues = JSON.parse(issueOutput);
  const owner = repository.split("/")[0];
  const name = repository.split("/")[1];
  const query = "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){nodes{isResolved} pageInfo{hasNextPage}} closingIssuesReferences(first:100){nodes{number} pageInfo{hasNextPage}}}}}";
  const threadResult = ghJson("graphql", ["-f", "query=" + query, "-f", "owner=" + owner, "-f", "name=" + name, "-F", "number=" + prNumber]);
  const reviewThreads = threadResult.data?.repository?.pullRequest?.reviewThreads;
  if (!reviewThreads || reviewThreads.pageInfo?.hasNextPage) reject("REVIEW_THREAD_LIST_INCOMPLETE");
  const unresolvedReviewThreadCount = reviewThreads.nodes.filter((thread) => thread && thread.isResolved === false).length;
  const closingIssueReferences = threadResult.data?.repository?.pullRequest?.closingIssuesReferences;
  if (!closingIssueReferences || closingIssueReferences.pageInfo?.hasNextPage !== false ||
      !Array.isArray(closingIssueReferences.nodes) || closingIssueReferences.nodes.length > 100 ||
      closingIssueReferences.nodes.some((issue) => !issue || !Number.isSafeInteger(issue.number) || issue.number <= 0)) reject("CLOSING_ISSUE_REFERENCE_LIST_INCOMPLETE");
  const closingIssueNumbers = closingIssueReferences.nodes.map((issue) => issue.number);
  const result = bindMergeGroup({
    event,
    repository,
    pullRequest: pr,
    currentMainSha: main.commit?.sha,
    groupCommit,
    statuses,
    releaseRun,
    openIssues,
    closingIssueReferencesComplete: true,
    closingIssueNumbers,
    unresolvedReviewThreadCount
  });
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT,
      "pr_number=" + result.prNumber + "\n" +
      "pr_head_sha=" + result.prHeadSha + "\n" +
      "group_sha=" + result.groupSha + "\n" +
      "audited_base=" + result.auditedBase + "\n");
  }
  process.stdout.write("RELEASE_MERGE_GROUP_BINDING result=BOUND pr=" + result.prNumber + " base=" + result.auditedBase + "\n");
}

module.exports = { bindMergeGroup, parseQueueRef, hasP0Blocker };

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write("RELEASE_MERGE_GROUP_BINDING result=BLOCK code=" + (error?.message || "INVALID_INPUT") + "\n");
    process.exitCode = 1;
  }
}
