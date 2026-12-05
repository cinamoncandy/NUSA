#!/usr/bin/env node
"use strict";

/**
 * Pure, conservative classifier for the automatic Windows stable-release path.
 *
 * A skip is allowed only when the release baseline and compare result are complete and every
 * changed path is positively known not to be shipped. All malformed, missing, unknown, or
 * potentially truncated evidence returns PUBLISH. `workflow_dispatch` is handled by the workflow
 * and never calls this classifier.
 */

const fs = require("node:fs");

// The compare-commits API's files list is bounded. Treat reaching the bound as possibly truncated.
const MAX_CHANGED_FILES = 300;
const SHA40 = /^[0-9a-f]{40}$/i;

function publish(reason) {
  return { applicable: "publish", reason };
}

function skip(reason) {
  return { applicable: "skip", reason };
}

function isCanonicalRepoPath(value) {
  if (typeof value !== "string" || value.length === 0 || value.startsWith("/") || value.includes("\\")) return false;
  const segments = value.split("/");
  return segments.every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** These paths are excluded from the Windows installer by repository layout/package rules. */
function isKnownNonAppPath(value) {
  if (!isCanonicalRepoPath(value)) return false;
  return value.startsWith("docs/")
    || value.startsWith("research/")
    || value.startsWith(".aipos/")
    || value.startsWith("scripts/alpha-lab/")
    || value.startsWith("tests/")
    || /^[^/]+\.md$/.test(value);
}

function flattenComparePages(pages) {
  if (!Array.isArray(pages) || pages.length === 0) return { error: "comparison_unavailable" };

  let status;
  let counts;
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index];
    if (page == null || typeof page !== "object" || Array.isArray(page)) return { error: "comparison_invalid" };
    if (typeof page.status !== "string") return { error: "comparison_invalid" };
    if (status === undefined) status = page.status;
    else if (status !== page.status) return { error: "comparison_invalid" };
    const pageCounts = [page.ahead_by, page.behind_by, page.total_commits];
    if (pageCounts.some((value) => !Number.isSafeInteger(value) || value < 0)) return { error: "comparison_invalid" };
    if (counts === undefined) counts = pageCounts;
    else if (pageCounts.some((value, countIndex) => value !== counts[countIndex])) return { error: "comparison_invalid" };
    // GitHub returns the complete changed-file array on page 1 only. Later pages paginate commits.
    if (index === 0 && !Array.isArray(page.files)) return { error: "comparison_incomplete" };
    if (index > 0 && page.files != null && (!Array.isArray(page.files) || page.files.length > 0)) {
      return { error: "comparison_invalid" };
    }
  }

  if (status === "ahead" && (counts[0] === 0 || counts[1] !== 0 || counts[2] !== counts[0])) {
    return { error: "comparison_invalid" };
  }
  if (status === "identical" && counts.some((value) => value !== 0)) return { error: "comparison_invalid" };

  const files = pages[0].files;
  if (files.length >= MAX_CHANGED_FILES) return { error: "comparison_too_large" };
  return { status, files, aheadBy: counts[0], behindBy: counts[1], totalCommits: counts[2] };
}

/**
 * @param {unknown} input { sourceSha, publishedSha, comparisonPages } or { apiError }.
 * @returns {{applicable: "publish"|"skip", reason: string}}
 */
function classifyWindowsReleaseImpact(input) {
  if (input == null || typeof input !== "object" || Array.isArray(input)) return publish("comparison_invalid");
  if (input.apiError != null) return publish("comparison_unavailable");
  if (typeof input.sourceSha !== "string" || !SHA40.test(input.sourceSha)) return publish("source_sha_unverified");
  if (typeof input.publishedSha !== "string" || !SHA40.test(input.publishedSha)) return publish("release_baseline_unavailable");

  const comparison = flattenComparePages(input.comparisonPages);
  if (comparison.error) return publish(comparison.error);
  if (comparison.status !== "ahead" && comparison.status !== "identical") return publish("last_publish_not_ancestor");
  if (comparison.status === "identical" && comparison.files.length > 0) return publish("comparison_invalid");
  if (comparison.files.length === 0) return publish("empty_change_list");

  for (const file of comparison.files) {
    if (file == null || typeof file !== "object" || Array.isArray(file)) return publish("malformed_change_entry");
    if (!isCanonicalRepoPath(file.filename)) return publish("malformed_change_entry");
    if (file.previous_filename != null && !isCanonicalRepoPath(file.previous_filename)) return publish("malformed_change_entry");
    if (file.status === "renamed" && typeof file.previous_filename !== "string") return publish("rename_source_unverified");

    // Check both sides of a rename; moving an app file into an exempt directory is still an app change.
    const paths = [file.filename];
    if (file.previous_filename != null) paths.push(file.previous_filename);
    if (paths.some((candidate) => !isKnownNonAppPath(candidate))) return publish("app_or_unknown_path");
  }

  return skip(`non_app_paths_only_${comparison.files.length}`);
}

function main() {
  let input;
  try {
    input = JSON.parse(fs.readFileSync(0, "utf8"));
  } catch {
    process.stdout.write(`${JSON.stringify(publish("comparison_invalid"))}\n`);
    return 0;
  }
  process.stdout.write(`${JSON.stringify(classifyWindowsReleaseImpact(input))}\n`);
  return 0;
}

if (require.main === module) process.exit(main());

module.exports = {
  MAX_CHANGED_FILES,
  classifyWindowsReleaseImpact,
  isKnownNonAppPath,
  flattenComparePages
};
