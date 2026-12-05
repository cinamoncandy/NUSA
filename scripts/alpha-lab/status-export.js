#!/usr/bin/env node
"use strict";

// Read-only, display-only projection for the future phone Lab tab.
// This exports no measurements, prices, order information, or registry evidence hashes.
const { DEFAULT_REGISTRY, projectRegistry, readRegistry } = require("./registry.js");

const SCHEMA_VERSION = 1;
const EXPORT_KEYS = Object.freeze(["id", "shortNameKo", "state", "nextLookDate", "lastVerdictCode"]);

function buildStatusFromRegistry(registryState) {
  const hypotheses = projectRegistry(registryState).map((entry) => ({
    id: entry.id,
    shortNameKo: entry.shortNameKo,
    state: ["PASS", "FAIL", "FAIL_EARLY"].includes(entry.state) ? "CLAIMED_" + entry.state : entry.state,
    nextLookDate: entry.nextLookDate,
    lastVerdictCode: entry.lastVerdictCode && !entry.lastVerdictCode.startsWith("CLAIMED_")
      ? "CLAIMED_" + entry.lastVerdictCode : entry.lastVerdictCode,
  }));
  return { schemaVersion: SCHEMA_VERSION, hypotheses };
}

function buildStatus(registryPath = DEFAULT_REGISTRY, checkpointPath) {
  return buildStatusFromRegistry(readRegistry(registryPath, checkpointPath));
}

function serializeStatus(status) {
  return `${JSON.stringify(status, null, 2)}\n`;
}

function runCli(argv = process.argv.slice(2), io = process, options = {}) {
  if (argv.length !== 0) {
    io.stderr.write("Usage: node scripts/alpha-lab/status-export.js\n");
    return 2;
  }
  try {
    io.stdout.write(serializeStatus(buildStatus(options.registryPath, options.checkpointPath)));
    return 0;
  } catch (error) {
    io.stderr.write(`${error.message}\n`);
    return 1;
  }
}

if (require.main === module) process.exitCode = runCli();

module.exports = { EXPORT_KEYS, SCHEMA_VERSION, buildStatus, buildStatusFromRegistry, runCli, serializeStatus };
