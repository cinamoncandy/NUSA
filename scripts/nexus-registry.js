#!/usr/bin/env node
"use strict";

/**
 * NEXUS registry CLI (read-only).
 *   node scripts/nexus-registry.js validate
 *   node scripts/nexus-registry.js find --text "release sha mismatch" [--limit 5]
 * Registry file: .aipos/nexus/registry.yaml. Exit 0 ok, 2 invalid registry, 1 usage error.
 */

const fs = require("node:fs");
const path = require("node:path");
const yaml = require("js-yaml");
const registry = require("./lib/nexus-registry");

const ROOT = path.join(__dirname, "..");
const FILE = path.join(ROOT, ".aipos/nexus/registry.yaml");
const exists = (p) => { const r = path.resolve(ROOT, p); return r.startsWith(`${ROOT}${path.sep}`) && fs.existsSync(r); };

function main(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 2) flags[rest[i].replace(/^--/, "")] = rest[i + 1];
  const doc = yaml.load(fs.readFileSync(FILE, "utf8"));
  const result = registry.validate(doc, exists);
  if (!result.ok) { console.log(JSON.stringify(result)); return 2; }
  if (command === "validate") { console.log(JSON.stringify({ ok: true, entries: doc.entries.length })); return 0; }
  if (command === "find") { console.log(JSON.stringify(registry.find(doc, flags.text ?? "", Number(flags.limit ?? 5)), null, 2)); return 0; }
  console.error("usage: validate | find --text <words>"); return 1;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) { console.error(String(error.message)); process.exitCode = 1; }
}

module.exports = { main };
