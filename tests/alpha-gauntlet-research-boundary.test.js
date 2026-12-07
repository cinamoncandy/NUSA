"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const PROTECTED_ROOTS = [
  "apps/cloud",
  "apps/mobile",
  "apps/desktop",
  "apps/executor",
  "apps/autopilot",
  "packages",
  "supabase",
  "deploy",
  ".github/workflows"
];
const RESEARCH_ONLY_MODULES = [
  "scripts/run-walk-forward.js",
  "scripts/run-parameter-robustness.js",
  "scripts/research-real-market-run.js",
  "scripts/lib/alpha-gauntlet-search-adjustment.js",
  "scripts/lib/alpha-gauntlet-search-adjustment-verifier.js",
  "scripts/lib/walk-forward-result-ledger.js",
  "scripts/lib/walk-forward-runner.js",
  "scripts/lib/walk-forward-verifier.js",
  "scripts/lib/parameter-robustness-runner.js",
  "scripts/lib/parameter-robustness-verifier.js"
];
const SOURCE_EXTENSIONS = new Set([".cjs", ".js", ".mjs", ".ts", ".tsx", ".yaml", ".yml"]);
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

function filesUnder(relativeRoot) {
  const absoluteRoot = path.join(ROOT, relativeRoot);
  if (!fs.existsSync(absoluteRoot)) return [];
  const files = [];
  const pending = [absoluteRoot];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(absolute);
      else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name)) && !TEST_FILE.test(entry.name)) files.push(absolute);
    }
  }
  return files;
}

function stripSourceComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^\S\r\n])\/\/.*$/gm, "$1");
}

test("Alpha Gauntlet research runners stay outside product and release import surfaces", () => {
  const violations = [];
  for (const root of PROTECTED_ROOTS) {
    for (const file of filesUnder(root)) {
      const source = stripSourceComments(fs.readFileSync(file, "utf8")).replaceAll("\\", "/");
      for (const modulePath of RESEARCH_ONLY_MODULES) {
        if (source.includes(modulePath)) violations.push(`${path.relative(ROOT, file)} -> ${modulePath}`);
      }
    }
  }
  assert.deepEqual(violations, [], `research-only code must not enter product or release paths:\n${violations.join("\n")}`);
});
