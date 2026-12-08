#!/usr/bin/env node
"use strict";
/**
 * CLI wrapper for the deterministic parameter-neighborhood robustness runner
 * (WO-0028). No network, no real database.
 *
 * Usage:
 *   node scripts/run-parameter-robustness.js --request <request.json> --output <result.json>
 *     --ledger <results.jsonl> --ledger-at <ISO-UTC>
 *     --ledger-anchor-trials <count> --ledger-anchor-tip <sha256>
 */
const fs = require("node:fs");
const path = require("node:path");
const { runParameterRobustnessRequest } = require("./lib/parameter-robustness-runner.js");
const { verifyParameterRobustnessResult } = require("./lib/parameter-robustness-verifier.js");
const { appendParameterRobustnessResult, appendParameterRobustnessLookReservation, verifyParameterRobustnessResultLedger, countVerifiedFamilywiseLooks } = require("./lib/walk-forward-result-ledger.js");

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index].startsWith("--")) { args[argv[index].slice(2)] = argv[index + 1]; index += 1; }
  }
  return args;
}

function parseLedgerOptions(args) {
  if (!args.ledger) throw new Error("--ledger is required for persisted Parameter Robustness results");
  const trialCount = Number(args["ledger-anchor-trials"]);
  const tip = args["ledger-anchor-tip"];
  const recordedAt = args["ledger-at"];
  if (!Number.isSafeInteger(trialCount) || trialCount < 0) throw new Error("--ledger-anchor-trials must be a non-negative safe integer");
  if (typeof tip !== "string" || !/^[a-f0-9]{64}$/.test(tip)) throw new Error("--ledger-anchor-tip must be a SHA-256 hex digest");
  if (typeof recordedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(recordedAt)
    || !Number.isFinite(Date.parse(recordedAt))) throw new Error("--ledger-at must be an ISO-8601 UTC instant");
  return { file: args.ledger, recordedAt, anchor: { trials: trialCount, tip } };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.request || !args.output || !args.ledger) {
    console.error("usage: node scripts/run-parameter-robustness.js --request <request.json> --output <result.json> --ledger <results.jsonl> --ledger-at <ISO-UTC> --ledger-anchor-trials <count> --ledger-anchor-tip <sha256>");
    process.exitCode = 1;
    return;
  }
  if (fs.existsSync(args.output)) {
    console.error(`refusing to overwrite existing output file: ${args.output}`);
    process.exitCode = 1;
    return;
  }

  let ledgerOptions;
  let familywiseLookCounts;
  try {
    ledgerOptions = parseLedgerOptions(args);
    verifyParameterRobustnessResultLedger(ledgerOptions.file, ledgerOptions.anchor);
    familywiseLookCounts = countVerifiedFamilywiseLooks(ledgerOptions.file, ledgerOptions.anchor);
  } catch (error) {
    console.error(`[parameter-robustness] ledger preflight failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  const request = JSON.parse(fs.readFileSync(args.request, "utf8"));
  console.log(`[parameter-robustness] running request ${request.id}`);
  let reservationRow = null;
  let result;
  try {
    result = runParameterRobustnessRequest(request, {
      ...familywiseLookCounts,
      verifiedFamilywiseLookCounts: familywiseLookCounts,
      onSearchStart: () => {
        if (reservationRow) throw new Error("WALK_FORWARD_LEDGER_RESERVATION_DUPLICATE");
        reservationRow = appendParameterRobustnessLookReservation(ledgerOptions.file, request, ledgerOptions.recordedAt, ledgerOptions.anchor);
        ledgerOptions.anchor = { trials: reservationRow.seq, tip: reservationRow.hash };
        console.log(`[parameter-robustness] look reservation sequence: ${reservationRow.seq}, tip: ${reservationRow.hash}`);
      }
    });
  } catch (error) {
    console.error(`[parameter-robustness] search stopped before a result was recorded: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  for (const candidate of result.candidates ?? []) console.log(`[parameter-robustness] candidate ${candidate.shortWindow}/${candidate.longWindow}: ${candidate.status}`);

  const verification = result.status === "FAIL" && result.candidates.length === 0
    ? { status: "SKIPPED_REQUEST_INVALID", errors: [] }
    : verifyParameterRobustnessResult(request, result, familywiseLookCounts);

  let ledgerRow;
  try {
    ledgerRow = appendParameterRobustnessResult(
      ledgerOptions.file,
      request,
      { result, verification },
      ledgerOptions.recordedAt,
      ledgerOptions.anchor,
      reservationRow
        ? { recordType: "RUN_RESULT", reservation: { seq: reservationRow.seq, hash: reservationRow.hash } }
        : { recordType: "UNRESERVED_RESULT" }
    );
  } catch (error) {
    console.error(`[parameter-robustness] result was not persisted because ledger append failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  try {
    fs.mkdirSync(path.dirname(args.output), { recursive: true });
    fs.writeFileSync(args.output, JSON.stringify({ result, verification }, null, 2), { flag: "wx" });
  } catch (error) {
    console.error(`[parameter-robustness] ledger sequence ${ledgerRow.seq} was recorded but result output failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  console.log(`[parameter-robustness] ledger sequence: ${ledgerRow.seq}, tip: ${ledgerRow.hash}`);
  console.log(`[parameter-robustness] status: ${result.status}, independent verification: ${verification.status}`);
  if (result.status !== "PASS" || verification.status === "FAIL") {
    process.exitCode = 1;
  }
}

main();
