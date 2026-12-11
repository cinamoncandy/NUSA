#!/usr/bin/env node
"use strict";

// Fail closed unless every open canonical P0 blocker is actually named by
// GitHub's PullRequest.closingIssuesReferences connection.
const fs = require("node:fs");

function reject(code) {
  throw new Error(code);
}

function flattenIssuePages(pages) {
  if (!Array.isArray(pages) || pages.length === 0 || pages.some((page) => !Array.isArray(page))) {
    reject("OPEN_ISSUES_INVALID");
  }
  const issues = pages.flat();
  for (const issue of issues) {
    if (!issue || typeof issue !== "object" || Array.isArray(issue) ||
        !Number.isSafeInteger(issue.number) || issue.number <= 0 ||
        typeof issue.state !== "string" || typeof issue.title !== "string" ||
        !(typeof issue.body === "string" || issue.body === null || issue.body === undefined) ||
        !(issue.pull_request === undefined || issue.pull_request === null ||
          (typeof issue.pull_request === "object" && !Array.isArray(issue.pull_request)))) {
      reject("OPEN_ISSUES_INVALID");
    }
  }
  return issues;
}

function closingIssueNumbers(connection) {
  if (!connection || typeof connection !== "object" || Array.isArray(connection) ||
      connection.pageInfo?.hasNextPage !== false || !Array.isArray(connection.nodes) ||
      connection.nodes.length > 100 || connection.nodes.some((issue) =>
        !issue || typeof issue !== "object" || Array.isArray(issue) ||
        !Number.isSafeInteger(issue.number) || issue.number <= 0)) {
    reject("CLOSING_ISSUE_REFERENCE_LIST_INCOMPLETE");
  }
  return new Set(connection.nodes.map((issue) => issue.number));
}

function evaluateCanonicalP0Closure(input) {
  const value = input || {};
  const issues = flattenIssuePages(value.openIssuePages);
  const closing = closingIssueNumbers(value.closingIssueReferences);
  const activeBlockerNumbers = issues
    .filter((issue) => issue.pull_request == null && issue.state === "open" &&
      /^P0(?:\s|:)/i.test(issue.title) && /\bRefs\s+#903\b/i.test(String(issue.body || "")))
    .map((issue) => issue.number)
    .sort((left, right) => left - right);
  const unclosedBlockerNumbers = activeBlockerNumbers.filter((number) => !closing.has(number));
  return Object.freeze({
    activeBlockerNumbers,
    unclosedBlockerNumbers,
    blocked: unclosedBlockerNumbers.length > 0
  });
}

function main() {
  if (process.argv.length !== 4) reject("INPUT_ARGUMENTS_INVALID");
  const openIssuePages = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  const response = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));
  const pullRequest = response?.data?.repository?.pullRequest;
  const result = evaluateCanonicalP0Closure({
    openIssuePages,
    closingIssueReferences: pullRequest?.closingIssuesReferences
  });
  process.stdout.write(JSON.stringify(result) + "\n");
  process.stderr.write("RELEASE_P0_CLOSURE result=" + (result.blocked ? "BLOCK" : "CLEAR") +
    " active=" + result.activeBlockerNumbers.join(",") +
    " unclosed=" + result.unclosedBlockerNumbers.join(",") + "\n");
}

module.exports = { evaluateCanonicalP0Closure };

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write("RELEASE_P0_CLOSURE result=BLOCK code=" + (error?.message || "INVALID_INPUT") + "\n");
    process.exitCode = 1;
  }
}
