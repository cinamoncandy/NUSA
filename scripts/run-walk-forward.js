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
const { GAUNTLET_RESOURCE_LIMITS, sanitizeGauntletRequestForWorker } = require("./lib/walk-forward-resource-budget.js");
const { runBoundedWorker } = require("./lib/run-bounded-worker.js");
const { writeExclusiveOutput } = require("./lib/write-exclusive-output.js");

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index].startsWith("--")) { args[argv[index].slice(2)] = argv[index + 1]; index += 1; }
  }
  return args;
}

async function main() {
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

  const requestStat = fs.statSync(args.request);
  if (!requestStat.isFile() || requestStat.size > GAUNTLET_RESOURCE_LIMITS.requestBytes) {
    console.error(`request file must be a regular file no larger than ${GAUNTLET_RESOURCE_LIMITS.requestBytes} bytes`);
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
  const onTrialRecord = (payload) => {
      fs.mkdirSync(allowedLedgerRoot, { recursive: true });
      const ledger = appendLedgerFileSync(ledgerPath, [{
        runId: `${request.id}:trial:${payload.attemptIndex}`,
        parentRunId: request.id,
        ...payload
      }], { allowedRoot: allowedLedgerRoot });
      persistedLedger = { recordCount: ledger.count, tailHash: ledger.tailHash, status: ledger.status };
  };
  let result;
  let verification;
  if (request.gauntlet) {
    const repositoryRoot = path.resolve(__dirname, "..");
    const isolated = await runBoundedWorker(path.join(__dirname, "lib", "walk-forward-gauntlet-worker.js"), {
      request: sanitizeGauntletRequestForWorker(request),
      repositoryRoot
    }, {
      limits: GAUNTLET_RESOURCE_LIMITS,
      onTrialRecord
    });
    if (isolated.status === "COMPLETED") {
      ({ result, verification } = isolated.value);
    } else {
      const limitCode = isolated.limit ?? isolated.failureCode ?? "WORKER_FAILED";
      const ledger = appendLedgerFileSync(ledgerPath, [{
        runId: `${request.id}:resource-limit`,
        parentRunId: request.id,
        recordType: "GAUNTLET_RUN_RESOURCE_LIMIT",
        requestId: request.id,
        failureCode: "RESOURCE_BUDGET_EXCEEDED",
        limit: limitCode,
        observedWallTimeMs: Number.isFinite(isolated.wallTimeMs) ? Math.ceil(isolated.wallTimeMs) : null,
        observedCpuTimeMs: Number.isFinite(isolated.cpuTimeMs) ? Math.ceil(isolated.cpuTimeMs) : null
      }], { allowedRoot: allowedLedgerRoot });
      persistedLedger = { recordCount: ledger.count, tailHash: ledger.tailHash, status: ledger.status };
      result = {
        schemaVersion: 1,
        requestId: request.id,
        status: "FAIL",
        failureKind: "RESOURCE_BUDGET_EXCEEDED",
        stage: "EXPLORATION",
        promotionDecision: "NOT_ELIGIBLE",
        windows: [],
        aggregate: null,
        benchmarks: null,
        warnings: [],
        failures: [`Gauntlet execution stopped at fixed resource limit: ${limitCode}`],
        resourceBudget: {
          status: "LIMIT_EXCEEDED",
          limit: limitCode,
          estimatedWorkUnitsLimit: GAUNTLET_RESOURCE_LIMITS.estimatedWorkUnits,
          evaluatedCandlesPerMarketLimit: GAUNTLET_RESOURCE_LIMITS.evaluatedCandlesPerMarket,
          requestBytesLimit: GAUNTLET_RESOURCE_LIMITS.requestBytes,
          resultBytesLimit: GAUNTLET_RESOURCE_LIMITS.resultBytes,
          processRssLimitEnforced: false,
          wallTimeMs: GAUNTLET_RESOURCE_LIMITS.wallTimeMs,
          cpuTimeMs: GAUNTLET_RESOURCE_LIMITS.cpuTimeMs,
          maxOldGenerationSizeMb: GAUNTLET_RESOURCE_LIMITS.maxOldGenerationSizeMb,
          maxYoungGenerationSizeMb: GAUNTLET_RESOURCE_LIMITS.maxYoungGenerationSizeMb
        },
        untouchedOos: { startIndex: request.candles.length - request.gauntlet.untouchedOosCandles, candleCount: request.gauntlet.untouchedOosCandles, accessed: false },
        hashes: null
      };
      verification = { status: "SKIPPED_RESOURCE_LIMIT", errors: [] };
    }
  } else {
    result = runWalkForwardRequest(request);
    verification = result.status === "FAIL" && result.windows.length === 0
      ? { status: "SKIPPED_REQUEST_INVALID", errors: [] }
      : verifyWalkForwardResult(request, result);
  }

  for (const window of result.windows ?? []) console.log(`[walk-forward] window ${window.index}: ${window.status}`);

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
  try {
    writeExclusiveOutput(args.output, JSON.stringify({ result, verification, ...(persistedLedger ? { persistedLedger } : {}) }, null, 2));
  } catch (error) {
    if (error?.code === "EEXIST") {
      console.error(`refusing to overwrite existing output file: ${args.output}`);
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  if (!["PASS", "EXPLORATION_COMPLETE"].includes(result.status) || verification.status === "FAIL") {
    process.exitCode = 1;
  }
}

main().catch(() => {
  console.error("walk-forward runner failed closed");
  process.exitCode = 1;
});
