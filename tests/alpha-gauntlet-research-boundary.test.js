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
  "services",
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
  "scripts/lib/alpha-gauntlet-verified-look-counts.js",
  "scripts/lib/walk-forward-result-ledger.js",
  "scripts/lib/walk-forward-runner.js",
  "scripts/lib/walk-forward-verifier.js",
  "scripts/lib/walk-forward-multi-market-runner.js",
  "scripts/lib/walk-forward-multi-market-verifier.js",
  "scripts/lib/parameter-robustness-runner.js",
  "scripts/lib/parameter-robustness-verifier.js",
  "scripts/alpha-lab/price-action-detectors.js",
  "scripts/alpha-lab/x3-exploration.js"
];
const SOURCE_EXTENSIONS = new Set([".cjs", ".js", ".mjs", ".ts", ".tsx", ".yaml", ".yml"]);
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const IMPORT_EXTENSIONS = [".js", ".cjs", ".mjs", ".ts", ".tsx", ".jsx", ".mts", ".cts"];
const IMPORT_SPECIFIER_PATTERNS = [
  /\brequire(?:\.resolve)?\s*\(\s*(["'])([^"']+)\1/g,
  /\bimport\s*\(\s*(["'])([^"']+)\1/g,
  /\b(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\sfrom\s*)?(["'])([^"']+)\1/g
];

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
  let output = "";
  let state = "code";
  for (let index = 0; index < source.length; index += 1) {
    const current = source[index];
    const next = source[index + 1];
    if (state === "line-comment") {
      if (current === "\n" || current === "\r") {
        output += current;
        state = "code";
      } else output += " ";
      continue;
    }
    if (state === "block-comment") {
      if (current === "*" && next === "/") {
        output += "  ";
        index += 1;
        state = "code";
      } else output += current === "\n" || current === "\r" ? current : " ";
      continue;
    }
    if (state === "single-string" || state === "double-string" || state === "template-string") {
      output += current;
      if (current === "\\") {
        if (next !== undefined) {
          output += next;
          index += 1;
        }
      } else if ((state === "single-string" && current === "'")
        || (state === "double-string" && current === '"')
        || (state === "template-string" && current === "`")) state = "code";
      continue;
    }
    if (current === "/" && next === "/") {
      output += "  ";
      index += 1;
      state = "line-comment";
      continue;
    }
    if (current === "/" && next === "*") {
      output += "  ";
      index += 1;
      state = "block-comment";
      continue;
    }
    if (current === "'") state = "single-string";
    else if (current === '"') state = "double-string";
    else if (current === "`") state = "template-string";
    output += current;
  }
  return output;
}

function extractImportSpecifiers(source) {
  const uncommented = stripSourceComments(source);
  const specifiers = new Set();
  for (const pattern of IMPORT_SPECIFIER_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of uncommented.matchAll(pattern)) specifiers.add(match[2]);
  }
  return [...specifiers];
}

function resolvesToRegisteredModule(importerPath, specifier, modulePath) {
  if (!specifier.startsWith(".")) return false;
  const resolved = path.resolve(path.dirname(importerPath), specifier);
  const target = path.resolve(ROOT, modulePath);
  const candidates = [resolved, ...IMPORT_EXTENSIONS.map((extension) => `${resolved}${extension}`)];
  for (const extension of IMPORT_EXTENSIONS) candidates.push(path.join(resolved, `index${extension}`));
  const normalizeForComparison = (candidate) => {
    const normalized = path.normalize(candidate);
    return process.platform === "win32" ? normalized.toLocaleLowerCase("en-US") : normalized;
  };
  return candidates.some((candidate) => normalizeForComparison(candidate) === normalizeForComparison(target));
}

function findResearchOnlyImports(source, importerPath) {
  const importerLabel = path.relative(ROOT, importerPath).replaceAll("\\", "/");
  const violations = [];
  for (const specifier of extractImportSpecifiers(source)) {
    for (const modulePath of RESEARCH_ONLY_MODULES) {
      if (resolvesToRegisteredModule(importerPath, specifier, modulePath)) {
        violations.push(`${importerLabel} -> ${modulePath}`);
      }
    }
  }
  return violations;
}

// This static guard checks literal import specifiers only. It is not a runtime
// module-loading sandbox and does not resolve computed require(), aliases,
// module.createRequire(), or custom loaders.

test("boundary guard resolves extensionless and explicit relative research imports", () => {
  const importerPath = path.join(ROOT, "apps", "desktop", "src", "candidate.js");
  const mutatedSource = [
    'const runner = require("../../../scripts/lib/walk-forward-runner");',
    'const verifier = require.resolve("../../../scripts/lib/parameter-robustness-verifier", { paths: [] });',
    'import { verifyWalkForwardResult } from "../../../scripts/lib/walk-forward-verifier.js";',
    'const portfolioRunner = require("../../../scripts/lib/walk-forward-multi-market-runner");',
    'const portfolioVerifier = require.resolve("../../../scripts/lib/walk-forward-multi-market-verifier.js", { paths: [] });',
    'const priceAction = require("../../../scripts/alpha-lab/price-action-detectors");',
    'import { detectCrtRangeEvents } from "../../../scripts/alpha-lab/price-action-detectors.js";',
    'const x3 = require("../../../scripts/alpha-lab/x3-exploration");',
    'import { runX3Exploration } from "../../../scripts/alpha-lab/x3-exploration.js";'
  ].join("\n");

  assert.deepEqual(findResearchOnlyImports(mutatedSource, importerPath), [
    "apps/desktop/src/candidate.js -> scripts/lib/walk-forward-runner.js",
    "apps/desktop/src/candidate.js -> scripts/lib/parameter-robustness-verifier.js",
    "apps/desktop/src/candidate.js -> scripts/lib/walk-forward-multi-market-runner.js",
    "apps/desktop/src/candidate.js -> scripts/lib/walk-forward-multi-market-verifier.js",
    "apps/desktop/src/candidate.js -> scripts/alpha-lab/price-action-detectors.js",
    "apps/desktop/src/candidate.js -> scripts/alpha-lab/x3-exploration.js",
    "apps/desktop/src/candidate.js -> scripts/lib/walk-forward-verifier.js",
    "apps/desktop/src/candidate.js -> scripts/alpha-lab/price-action-detectors.js",
    "apps/desktop/src/candidate.js -> scripts/alpha-lab/x3-exploration.js"
  ]);
  assert.deepEqual(findResearchOnlyImports(
    '// require("../../../scripts/lib/walk-forward-runner");\nconst note = "scripts/lib/walk-forward-runner.js";',
    importerPath
  ), []);
  assert.deepEqual(findResearchOnlyImports(
    'const note = "quoted text // marker"; const runner = require("../../../scripts/lib/walk-forward-runner");',
    importerPath
  ), ["apps/desktop/src/candidate.js -> scripts/lib/walk-forward-runner.js"]);
  assert.deepEqual(findResearchOnlyImports(
    'const detector = require("../../scripts/alpha-lab/price-action-detectors");',
    path.join(ROOT, "services", "nusa-mcp", "candidate.js")
  ), ["services/nusa-mcp/candidate.js -> scripts/alpha-lab/price-action-detectors.js"]);
});

test("Alpha Gauntlet research runners stay outside product and release import surfaces", () => {
  const violations = [];
  for (const root of PROTECTED_ROOTS) {
    for (const file of filesUnder(root)) {
      violations.push(...findResearchOnlyImports(fs.readFileSync(file, "utf8"), file));
    }
  }
  assert.deepEqual(violations, [], `research-only code must not enter product or release paths:\n${violations.join("\n")}`);
});
