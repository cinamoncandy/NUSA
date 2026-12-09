#!/usr/bin/env node
"use strict";
/**
 * CLI wrapper for the deterministic Walk-Forward runner (WO-0027). No network, no
 * real database. See scripts/lib/walk-forward-runner.js for scope notes and
 * scripts/lib/walk-forward-verifier.js for independent verification.
 *
 * Usage:
 *   node scripts/run-walk-forward.js --request <request.json> --output <result.json>
 *     --ledger <results.jsonl> --ledger-at <ISO-UTC>
 *     --ledger-anchor-trials <count> --ledger-anchor-tip <sha256>
 */
const fs = require("node:fs");
const path = require("node:path");
const { runWalkForwardRequest } = require("./lib/walk-forward-runner.js");
const { verifyWalkForwardResult } = require("./lib/walk-forward-verifier.js");
const { appendWalkForwardResult, appendWalkForwardLookReservation, verifyWalkForwardResultLedger, countVerifiedFamilywiseLooks } = require("./lib/walk-forward-result-ledger.js");

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index].startsWith("--")) { args[argv[index].slice(2)] = argv[index + 1]; index += 1; }
  }
  return args;
}

function parseLedgerOptions(args) {
  if (!args.ledger) {
    throw new Error("--ledger is required for persisted Walk-Forward results");
  }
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
    console.error("usage: node scripts/run-walk-forward.js --request <request.json> --output <result.json> --ledger <results.jsonl> --ledger-at <ISO-UTC> --ledger-anchor-trials <count> --ledger-anchor-tip <sha256>");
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
    verifyWalkForwardResultLedger(ledgerOptions.file, ledgerOptions.anchor);
    familywiseLookCounts = countVerifiedFamilywiseLooks(ledgerOptions.file, ledgerOptions.anchor);
  } catch (error) {
    console.error(`[walk-forward] ledger preflight failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  const request = JSON.parse(fs.readFileSync(args.request, "utf8"));
  console.log(`[walk-forward] running request ${request.id}`);
  let reservationRow = null;
  let result;
  try {
    result = runWalkForwardRequest(request, {
      ...familywiseLookCounts,
      verifiedFamilywiseLookCounts: familywiseLookCounts,
      onSearchStart: () => {
        if (reservationRow) throw new Error("WALK_FORWARD_LEDGER_RESERVATION_DUPLICATE");
        reservationRow = appendWalkForwardLookReservation(ledgerOptions.file, request, ledgerOptions.recordedAt, ledgerOptions.anchor);
        ledgerOptions.anchor = { trials: reservationRow.seq, tip: reservationRow.hash };
        console.log(`[walk-forward] look reservation sequence: ${reservationRow.seq}, tip: ${reservationRow.hash}`);
      }
    });
  } catch (error) {
    console.error(`[walk-forward] search stopped before a result was recorded: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  for (const window of result.windows ?? []) console.log(`[walk-forward] window ${window.index}: ${window.status}`);

  const verification = result.status === "FAIL" && result.windows.length === 0
    ? { status: "SKIPPED_REQUEST_INVALID", errors: [] }
    : verifyWalkForwardResult(request, result, familywiseLookCounts);

  let ledgerRow;
  try {
    ledgerRow = appendWalkForwardResult(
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
    console.error(`[walk-forward] result was not persisted because ledger append failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  try {
    fs.mkdirSync(path.dirname(args.output), { recursive: true });
    fs.writeFileSync(args.output, JSON.stringify({ result, verification }, null, 2), { flag: "wx" });
  } catch (error) {
    console.error(`[walk-forward] ledger sequence ${ledgerRow.seq} was recorded but result output failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  console.log(`[walk-forward] ledger sequence: ${ledgerRow.seq}, tip: ${ledgerRow.hash}`);
  console.log(`[walk-forward] status: ${result.status}, independent verification: ${verification.status}`);
  if (result.status !== "PASS" || verification.status === "FAIL") {
    process.exitCode = 1;
  }
}

main();
