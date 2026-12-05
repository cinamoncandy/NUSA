"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const repoRoot = path.join(__dirname, "..");
const classifierPath = path.join(repoRoot, "scripts", "windows-release-impact.js");
const classifierTestsPath = path.join(__dirname, "windows-release-impact.test.js");
const normalizeLineEndings = (text) => text.replace(/\r\n?/g, "\n");
const source = normalizeLineEndings(fs.readFileSync(classifierPath, "utf8"));

const mutations = [
  ["reject malformed top-level input", 'if (input == null || typeof input !== "object" || Array.isArray(input)) return publish("comparison_invalid");', 'if (false) return publish("comparison_invalid");'],
  ["API failure must override otherwise skippable files", 'if (input.apiError != null) return publish("comparison_unavailable");', 'if (false) return publish("comparison_unavailable");'],
  ["source SHA must be verified", 'if (typeof input.sourceSha !== "string" || !SHA40.test(input.sourceSha)) return publish("source_sha_unverified");', 'if (false) return publish("source_sha_unverified");'],
  ["published SHA must be verified", 'if (typeof input.publishedSha !== "string" || !SHA40.test(input.publishedSha)) return publish("release_baseline_unavailable");', 'if (false) return publish("release_baseline_unavailable");'],
  ["comparison pages must be a nonempty array", 'if (!Array.isArray(pages) || pages.length === 0) return { error: "comparison_unavailable" };', 'if (!Array.isArray(pages)) return { error: "comparison_unavailable" };'],
  ["compare page must be an object", 'if (page == null || typeof page !== "object" || Array.isArray(page)) return { error: "comparison_invalid" };', 'if (false) return { error: "comparison_invalid" };'],
  ["compare status must be a string", 'if (typeof page.status !== "string") return { error: "comparison_invalid" };', 'if (false) return { error: "comparison_invalid" };'],
  ["paginated statuses must agree", 'else if (status !== page.status) return { error: "comparison_invalid" };', 'else if (false) return { error: "comparison_invalid" };'],
  ["commit counts must be nonnegative safe integers", 'if (pageCounts.some((value) => !Number.isSafeInteger(value) || value < 0)) return { error: "comparison_invalid" };', 'if (false) return { error: "comparison_invalid" };'],
  ["paginated commit counts must agree", 'else if (pageCounts.some((value, countIndex) => value !== counts[countIndex])) return { error: "comparison_invalid" };', 'else if (false) return { error: "comparison_invalid" };'],
  ["ahead status requires positive, unbehind, consistent counts", 'if (status === "ahead" && (counts[0] === 0 || counts[1] !== 0 || counts[2] !== counts[0])) {\n    return { error: "comparison_invalid" };\n  }', 'if (false) {\n    return { error: "comparison_invalid" };\n  }'],
  ["identical status requires zero counts", 'if (status === "identical" && counts.some((value) => value !== 0)) return { error: "comparison_invalid" };', 'if (false) return { error: "comparison_invalid" };'],
  ["first compare page must include its complete file list", 'if (index === 0 && !Array.isArray(page.files)) return { error: "comparison_incomplete" };', 'if (false) return { error: "comparison_incomplete" };'],
  ["later compare pages may not contradict the first file list", 'if (index > 0 && page.files != null && (!Array.isArray(page.files) || page.files.length > 0)) {\n      return { error: "comparison_invalid" };\n    }', 'if (false) {\n      return { error: "comparison_invalid" };\n    }'],
  ["file-list cap must fail open to publish", 'if (files.length >= MAX_CHANGED_FILES) return { error: "comparison_too_large" };', 'if (false) return { error: "comparison_too_large" };'],
  ["only ahead or identical status may continue", 'if (comparison.status !== "ahead" && comparison.status !== "identical") return publish("last_publish_not_ancestor");', 'if (false) return publish("last_publish_not_ancestor");'],
  ["identical status cannot contain changed files", 'if (comparison.status === "identical" && comparison.files.length > 0) return publish("comparison_invalid");', 'if (false) return publish("comparison_invalid");'],
  ["empty change list cannot authorize a skip", 'if (comparison.files.length === 0) return publish("empty_change_list");', 'if (false) return publish("empty_change_list");'],
  ["change rows must be objects", 'if (file == null || typeof file !== "object" || Array.isArray(file)) return publish("malformed_change_entry");', 'if (false) return publish("malformed_change_entry");'],
  ["new path must be canonical", 'if (!isCanonicalRepoPath(file.filename)) return publish("malformed_change_entry");', 'if (false) return publish("malformed_change_entry");'],
  ["rename source path must be canonical", 'if (file.previous_filename != null && !isCanonicalRepoPath(file.previous_filename)) return publish("malformed_change_entry");', 'if (false) return publish("malformed_change_entry");'],
  ["rename source must exist", 'if (file.status === "renamed" && typeof file.previous_filename !== "string") return publish("rename_source_unverified");', 'if (false) return publish("rename_source_unverified");'],
  ["both sides of a rename must be non-app", 'if (paths.some((candidate) => !isKnownNonAppPath(candidate))) return publish("app_or_unknown_path");', 'if (!isKnownNonAppPath(file.filename)) return publish("app_or_unknown_path");'],
  ["research path family must remain skippable", '    || value.startsWith("research/")\n', '    || false\n'],
  ["unknown paths must fail open to publish", 'if (paths.some((candidate) => !isKnownNonAppPath(candidate))) return publish("app_or_unknown_path");', 'if (false) return publish("app_or_unknown_path");']
];

test("mutation fixtures normalize Windows CRLF source before matching guards", () => {
  const crlfSource = source.replace(/\n/g, "\r\n");
  assert.equal(normalizeLineEndings(crlfSource), source);
});

test("T1: every workflow-impact guard is killed by a targeted removal mutant", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-windows-impact-mutants-"));
  try {
    for (const [index, [name, needle, replacement]] of mutations.entries()) {
      assert.equal(source.split(needle).length, 2, `mutation ${index + 1} must match exactly once: ${name}`);
      const mutantPath = path.join(tempRoot, `mutant-${String(index + 1).padStart(2, "0")}.js`);
      fs.writeFileSync(mutantPath, source.replace(needle, replacement));
      const childEnv = { ...process.env, NUSA_WINDOWS_RELEASE_IMPACT_MODULE: mutantPath };
      delete childEnv.NODE_TEST_CONTEXT;
      const result = spawnSync(process.execPath, ["--test", classifierTestsPath], {
        cwd: repoRoot,
        encoding: "utf8",
        env: childEnv,
        timeout: 20_000,
        maxBuffer: 2 * 1024 * 1024
      });
      assert.equal(result.error, undefined, `mutation ${index + 1} could not run: ${name}: ${result.error?.message}`);
      assert.notEqual(result.status, 0, `mutation ${index + 1} survived: ${name}\n${result.stdout}\n${result.stderr}`);
    }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
