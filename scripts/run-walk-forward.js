#!/usr/bin/env node
"use strict";
/**
 * CLI wrapper for the deterministic Walk-Forward runner (WO-0027). No network, no
 * real database. See scripts/lib/walk-forward-runner.js for scope notes and
 * scripts/lib/walk-forward-verifier.js for independent verification.
 *
 * Usage:
 *   node scripts/run-walk-forward.js --request <request.json> --output <result.json> [--ledger research/alpha-lab/reports/gauntlet/results.jsonl]
 */
const fs = require("node:fs");
const path = require("node:path");
const { runWalkForwardRequest } = require("./lib/walk-forward-runner.js");
const { verifyWalkForwardResult } = require("./lib/walk-forward-verifier.js");
const { appendLedgerFileSync } = require("./lib/walk-forward-gauntlet.js");

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index].startsWith("--")) { args[argv[index].slice(2)] = argv[index + 1]; index += 1; }
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.request || !args.output) {
    console.error("usage: node scripts/run-walk-forward.js --request <request.json> --output <result.json> [--ledger research/alpha-lab/reports/gauntlet/results.jsonl]");
    process.exitCode = 1;
    return;
  }
  if (fs.existsSync(args.output)) {
    console.error(`refusing to overwrite existing output file: ${args.output}`);
    process.exitCode = 1;
    return;
  }

  const request = JSON.parse(fs.readFileSync(args.request, "utf8"));
  if (request.gauntlet && !args.ledger) {
    console.error("Gauntlet exploration requires --ledger under research/alpha-lab/reports/gauntlet/ (append-only, no overwrite)");
    process.exitCode = 1;
    return;
  }
  let ledgerPath = null;
  let allowedLedgerRoot = null;
  if (request.gauntlet) {
    const repositoryRoot = path.resolve(__dirname, "..");
    allowedLedgerRoot = path.join(repositoryRoot, "research", "alpha-lab", "reports", "gauntlet");
    ledgerPath = path.isAbsolute(args.ledger) ? path.resolve(args.ledger) : path.resolve(repositoryRoot, args.ledger);
    const outputPath = path.isAbsolute(args.output) ? path.resolve(args.output) : path.resolve(process.cwd(), args.output);
    if (ledgerPath === outputPath) {
      console.error("result output and append-only ledger must be different files");
      process.exitCode = 1;
      return;
    }
    if (path.dirname(ledgerPath) !== allowedLedgerRoot) {
      console.error("Gauntlet ledger must be a direct child of research/alpha-lab/reports/gauntlet/");
      process.exitCode = 1;
      return;
    }
  }
  console.log(`[walk-forward] running request ${request.id}`);
  let persistedLedger = null;
  const result = runWalkForwardRequest(request, request.gauntlet ? {
    onTrialRecord(payload) {
      fs.mkdirSync(allowedLedgerRoot, { recursive: true });
      const ledger = appendLedgerFileSync(ledgerPath, [{
        runId: `${request.id}:trial:${payload.attemptIndex}`,
        parentRunId: request.id,
        ...payload
      }], { allowedRoot: allowedLedgerRoot });
      persistedLedger = { recordCount: ledger.count, tailHash: ledger.tailHash, status: ledger.status };
    }
  } : {});

  for (const window of result.windows ?? []) console.log(`[walk-forward] window ${window.index}: ${window.status}`);

  const verification = result.status === "FAIL" && result.windows.length === 0 && result.failureKind !== "CANDIDATE_TRIAL_FAILED"
    ? { status: "SKIPPED_REQUEST_INVALID", errors: [] }
    : verifyWalkForwardResult(request, result);

  console.log(`[walk-forward] status: ${result.status}, independent verification: ${verification.status}`);
  if (request.gauntlet && verification.status === "PASS" && result.gauntlet?.ledger?.records?.length > 0) {
    const payloads = result.gauntlet.ledger.records.map((record) => ({
      runId: request.id,
      requestSha256: result.hashes.requestSha256,
      assessmentSha256: result.hashes.gauntletResultSha256,
      ...record.payload
    }));
    const ledger = appendLedgerFileSync(ledgerPath, payloads, { allowedRoot: allowedLedgerRoot });
    persistedLedger = { recordCount: ledger.count, tailHash: ledger.tailHash, status: ledger.status };
  }
  fs.mkdirSync(path.dirname(args.output), { recursive: true });
  fs.writeFileSync(args.output, JSON.stringify({ result, verification, ...(persistedLedger ? { persistedLedger } : {}) }, null, 2));

  if (!["PASS", "EXPLORATION_COMPLETE"].includes(result.status) || verification.status === "FAIL") {
    process.exitCode = 1;
  }
}

main();
