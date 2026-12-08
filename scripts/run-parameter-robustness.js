#!/usr/bin/env node
"use strict";

/**
 * CLI for the existing parameter-robustness runner. Gauntlet trial attempts are
 * written immediately to the existing append-only research ledger; no data is
 * fetched and this command cannot produce a promotion decision.
 *
 * Usage:
 *   node scripts/run-parameter-robustness.js --request <request.json> --output <result.json> [--ledger research/alpha-lab/reports/gauntlet/results.jsonl]
 */
const fs = require("node:fs");
const path = require("node:path");
const { runParameterRobustnessRequest } = require("./lib/parameter-robustness-runner.js");
const { verifyParameterRobustnessResult } = require("./lib/parameter-robustness-verifier.js");
const { appendLedgerFileSync } = require("./lib/walk-forward-gauntlet.js");
const { writeExclusiveOutput } = require("./lib/write-exclusive-output.js");

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index].startsWith("--")) {
      args[argv[index].slice(2)] = argv[index + 1];
      index += 1;
    }
  }
  return args;
}

function runCli(options = {}) {
  const args = parseArgs(options.argv ?? process.argv.slice(2));
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  if (!args.request || !args.output) {
    stderr.write("usage: node scripts/run-parameter-robustness.js --request <request.json> --output <result.json> [--ledger research/alpha-lab/reports/gauntlet/results.jsonl]\n");
    return { exitCode: 1 };
  }
  const repositoryRoot = path.resolve(options.repositoryRoot ?? path.resolve(__dirname, ".."));
  const outputPath = path.resolve(args.output);
  const writeOutput = options.writeExclusiveOutput ?? writeExclusiveOutput;
  if (fs.existsSync(outputPath)) {
    stderr.write(`refusing to overwrite existing output file: ${outputPath}\n`);
    return { exitCode: 1 };
  }

  try {
    const request = JSON.parse(fs.readFileSync(args.request, "utf8"));
    if (request.gauntlet && !args.ledger) {
      stderr.write("Gauntlet exploration requires --ledger under research/alpha-lab/reports/gauntlet/ (append-only, no overwrite)\n");
      return { exitCode: 1 };
    }
    if (!request.gauntlet && args.ledger) {
      stderr.write("--ledger is only supported for Gauntlet exploration requests\n");
      return { exitCode: 1 };
    }

    let ledgerPath = null;
    let allowedLedgerRoot = null;
    if (request.gauntlet) {
      allowedLedgerRoot = path.join(repositoryRoot, "research", "alpha-lab", "reports", "gauntlet");
      ledgerPath = path.isAbsolute(args.ledger) ? path.resolve(args.ledger) : path.resolve(repositoryRoot, args.ledger);
      if (path.dirname(ledgerPath) !== allowedLedgerRoot) {
        stderr.write("Gauntlet ledger must be a direct child of research/alpha-lab/reports/gauntlet/\n");
        return { exitCode: 1 };
      }
      if (ledgerPath === outputPath) {
        stderr.write("result output and append-only ledger must be different files\n");
        return { exitCode: 1 };
      }
    }

    stdout.write(`[parameter-robustness] running request ${request.id}\n`);
    let persistedLedger = null;
    const result = runParameterRobustnessRequest(request, {
      repositoryRoot,
      modules: options.modules,
      ...(request.gauntlet ? {
        onTrialRecord(payload) {
          fs.mkdirSync(allowedLedgerRoot, { recursive: true });
          const ledger = appendLedgerFileSync(ledgerPath, [{
            runId: `${request.id}:parameter-trial:${payload.attemptIndex}`,
            parentRunId: request.id,
            ...payload
          }], { allowedRoot: allowedLedgerRoot });
          persistedLedger = { recordCount: ledger.count, tailHash: ledger.tailHash, status: ledger.status };
          return ledger;
        }
      } : {})
    });
    const verification = verifyParameterRobustnessResult(request, result);
    stdout.write(`[parameter-robustness] status: ${result.status}, independent verification: ${verification.status}\n`);

    if (request.gauntlet && result.status === "P1_CORE_INCOMPLETE" && verification.status === "PASS" && result.gauntlet?.ledger?.records?.length > 0) {
      const payloads = result.gauntlet.ledger.records.map((record) => ({
        runId: request.id,
        requestSha256: result.hashes.requestSha256,
        assessmentSha256: result.hashes.gauntletResultSha256,
        ...record.payload
      }));
      const ledger = appendLedgerFileSync(ledgerPath, payloads, { allowedRoot: allowedLedgerRoot });
      persistedLedger = { recordCount: ledger.count, tailHash: ledger.tailHash, status: ledger.status };
    }

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    writeOutput(outputPath, JSON.stringify({ result, verification, ...(persistedLedger ? { persistedLedger } : {}) }, null, 2));
    const exitCode = result.status === "FAIL" || verification.status === "FAIL" ? 1 : 0;
    return { exitCode, result, verification, persistedLedger, outputPath };
  } catch (error) {
    stderr.write(`parameter robustness CLI failed: ${error instanceof Error ? error.message : "unknown error"}\n`);
    return { exitCode: 1 };
  }
}

if (require.main === module) process.exitCode = runCli().exitCode;

module.exports = { parseArgs, runCli };
