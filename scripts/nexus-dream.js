#!/usr/bin/env node
"use strict";

/**
 * NEXUS Dreaming CLI: reads local run records and loop states, writes UNVERIFIED candidates to .aipos/nexus/dreams/<name>.json.
 *   node scripts/nexus-dream.js [--min-count N] [--name <file-stem>]
 * It never edits the registry, tests or any tracked file. Exit 0 on success, 1 on error.
 */

const fs = require("node:fs");
const path = require("node:path");
const dreamLib = require("./lib/nexus-dream");
const { parseRecord } = require("./lib/nexus-run");
const { parseLoop } = require("./lib/nexus-loop");

const ROOT = path.join(__dirname, "..");
const RUNS = path.join(ROOT, ".aipos/runs");
const OUT = path.join(ROOT, ".aipos/nexus/dreams");

function readAll(suffix, parse) {
  if (!fs.existsSync(RUNS)) return [];
  return fs.readdirSync(RUNS).filter((f) => f.endsWith(suffix)).sort().flatMap((f) => { try { return [parse(fs.readFileSync(path.join(RUNS, f), "utf8"))]; } catch { return []; } });
}

function main(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 2) flags[argv[i].replace(/^--/, "")] = argv[i + 1];
  const stem = flags.name ?? "latest";
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(stem)) { console.error("name invalid"); return 1; }
  const runRecords = readAll(".json", (t) => parseRecord(t)).filter((r) => r.steps);
  const loops = readAll(".loop.json", parseLoop);
  const result = dreamLib.dream(dreamLib.collect(runRecords.filter((r) => r.runId), loops), flags["min-count"] ? { minCount: Number(flags["min-count"]) } : {});
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, `${stem}.json`), `${JSON.stringify({ ...result, stubFile: dreamLib.renderStubFile(result) }, null, 2)}\n`);
  console.log(JSON.stringify({ ok: true, status: result.status, candidates: result.candidates.length, file: `.aipos/nexus/dreams/${stem}.json` }));
  return 0;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) { console.error(String(error.message)); process.exitCode = 1; }
}

module.exports = { main };
