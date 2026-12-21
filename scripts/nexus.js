#!/usr/bin/env node
"use strict";

/**
 * NEXUS single entry point. `node scripts/nexus.js <tool> [args]` runs one tool; `node scripts/nexus.js help` lists them.
 * It only dispatches: each tool keeps its own arguments, exit codes and safety rules. No tool grants authority.
 */

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const TOOLS = Object.freeze({
  flow: { script: "nexus-flow.js", layer: "EXECUTION", about: "start a guarded run and execute each step through every gate (start, step, report)" },
  run: { script: "nexus-run.js", layer: "RESILIENCE", about: "checkpoint, resume gate, idempotent steps, handoff and accept" },
  budget: { script: "nexus-budget.js", layer: "CONTROL", about: "token, credit, minute and retry limits (ALLOW, WARN, STOP)" },
  loop: { script: "nexus-loop.js", layer: "CONTROL", about: "stop repeated attempts that make no progress" },
  context: { script: "nexus-context.js", layer: "INTELLIGENCE", about: "minimal context for one work order within a token budget" },
  registry: { script: "nexus-registry.js", layer: "MEMORY", about: "verified lessons and skills, searchable" },
  dream: { script: "nexus-dream.js", layer: "OPTIMIZER", about: "failures to UNVERIFIED candidates (never applied)" },
  "release-check": { script: "nexus-release-check.js", layer: "ASSURANCE", about: "did a host release run get the intended SOURCE_SHA" },
  "release-need": { script: "nexus-release-need.js", layer: "ASSURANCE", about: "would a host release change what the server runs, or only move the SHA (advisory)" },
  ship: { script: "nexus-ship.js", layer: "EXECUTION", about: "wait for a PR to merge through the release path and print the release SHA (Ready on request, never merges)" },
  metrics: { script: "nexus-metrics.js", layer: "ASSURANCE", about: "delivery time and CI failure numbers for PRs" },
});

function main(argv) {
  const [tool, ...rest] = argv;
  if (tool === undefined || tool === "help") {
    for (const [name, t] of Object.entries(TOOLS)) console.log(`${name.padEnd(14)} ${t.layer.padEnd(13)} ${t.about}`);
    return 0;
  }
  const entry = TOOLS[tool];
  if (entry === undefined) { console.error(`unknown tool: ${tool} (try: help)`); return 1; }
  const script = path.join(__dirname, entry.script);
  if (!fs.existsSync(script)) { console.error(`NOT_AVAILABLE in this checkout: ${entry.script}`); return 1; }
  return spawnSync(process.execPath, [script, ...rest], { stdio: "inherit" }).status ?? 1;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { TOOLS, main };
