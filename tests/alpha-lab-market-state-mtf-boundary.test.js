"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const MODULE = path.join(ROOT, "scripts", "alpha-lab", "market-state-mtf.js");
const SOURCE_EXTENSIONS = new Set([".js", ".cjs", ".mjs", ".ts", ".tsx"]);

function listSourceFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) return listSourceFiles(absolute);
    return SOURCE_EXTENSIONS.has(path.extname(entry.name)) ? [absolute] : [];
  });
}

function importSpecifiers(source) {
  const patterns = [
    /\b(?:import|export)\s+(?:[^"'`]*?\s+from\s*)?["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire(?:\.resolve)?\s*\(\s*["']([^"']+)["']/g,
  ];
  return patterns.flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match[1]));
}

function resolvesToModule(sourcePath, specifier) {
  if (!specifier.startsWith(".")) return false;
  const base = path.resolve(path.dirname(sourcePath), specifier);
  const candidates = [base, `${base}.js`, `${base}.cjs`, `${base}.mjs`, `${base}.ts`, `${base}.tsx`, path.join(base, "index.js")];
  return candidates.some((candidate) => path.normalize(candidate) === path.normalize(MODULE));
}

test("market-state candidate stays outside application and release import graphs", () => {
  const applicationRoots = ["apps", "deploy", "release"].map((directory) => path.join(ROOT, directory));
  const consumers = applicationRoots.flatMap(listSourceFiles);
  const imports = consumers.flatMap((sourcePath) => importSpecifiers(fs.readFileSync(sourcePath, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, ""))
    .filter((specifier) => resolvesToModule(sourcePath, specifier))
    .map((specifier) => `${path.relative(ROOT, sourcePath)} -> ${specifier}`));

  assert.deepEqual(imports, []);
});

test("market-state candidate has no imported network or model runtime", () => {
  const source = fs.readFileSync(MODULE, "utf8");
  assert.doesNotMatch(source, /\b(?:require|import)\s*(?:\(|["'{*])/);
  assert.doesNotMatch(source, /\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(/);
  assert.doesNotMatch(source, /\b(?:openai|anthropic|gemini|workers-ai|axios|undici)\b/i);
});
