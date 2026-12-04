"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const packageJson = require("../package.json");
const classifierPath = process.env.NUSA_WINDOWS_RELEASE_IMPACT_MODULE || path.join(__dirname, "..", "scripts", "windows-release-impact.js");
const {
  MAX_CHANGED_FILES,
  classifyWindowsReleaseImpact
} = require(classifierPath);

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const comparePage = (status = "ahead", files, overrides = {}) => {
  const counts = status === "ahead"
    ? { ahead_by: 1, behind_by: 0, total_commits: 1 }
    : status === "identical"
      ? { ahead_by: 0, behind_by: 0, total_commits: 0 }
      : { ahead_by: 1, behind_by: 1, total_commits: 2 };
  return { status, ...counts, ...(files === undefined ? {} : { files }), ...overrides };
};
const compare = (files, status = "ahead", overrides = {}) => [comparePage(status, files, overrides)];
const classify = (files, overrides = {}) => classifyWindowsReleaseImpact({
  sourceSha: SHA_B,
  publishedSha: SHA_A,
  comparisonPages: compare(files),
  ...overrides
});
const expectPublish = (actual, reason) => {
  assert.equal(actual.applicable, "publish");
  if (reason) assert.equal(actual.reason, reason);
};
const expectSkip = (actual) => {
  assert.equal(actual.applicable, "skip");
  assert.match(actual.reason, /^non_app_paths_only_[1-9][0-9]*$/);
};

test("research-only and documentation-only changes are the positive skip cases", () => {
  expectSkip(classify([
    { filename: "research/market-study.json", status: "modified" },
    { filename: "scripts/alpha-lab/result.js", status: "added" },
    { filename: ".aipos/state.d/current.yaml", status: "modified" }
  ]));
  expectSkip(classify([
    { filename: "docs/windows-desktop-release.md", status: "modified" },
    { filename: "README.md", status: "modified" },
    { filename: "tests/windows-release-impact.test.js", status: "modified" }
  ]));
});

test("each documented non-app path family is independently eligible to skip", () => {
  for (const filename of [
    "docs/overview.md",
    "research/study.json",
    ".aipos/state.d/current.yaml",
    "scripts/alpha-lab/measure.js",
    "tests/synthetic-case.test.js",
    "README.md"
  ]) {
    expectSkip(classify([{ filename, status: "modified" }]));
  }
});

test("tests are non-app only while package rules exclude them from the installer", () => {
  assert.ok(packageJson.build.files.includes("!**/tests{,/**/*}"));
  expectSkip(classify([{ filename: "tests/synthetic-case.test.js", status: "modified" }]));
});

test("mixed docs and app changes publish", () => {
  expectPublish(classify([
    { filename: "docs/release.md", status: "modified" },
    { filename: "apps/desktop/src/main.ts", status: "modified" }
  ]), "app_or_unknown_path");
});

test("known app paths, package/build files, and the release workflow publish", () => {
  for (const filename of [
    "apps/desktop/src/main.ts",
    "apps/renderer/index.ts",
    "apps/src/entry.ts",
    "apps/cloud/src/runtime.ts",
    "apps/mobile/src/main.ts",
    "packages/core/src/index.ts",
    "package.json",
    "pnpm-lock.yaml",
    "build/installer.yml",
    ".github/workflows/windows-desktop-stable-release.yml"
  ]) {
    expectPublish(classify([{ filename, status: "modified" }]), "app_or_unknown_path");
  }
});

test("unknown paths publish rather than being silently exempted", () => {
  expectPublish(classify([{ filename: "new-top-level-area/file.txt", status: "added" }]), "app_or_unknown_path");
});

test("empty or unavailable change evidence publishes", () => {
  expectPublish(classify([]), "empty_change_list");
  expectPublish(classifyWindowsReleaseImpact({ sourceSha: SHA_B, publishedSha: SHA_A, comparisonPages: [] }), "comparison_unavailable");
  expectPublish(classifyWindowsReleaseImpact({ sourceSha: SHA_B, publishedSha: SHA_A, apiError: "compare_failed" }), "comparison_unavailable");
  expectPublish(classifyWindowsReleaseImpact({ sourceSha: SHA_B, publishedSha: SHA_A, comparisonPages: "not-json-list" }), "comparison_unavailable");
});

test("malformed top-level comparison inputs publish with a bounded reason", () => {
  for (const input of [null, [], "not-an-object"]) {
    expectPublish(classifyWindowsReleaseImpact(input), "comparison_invalid");
  }
});

test("the workflow API-failure payload publishes without exposing API text", () => {
  const result = classifyWindowsReleaseImpact({
    sourceSha: SHA_B,
    publishedSha: SHA_A,
    comparisonPages: compare([{ filename: "docs/a.md", status: "modified" }]),
    apiError: "compare_api_unavailable: private response text must not be emitted"
  });
  expectPublish(result, "comparison_unavailable");
  assert.doesNotMatch(JSON.stringify(result), /private response text/);
});

test("a missing or invalid published commit publishes", () => {
  expectPublish(classify([{ filename: "docs/a.md", status: "modified" }], { publishedSha: null }), "release_baseline_unavailable");
  expectPublish(classify([{ filename: "docs/a.md", status: "modified" }], { publishedSha: "main" }), "release_baseline_unavailable");
});

test("an invalid source SHA publishes", () => {
  expectPublish(classify([{ filename: "docs/a.md", status: "modified" }], { sourceSha: "not-a-commit" }), "source_sha_unverified");
});

test("non-ancestor, diverged, and unknown compare statuses publish", () => {
  for (const status of ["behind", "diverged", "unknown", "ahead_by_not_known"]) {
    expectPublish(classifyWindowsReleaseImpact({
      sourceSha: SHA_B,
      publishedSha: SHA_A,
      comparisonPages: compare([{ filename: "docs/a.md", status: "modified" }], status)
    }), "last_publish_not_ancestor");
  }
});

test("comparison counts prove strict ancestry and agree across pages", () => {
  const docs = [{ filename: "docs/a.md", status: "modified" }];
  for (const overrides of [
    { ahead_by: 0, behind_by: 0, total_commits: 0 },
    { ahead_by: 1, behind_by: 1, total_commits: 1 },
    { ahead_by: 1, behind_by: 0, total_commits: 2 },
    { ahead_by: 1, behind_by: 0, total_commits: 0 },
    { ahead_by: 1.5, behind_by: 0, total_commits: 1.5 }
  ]) {
    expectPublish(classifyWindowsReleaseImpact({
      sourceSha: SHA_B,
      publishedSha: SHA_A,
      comparisonPages: compare(docs, "ahead", overrides)
    }), "comparison_invalid");
  }

  const inconsistentLaterPage = comparePage("ahead", undefined, { ahead_by: 2, total_commits: 2 });
  expectPublish(classifyWindowsReleaseImpact({
    sourceSha: SHA_B,
    publishedSha: SHA_A,
    comparisonPages: [comparePage("ahead", docs), inconsistentLaterPage]
  }), "comparison_invalid");

  // A well-formed commit summary cannot authorize a skip without its changed-file list.
  expectPublish(classifyWindowsReleaseImpact({
    sourceSha: SHA_B,
    publishedSha: SHA_A,
    comparisonPages: compare([])
  }), "empty_change_list");

  expectPublish(classifyWindowsReleaseImpact({
    sourceSha: SHA_A,
    publishedSha: SHA_A,
    comparisonPages: compare([], "identical", { ahead_by: 1, total_commits: 1 })
  }), "comparison_invalid");
});

test("a comparison at or over the file cap publishes as possibly truncated", () => {
  assert.equal(MAX_CHANGED_FILES, 300);
  const files = Array.from({ length: MAX_CHANGED_FILES }, (_, index) => ({ filename: `docs/file-${index}.md`, status: "modified" }));
  expectPublish(classifyWindowsReleaseImpact({ sourceSha: SHA_B, publishedSha: SHA_A, comparisonPages: compare(files) }), "comparison_too_large");
});

test("empty compare response and incomplete first page publish", () => {
  expectPublish(classifyWindowsReleaseImpact({ sourceSha: SHA_B, publishedSha: SHA_A, comparisonPages: [] }), "comparison_unavailable");
  expectPublish(classifyWindowsReleaseImpact({ sourceSha: SHA_B, publishedSha: SHA_A, comparisonPages: [comparePage("ahead")] }), "comparison_incomplete");
  expectPublish(classifyWindowsReleaseImpact({ sourceSha: SHA_B, publishedSha: SHA_A, comparisonPages: [{ files: [] }] }), "comparison_invalid");
});

test("paginated compare responses use the first page file list and reject unexpected later files", () => {
  expectSkip(classifyWindowsReleaseImpact({
    sourceSha: SHA_B,
    publishedSha: SHA_A,
    comparisonPages: [
      comparePage("ahead", [{ filename: "docs/a.md", status: "modified" }]),
      comparePage("ahead", undefined, { commits: [] })
    ]
  }));
  expectPublish(classifyWindowsReleaseImpact({
    sourceSha: SHA_B,
    publishedSha: SHA_A,
    comparisonPages: [
      comparePage("ahead", [{ filename: "docs/a.md", status: "modified" }]),
      comparePage("ahead", [{ filename: "apps/desktop/a.js", status: "modified" }])
    ]
  }), "comparison_invalid");
});

test("inconsistent comparison page statuses publish", () => {
  expectPublish(classifyWindowsReleaseImpact({
    sourceSha: SHA_B,
    publishedSha: SHA_A,
    comparisonPages: [
      comparePage("ahead", [{ filename: "docs/a.md" }]),
      comparePage("diverged", undefined, { ahead_by: 1, behind_by: 0, total_commits: 1, commits: [] })
    ]
  }), "comparison_invalid");
});

test("malformed comparison page objects publish", () => {
  for (const page of [null, [], "not-a-page"]) {
    expectPublish(classifyWindowsReleaseImpact({
      sourceSha: SHA_B,
      publishedSha: SHA_A,
      comparisonPages: [page]
    }), "comparison_invalid");
  }
  expectPublish(classifyWindowsReleaseImpact({
    sourceSha: SHA_B,
    publishedSha: SHA_A,
    comparisonPages: [comparePage(7, [{ filename: "docs/a.md" }])]
  }), "comparison_invalid");
});

test("both old and new paths of renames are checked", () => {
  expectPublish(classify([{
    filename: "docs/renamed.md",
    previous_filename: "apps/desktop/src/old.ts",
    status: "renamed"
  }]), "app_or_unknown_path");
  expectPublish(classify([{
    filename: "apps/desktop/src/new.ts",
    previous_filename: "docs/old.md",
    status: "renamed"
  }]), "app_or_unknown_path");
  expectSkip(classify([{
    filename: "docs/new.md",
    previous_filename: "research/old.md",
    status: "renamed"
  }]));
  expectPublish(classify([{ filename: "docs/new.md", status: "renamed" }]), "rename_source_unverified");
});

test("malformed file rows and non-canonical paths publish", () => {
  for (const file of [null, {}, { filename: "" }, { filename: "../docs/a.md" }, { filename: "/docs/a.md" }, { filename: "docs\\a.md" }]) {
    expectPublish(classify([file]), "malformed_change_entry");
  }
  expectPublish(classify([{
    filename: "docs/a.md",
    previous_filename: "../apps/desktop/a.js",
    status: "renamed"
  }]), "malformed_change_entry");
  expectPublish(classify([{
    filename: "docs/a.md",
    previous_filename: 7,
    status: "modified"
  }]), "malformed_change_entry");
});

test("identical compare status cannot claim non-empty file changes", () => {
  expectPublish(classifyWindowsReleaseImpact({
    sourceSha: SHA_A,
    publishedSha: SHA_A,
    comparisonPages: compare([{ filename: "docs/a.md", status: "modified" }], "identical")
  }), "comparison_invalid");
});

test("CLI converts malformed JSON into a publish decision", () => {
  const script = path.join(__dirname, "..", "scripts", "windows-release-impact.js");
  const { spawnSync } = require("node:child_process");
  const result = spawnSync(process.execPath, [script], { input: "{bad", encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), { applicable: "publish", reason: "comparison_invalid" });
});

test("classifier source is a pure helper and contains no network or write operation", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "scripts", "windows-release-impact.js"), "utf8");
  assert.doesNotMatch(source, /fetch\s*\(|https?:\/\//);
  assert.doesNotMatch(source, /writeFileSync|appendFileSync|mkdirSync/);
});
