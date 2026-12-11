"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { bindMergeGroup } = require("../scripts/release-merge-group-binding.js");

const REPOSITORY = "cinamoncandy/NUSA";
const BASE = "b".repeat(40);
const PR_HEAD = "a".repeat(40);
const GROUP_SHA = "c".repeat(40);
const RUN_URL = "https://github.com/cinamoncandy/NUSA/actions/runs/123456";
const STATUS_URL = `https://api.github.com/repos/${REPOSITORY}/statuses/${PR_HEAD}`;

function validInput(overrides = {}) {
  const releaseRun = {
    name: "Autopilot Deterministic Audit Release",
    path: ".github/workflows/autopilot-deterministic-audit-release.yml",
    event: "repository_dispatch",
    status: "in_progress",
    conclusion: null,
    html_url: RUN_URL,
    repository: { full_name: REPOSITORY }
  };
  return {
    event: {
      action: "checks_requested",
      repository: { full_name: REPOSITORY },
      merge_group: {
        head_ref: "refs/heads/gh-readonly-queue/main/pr-17-123abcd",
        head_sha: GROUP_SHA,
        base_ref: "refs/heads/main",
        base_sha: BASE,
        head_commit: { id: GROUP_SHA }
      }
    },
    repository: REPOSITORY,
    pullRequest: {
      number: 17,
      state: "open",
      draft: false,
      body: "",
      labels: [],
      head: { sha: PR_HEAD },
      base: { ref: "main", sha: BASE, repo: { full_name: REPOSITORY } }
    },
    currentMainSha: BASE,
    groupCommit: { sha: GROUP_SHA, parents: [{ sha: BASE }, { sha: PR_HEAD }] },
    statuses: [{
      id: 99,
      state: "success",
      context: "nusa/release-authorized",
      creator: { login: "nusa-release-authority[bot]" },
      description: `canonical Audit PASS; pr=17; base=${BASE}`,
      target_url: RUN_URL,
      url: STATUS_URL
    }],
    releaseRun,
    openIssues: [],
    closingIssueReferencesComplete: true,
    closingIssueNumbers: [],
    unresolvedReviewThreadCount: 0,
    ...overrides
  };
}

test("one merge-group commit binds to exactly one current, audited PR", () => {
  assert.deepEqual(bindMergeGroup(validInput()), {
    prNumber: 17,
    prHeadSha: PR_HEAD,
    groupSha: GROUP_SHA,
    auditedBase: BASE
  });
});

test("unknown queue refs, batched PRs, and mismatched group parents fail closed", () => {
  for (const change of [
    (input) => { input.event.merge_group.head_ref = "feature/pr-17-release-branch"; },
    (input) => { input.event.merge_group.head_ref = "refs/heads/gh-readonly-queue/main/pr-17-123abcd-pr-18-abcd123"; },
    (input) => { input.groupCommit.parents[1].sha = "d".repeat(40); },
    (input) => { input.groupCommit.parents.push({ sha: "e".repeat(40) }); }
  ]) {
    const input = validInput();
    change(input);
    assert.throws(() => bindMergeGroup(input));
  }
});

test("stale main, changed PR identity, HOLD, or a newer non-success admission status blocks the group", () => {
  const staleMain = validInput({ currentMainSha: "d".repeat(40) });
  const changedHead = validInput();
  changedHead.pullRequest.head.sha = "d".repeat(40);
  const hold = validInput();
  hold.pullRequest.labels = [{ name: "HOLD" }];
  const staleStatus = validInput();
  staleStatus.statuses.push({ ...staleStatus.statuses[0], id: 100, state: "pending" });
  for (const input of [staleMain, changedHead, hold, staleStatus]) assert.throws(() => bindMergeGroup(input));
});

test("an untrusted release run, unresolved review, or active canonical P0 blocks merge authorization", () => {
  const untrustedRun = validInput();
  untrustedRun.releaseRun.event = "pull_request";
  const unresolved = validInput({ unresolvedReviewThreadCount: 1 });
  const activeP0 = validInput({ openIssues: [{
    number: 903,
    state: "open",
    title: "P0 release stop",
    body: "Refs #903",
    created_at: "2026-12-11T00:00:00Z"
  }] });
  for (const input of [untrustedRun, unresolved, activeP0]) assert.throws(() => bindMergeGroup(input));
});

test("negated PR prose cannot waive an active P0 and every active P0 needs a canonical closing reference", () => {
  const blockers = [
    { number: 903, state: "open", title: "P0 release stop", body: "Refs #903", created_at: "2026-12-11T00:00:00Z" },
    { number: 904, state: "open", title: "P0 release follow-up", body: "Refs #903", created_at: "2026-12-11T00:01:00Z" }
  ];
  const negated = validInput({
    pullRequest: { ...validInput().pullRequest, body: "This PR does not close #903" },
    openIssues: [blockers[0]]
  });
  assert.throws(() => bindMergeGroup(negated), /CANONICAL_P0_BLOCKER/);

  const onlyOneClosed = validInput({ openIssues: blockers, closingIssueNumbers: [903] });
  assert.throws(() => bindMergeGroup(onlyOneClosed), /CANONICAL_P0_BLOCKER/);

  const allClosed = validInput({ openIssues: blockers, closingIssueNumbers: [903, 904] });
  assert.equal(bindMergeGroup(allClosed).prNumber, 17);
});

test("incomplete or malformed canonical closing-issue references fail closed", () => {
  const incomplete = validInput({ closingIssueReferencesComplete: false });
  const missing = validInput();
  delete missing.closingIssueReferencesComplete;
  const invalidNumber = validInput({ closingIssueNumbers: [Number.MAX_SAFE_INTEGER + 1] });
  const invalidType = validInput({ closingIssueNumbers: ["903"] });
  for (const input of [incomplete, missing, invalidNumber, invalidType]) {
    assert.throws(() => bindMergeGroup(input), /CLOSING_ISSUE_REFERENCE_LIST_INCOMPLETE/);
  }
});

test("a cancelled or differently targeted Release run cannot validate a previously green status", () => {
  const cancelled = validInput();
  cancelled.releaseRun.status = "completed";
  cancelled.releaseRun.conclusion = "cancelled";
  const wrongTarget = validInput();
  wrongTarget.statuses[0].target_url = "https://github.com/cinamoncandy/NUSA/actions/runs/999999";
  const failed = validInput();
  failed.releaseRun.status = "completed";
  failed.releaseRun.conclusion = "failure";
  for (const input of [cancelled, failed, wrongTarget]) assert.throws(() => bindMergeGroup(input));
  const successful = validInput();
  successful.releaseRun.status = "completed";
  successful.releaseRun.conclusion = "success";
  assert.equal(bindMergeGroup(successful).prNumber, 17);
});

test("canonical workflow uses a separate merge-group check and cannot merge directly", () => {
  const workflow = fs.readFileSync(path.join(__dirname, "../.github/workflows/autopilot-deterministic-audit-release.yml"), "utf8").replace(/\r\n/g, "\n");
  assert.match(workflow, /merge_group:\n\s+types: \[checks_requested\]/);
  const binder = fs.readFileSync(path.join(__dirname, "../scripts/release-merge-group-binding.js"), "utf8");
  assert.match(binder, /closingIssuesReferences\(first:100\)\{nodes\{number\} pageInfo\{hasNextPage\}\}/);
  assert.match(binder, /closingIssueReferencesComplete/);
  assert.match(binder, /CLOSING_ISSUE_REFERENCE_LIST_INCOMPLETE/);
  assert.doesNotMatch(binder, /pullRequest\.body/);
  const job = workflow.match(/\n  merge_group_authorization:\n[\s\S]*?(?=\n  [A-Za-z0-9_-]+:\n|$)/)?.[0] || "";
  assert.notEqual(job, "");
  assert.match(job, /name: merge-group-authorization/);
  assert.match(job, /environment: nusa-release-authority/);
  assert.match(job, /if: github\.event_name == 'merge_group' && github\.event\.action == 'checks_requested'/);
  const invalidate = job.indexOf("Invalidate prior status on this merge-group SHA");
  const gate1 = job.indexOf("Enforce authoritative merge-group gate 1");
  const gate2 = job.indexOf("Enforce authoritative merge-group gate 2");
  const revalidate = job.indexOf("Revalidate exact merge-group binding after gates");
  const publish = job.indexOf("Publish exact merge-group status after gates");
  assert.ok(invalidate >= 0 && invalidate < gate1 && gate1 < gate2 && gate2 < revalidate && revalidate < publish);
  assert.equal(job.slice(publish).includes("\n      - name:"), false, "the exact merge-group status write/readback is the job's final step");
  assert.match(job.slice(invalidate, gate1), /-f state=failure/);
  assert.match(job.slice(publish), /-f state=success/);
  assert.doesNotMatch(job.slice(publish), /continue-on-error|\|\| true/);
  assert.ok(job.indexOf("Revalidate exact merge-group binding after gates") < job.indexOf("Publish exact merge-group status after gates"));
  assert.ok(job.indexOf("Enforce authoritative merge-group gate 2") < job.indexOf("Publish exact merge-group status after gates"));
  assert.match(workflow, /NUSA_RELEASE_MERGE_QUEUE_READY/);
  assert.match(workflow, /Enqueue audited PR into GitHub merge queue/);
  assert.match(workflow, /enqueuePullRequest/);
  assert.doesNotMatch(workflow, /pulls\/\$PR_NUMBER\/merge/);
  assert.doesNotMatch(workflow, /permission-contents:\s*write/);
});
