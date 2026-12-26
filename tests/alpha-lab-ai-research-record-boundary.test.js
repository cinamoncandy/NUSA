"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = process.cwd();
const SCRIPT_ROOT = path.join(ROOT, "scripts", "alpha-lab");
const SOURCE_ROOTS = [path.join(ROOT, "apps"), path.join(ROOT, "packages"), path.join(ROOT, "deploy")];
const CODE_EXTENSIONS = new Set([".cjs", ".js", ".jsx", ".mjs", ".ts", ".tsx"]);

function sourceFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (["dist", "node_modules", "coverage"].includes(entry.name)) continue;
      files.push(...sourceFiles(fullPath));
    } else if (CODE_EXTENSIONS.has(path.extname(entry.name)) && !/\.(?:test|spec)\.[^.]+$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files;
}

function importSpecifiers(source) {
  const found = [];
  const patterns = [
    /\b(?:from|import)\s*(?:\(\s*)?["']([^"']+)["']/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) found.push(match[1]);
  }
  return found;
}

function resolvesIntoAlphaLab(fromFile, specifier) {
  if (specifier.includes("scripts/alpha-lab/")) return true;
  if (!specifier.startsWith(".")) return false;
  const resolved = path.resolve(path.dirname(fromFile), specifier);
  const relative = path.relative(SCRIPT_ROOT, resolved);
  if (relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) return true;
  return false;
}

test("application and package import graph cannot reach the Alpha Lab research registry", () => {
  const violations = [];
  for (const root of SOURCE_ROOTS) {
    for (const file of sourceFiles(root)) {
      const source = fs.readFileSync(file, "utf8");
      for (const specifier of importSpecifiers(source)) {
        if (resolvesIntoAlphaLab(file, specifier)) violations.push(`${path.relative(ROOT, file)} -> ${specifier}`);
      }
    }
  }
  assert.deepEqual(violations, [], "production modules must not depend on research-only Alpha Lab scripts");
});
