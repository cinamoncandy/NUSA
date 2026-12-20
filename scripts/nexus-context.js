#!/usr/bin/env node
"use strict";

/**
 * Compile a minimal context for a work order.
 *   node scripts/nexus-context.js --wo <WO-id> [--budget-tokens N] [--json]
 * Read-only. Exit 0 on success, 1 on usage or read error. Token numbers are estimates (characters / 4).
 */

const fs = require("node:fs");
const path = require("node:path");
const yaml = require("js-yaml");
const { compile, render } = require("./lib/nexus-context");
const { listWorkOrderEntries } = require("./lib/aipos-work-order-paths");

const ROOT = path.join(__dirname, "..");

function main(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--json") flags.json = true;
    else if (argv[i].startsWith("--")) { flags[argv[i].slice(2)] = argv[i + 1]; i += 1; }
  }
  if (!flags.wo) { console.error("usage: --wo <WO-id> [--budget-tokens N] [--json]"); return 1; }
  const entry = listWorkOrderEntries(ROOT).find((e) => e.name.startsWith(`${flags.wo}-`) || e.name === `${flags.wo}.yaml`);
  if (!entry) { console.error(`WORK_ORDER_NOT_FOUND ${flags.wo}`); return 1; }
  const workOrder = yaml.load(fs.readFileSync(path.join(ROOT, entry.path), "utf8"));
  const readFile = (file) => {
    const resolved = path.resolve(ROOT, file);
    if (!resolved.startsWith(`${ROOT}${path.sep}`)) return null; // never read outside the repository
    try { return fs.readFileSync(resolved, "utf8"); } catch { return null; }
  };
  const result = compile({ workOrder, readFile, ...(flags["budget-tokens"] ? { budgetTokens: Number(flags["budget-tokens"]) } : {}) });
  console.log(flags.json ? JSON.stringify({ ...result, included: result.included.map(({ text, ...rest }) => rest) }, null, 2) : render(result));
  return 0;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) { console.error(String(error.code ?? error.message)); process.exitCode = 1; }
}

module.exports = { main };
