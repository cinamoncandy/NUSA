"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { evaluateCanonicalP0Closure } = require("../scripts/release-p0-blocker-closure.js");

function blocker(number, title = "P0 release blocker") {
  return { number, state: "open", title, body: "Refs #903", created_at: "2026-12-11T00:00:00Z" };
}

function input(openIssuePages = [[]], numbers = []) {
  return {
    openIssuePages,
    closingIssueReferences: {
      nodes: numbers.map((number) => ({ number })),
      pageInfo: { hasNextPage: false }
    }
  };
}

test("no active canonical P0 blocker leaves the direct release path clear", () => {
  assert.deepEqual(evaluateCanonicalP0Closure(input([[{
    number: 10,
    state: "open",
    title: "P1 unrelated issue",
    body: "Refs #903"
  }]])), {
    activeBlockerNumbers: [],
    unclosedBlockerNumbers: [],
    blocked: false
  });
});

test("every active canonical P0 blocker needs a GitHub closing reference", () => {
  const blockers = [blocker(903), blocker(904)];
  assert.deepEqual(evaluateCanonicalP0Closure(input([blockers], [903])), {
    activeBlockerNumbers: [903, 904],
    unclosedBlockerNumbers: [904],
    blocked: true
  });
  assert.equal(evaluateCanonicalP0Closure(input([blockers], [903, 904])).blocked, false);
});

test("negated PR body text cannot waive an active P0 blocker", () => {
  const result = evaluateCanonicalP0Closure({
    ...input([[blocker(903)]], []),
    pullRequestBody: "This PR does not close #903"
  });
  assert.equal(result.blocked, true);
});

test("incomplete or malformed GraphQL closing references fail closed", () => {
  const cases = [
    undefined,
    { nodes: [], pageInfo: { hasNextPage: true } },
    { nodes: [{ number: "903" }], pageInfo: { hasNextPage: false } },
    { nodes: [{ number: Number.MAX_SAFE_INTEGER + 1 }], pageInfo: { hasNextPage: false } },
    { nodes: Array.from({ length: 101 }, (_, index) => ({ number: index + 1 })), pageInfo: { hasNextPage: false } }
  ];
  for (const closingIssueReferences of cases) {
    assert.throws(() => evaluateCanonicalP0Closure({ openIssuePages: [[]], closingIssueReferences }),
      /CLOSING_ISSUE_REFERENCE_LIST_INCOMPLETE/);
  }
});

test("malformed issue pages or records fail closed", () => {
  for (const openIssuePages of [undefined, [], [null], [[{ number: "1", state: "open", title: "P0 bad", body: "Refs #903" }]]]) {
    assert.throws(() => evaluateCanonicalP0Closure({
      openIssuePages,
      closingIssueReferences: { nodes: [], pageInfo: { hasNextPage: false } }
    }), /OPEN_ISSUES_INVALID/);
  }
});

test("CLI stdout remains a single JSON value for workflow jq consumers", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "release-p0-closure-"));
  try {
    const issuesFile = path.join(directory, "issues.json");
    const referencesFile = path.join(directory, "references.json");
    fs.writeFileSync(issuesFile, JSON.stringify([[]]));
    fs.writeFileSync(referencesFile, JSON.stringify({
      data: { repository: { pullRequest: {
        closingIssuesReferences: { nodes: [], pageInfo: { hasNextPage: false } }
      } } }
    }));
    const result = spawnSync(process.execPath, [
      path.join(__dirname, "../scripts/release-p0-blocker-closure.js"),
      issuesFile,
      referencesFile
    ], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      activeBlockerNumbers: [],
      unclosedBlockerNumbers: [],
      blocked: false
    });
    assert.match(result.stderr, /RELEASE_P0_CLOSURE result=CLEAR/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
