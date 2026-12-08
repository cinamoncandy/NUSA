const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { canonicalHash } = require("../scripts/lib/canonical-hash.js");
const { appendTrial } = require("../scripts/alpha-lab/trial-controls.js");
const { runWalkForwardRequest } = require("../scripts/lib/walk-forward-runner.js");
const { verifyWalkForwardResult } = require("../scripts/lib/walk-forward-verifier.js");
const {
  ZERO_HASH,
  appendWalkForwardResult,
  verifyWalkForwardResultLedger,
  countVerifiedFamilywiseLooks
} = require("../scripts/lib/walk-forward-result-ledger.js");

function candle(openTime, close) {
  return { market: "KRW-BTC", interval: "1m", openTime, closeTime: openTime + 60_000, open: close, high: close + 5, low: close - 5, close, volume: 1 };
}

function request() {
  return {
    schemaVersion: 1,
    id: "WF-LEDGER-001",
    market: "KRW-BTC",
    candles: Array.from({ length: 400 }, (_, index) => candle(index * 60_000, 100_000 + Math.round(Math.sin(index / 6) * 500))),
    windows: { trainingCandles: 150, validationCandles: 30, testCandles: 60, stepCandles: 60 },
    parameterGrid: [
      { shortWindow: 2, longWindow: 8 }, { shortWindow: 3, longWindow: 12 },
      { shortWindow: 4, longWindow: 16 }, { shortWindow: 5, longWindow: 20 }
    ],
    selectionMetric: "RETURN_OVER_DRAWDOWN",
    minimumTrades: 0,
    execution: { initialCash: 100_000, feeRate: 0.0005, executionCosts: { spreadBps: 0, slippageBps: 10 }, latencyCandles: 0, riskPolicy: {} }
  };
}

test("result ledger reuses Alpha Lab chain and binds the exact exploration output", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "walk-forward-ledger-"));
  const ledger = path.join(directory, "results.jsonl");
  try {
    const input = request();
    const result = runWalkForwardRequest(input);
    const verification = verifyWalkForwardResult(input, result);
    const first = appendWalkForwardResult(ledger, input, { result, verification }, "2026-12-06T13:00:00Z", { trials: 0, tip: ZERO_HASH });
    assert.equal(first.kept, false);
    assert.equal(first.parameters.outputSha256, canonicalHash({ result, verification }));
    assert.equal(first.parameters.requestSha256, canonicalHash(input));
    assert.equal(first.parameters.declaredLookCount, result.aggregate.lookAccounting.declaredLookCount);
    assert.equal(first.parameters.observedLookCount, result.aggregate.lookAccounting.observedLookCount);
    assert.equal(first.parameters.familywiseLookCount, input.parameterGrid.length);
    assert.equal(first.parameters.familywiseLookCountSource, "REQUEST_GRID_V1");
    assert.deepEqual(countVerifiedFamilywiseLooks(ledger, { trials: 1, tip: first.hash }), {
      priorDeclaredLookCount: input.parameterGrid.length,
      priorLookCountFallbackRows: 0,
      countedRows: 1,
      verifiedLedgerRows: 1
    });
    assert.equal(verifyWalkForwardResultLedger(ledger, { trials: 1, tip: first.hash }).tip, first.hash);
    assert.throws(
      () => verifyWalkForwardResultLedger(ledger, { trials: 0, tip: ZERO_HASH }),
      /WALK_FORWARD_LEDGER_ANCHOR_NOT_CURRENT/
    );

    const tampered = structuredClone(result);
    tampered.hashes.requestSha256 = "f".repeat(64);
    assert.throws(
      () => appendWalkForwardResult(ledger, input, { result: tampered, verification }, "2026-12-06T13:01:00Z", { trials: 1, tip: first.hash }),
      /WALK_FORWARD_LEDGER_REQUEST_HASH_MISMATCH/
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("evaluation look accounting uses a conservative predeclared upper bound and stays exploratory", () => {
  const input = request();
  const result = runWalkForwardRequest(input);
  const accounting = result.aggregate.lookAccounting;
  const validationLimit = Math.min(3, input.parameterGrid.length);
  assert.equal(accounting.declaredLookCount, result.windowPlan.totalWindows * (input.parameterGrid.length * 2 + validationLimit + 1));
  assert.ok(accounting.observedLookCount <= accounting.declaredLookCount);
  assert.equal(accounting.correctionStatus, "CUMULATIVE_ALPHA_SPENDING_AND_PBO_RECORDED_SEPARATELY");
  assert.equal(result.searchAdjustment.familywise.currentDeclaredLookCount, input.parameterGrid.length);
  assert.equal(result.searchAdjustment.familywise.priorDeclaredLookCount, 0);
  assert.equal(result.searchAdjustment.status, "NOT_ESTIMABLE_INSUFFICIENT_WINDOWS");
  assert.equal(verifyWalkForwardResult(input, result).status, "PASS");

  const tampered = structuredClone(result);
  tampered.aggregate.lookAccounting.observedLookCount += 1;
  tampered.hashes.aggregateResultSha256 = canonicalHash(tampered.aggregate);
  const verification = verifyWalkForwardResult(input, tampered);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((message) => message.includes("lookAccounting")));
});

test("Walk-Forward runner and verifier ignore a caller-forged ledger source string", () => {
  const input = request();
  const forgedOptions = {
    priorDeclaredLookCount: 0,
    priorLookCountSource: "VERIFIED_HASH_CHAINED_ALPHA_LAB_LEDGER"
  };
  const result = runWalkForwardRequest(input, forgedOptions);
  assert.equal(result.searchAdjustment.priorLookCountSource, "CALLER_SUPPLIED_PRIOR_LOOK_COUNT");
  assert.equal(verifyWalkForwardResult(input, result, forgedOptions).status, "PASS");

  const forgedResult = structuredClone(result);
  forgedResult.searchAdjustment.priorLookCountSource = "VERIFIED_HASH_CHAINED_ALPHA_LAB_LEDGER";
  forgedResult.hashes.searchAdjustmentSha256 = canonicalHash(forgedResult.searchAdjustment);
  const verification = verifyWalkForwardResult(input, forgedResult, forgedOptions);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((message) => message.includes("searchAdjustment")));
});

test("family-wise look counting uses the conservative legacy declared count for older ledger rows", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "walk-forward-legacy-look-count-"));
  const ledger = path.join(directory, "results.jsonl");
  try {
    const row = appendTrial(ledger, {
      ideaId: "legacy-wf",
      variantId: "legacy-wf-v1",
      kept: false,
      parameters: { experimentKind: "WALK_FORWARD", declaredLookCount: 37, familywiseLookCount: 1 }
    }, "2026-12-06T13:00:00Z", { trials: 0, tip: ZERO_HASH }, true);
    assert.deepEqual(countVerifiedFamilywiseLooks(ledger, { trials: 1, tip: row.hash }), {
      priorDeclaredLookCount: 37,
      priorLookCountFallbackRows: 1,
      countedRows: 1,
      verifiedLedgerRows: 1
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("legacy failed rows fail closed when their request grid cannot be reconstructed", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "walk-forward-legacy-unverified-look-count-"));
  try {
    const cases = [
      { verificationStatus: "FAIL" },
      { resultStatus: "FAIL" }
    ];
    for (const [index, statuses] of cases.entries()) {
      const ledger = path.join(directory, `results-${index}.jsonl`);
      const row = appendTrial(ledger, {
        ideaId: `legacy-wf-failed-${index}`,
        variantId: `legacy-wf-failed-v1-${index}`,
        kept: false,
        parameters: {
          experimentKind: "WALK_FORWARD",
          declaredLookCount: 37,
          familywiseLookCount: 1,
          ...statuses
        }
      }, "2026-12-06T13:00:00Z", { trials: 0, tip: ZERO_HASH }, true);

      assert.throws(
        () => countVerifiedFamilywiseLooks(ledger, { trials: 1, tip: row.hash }),
        /WALK_FORWARD_LEDGER_LEGACY_UNVERIFIED_LOOK_COUNT_REQUIRES_RECONCILIATION/
      );
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("verification failures remain ledgered and familywise counts come from the request grid", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "walk-forward-ledger-verification-fail-"));
  const ledger = path.join(directory, "results.jsonl");
  try {
    const input = request();
    const result = runWalkForwardRequest(input);
    result.searchAdjustment.familywise.currentDeclaredLookCount = 1;
    const verification = { status: "FAIL", errors: ["search-adjustment look count mismatch"] };
    const row = appendWalkForwardResult(ledger, input, { result, verification }, "2026-12-06T13:00:00Z", { trials: 0, tip: ZERO_HASH });

    assert.equal(row.parameters.verificationStatus, "FAIL");
    assert.equal(row.parameters.familywiseLookCount, input.parameterGrid.length);
    assert.equal(row.parameters.familywiseLookCountSource, "REQUEST_GRID_V1");
    assert.equal(row.parameters.candidateGridSha256, canonicalHash(input.parameterGrid));
    assert.equal(countVerifiedFamilywiseLooks(ledger, { trials: 1, tip: row.hash }).priorDeclaredLookCount, input.parameterGrid.length);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("ledger chain detects edited rows and an anchor detects a removed result", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "walk-forward-ledger-"));
  const ledger = path.join(directory, "results.jsonl");
  try {
    const input = request();
    const result = runWalkForwardRequest(input);
    const verification = verifyWalkForwardResult(input, result);
    const first = appendWalkForwardResult(ledger, input, { result, verification }, "2026-12-06T13:00:00Z", { trials: 0, tip: ZERO_HASH });
    const anchor = { trials: 1, tip: first.hash };
    const row = JSON.parse(fs.readFileSync(ledger, "utf8").trim());

    fs.writeFileSync(ledger, JSON.stringify({ ...row, kept: true }) + "\n");
    assert.throws(() => verifyWalkForwardResultLedger(ledger, anchor), /TRIAL_LOG_INVALID/);

    fs.writeFileSync(ledger, "");
    assert.throws(() => verifyWalkForwardResultLedger(ledger, anchor), /TRIAL_LOG_TRUNCATED/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("CLI appends only with an explicit timestamp and externally supplied anchor", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "walk-forward-ledger-cli-"));
  const requestPath = path.join(directory, "request.json");
  const outputPath = path.join(directory, "result.json");
  const ledgerPath = path.join(directory, "results.jsonl");
  try {
    const input = request();
    fs.writeFileSync(requestPath, JSON.stringify(input));
    const withoutLedger = spawnSync(process.execPath, [
      "scripts/run-walk-forward.js", "--request", requestPath, "--output", path.join(directory, "unledgered.json")
    ], { encoding: "utf8" });
    assert.equal(withoutLedger.status, 1);
    assert.match(withoutLedger.stderr, /usage:.*--ledger/);
    assert.equal(fs.existsSync(path.join(directory, "unledgered.json")), false);

    const run = spawnSync(process.execPath, [
      "scripts/run-walk-forward.js", "--request", requestPath, "--output", outputPath,
      "--ledger", ledgerPath, "--ledger-at", "2026-12-06T13:00:00Z",
      "--ledger-anchor-trials", "0", "--ledger-anchor-tip", ZERO_HASH
    ], { encoding: "utf8" });
    assert.equal(run.status, 0, `${run.stderr}\n${run.stdout}`);
    assert.match(run.stdout, /look reservation sequence: 1, tip: [a-f0-9]{64}/);
    assert.match(run.stdout, /ledger sequence: 2, tip: [a-f0-9]{64}/);
    const rows = fs.readFileSync(ledgerPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(rows.length, 2);
    const reservation = rows[0];
    const row = rows[1];
    const output = JSON.parse(fs.readFileSync(outputPath, "utf8"));
    assert.equal(reservation.parameters.recordType, "LOOK_RESERVATION");
    assert.equal(reservation.parameters.familywiseLookCount, input.parameterGrid.length);
    assert.equal(row.parameters.recordType, "RUN_RESULT");
    assert.equal(row.parameters.lookReservationSeq, reservation.seq);
    assert.equal(row.parameters.lookReservationHash, reservation.hash);
    assert.equal(output.result.searchAdjustment.priorLookCountSource, "CALLER_SELECTED_HASH_CHAIN_CONSISTENT_SNAPSHOT");
    assert.equal(output.result.searchAdjustment.historicalCoverage, "CALLER_SELECTED_HASH_CHAINED_SNAPSHOT_ONLY; OPERATOR_WIDE_HISTORY_NOT_AUTHENTICATED");
    assert.deepEqual(output.result.searchAdjustment.familywise.statisticalSignals, []);
    assert.equal(row.parameters.outputSha256, canonicalHash(output));
    assert.equal(verifyWalkForwardResultLedger(ledgerPath, { trials: 2, tip: row.hash }).valid, true);
    assert.equal(countVerifiedFamilywiseLooks(ledgerPath, { trials: 2, tip: row.hash }).priorDeclaredLookCount, input.parameterGrid.length);

    const secondOutputPath = path.join(directory, "second-valid.json");
    const secondRun = spawnSync(process.execPath, [
      "scripts/run-walk-forward.js", "--request", requestPath, "--output", secondOutputPath,
      "--ledger", ledgerPath, "--ledger-at", "2026-12-06T13:00:15Z",
      "--ledger-anchor-trials", "2", "--ledger-anchor-tip", row.hash
    ], { encoding: "utf8" });
    assert.equal(secondRun.status, 0, `${secondRun.stderr}\n${secondRun.stdout}`);
    const allRows = fs.readFileSync(ledgerPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(allRows.length, 4);
    const secondReservation = allRows[2];
    const secondRow = allRows[3];
    const secondOutput = JSON.parse(fs.readFileSync(secondOutputPath, "utf8"));
    assert.equal(secondOutput.result.searchAdjustment.familywise.priorDeclaredLookCount, input.parameterGrid.length);
    assert.equal(secondOutput.result.searchAdjustment.priorLookCountSource, "CALLER_SELECTED_HASH_CHAIN_CONSISTENT_SNAPSHOT");
    assert.equal(secondOutput.result.searchAdjustment.familywise.candidateTests[0].lookOrdinal, input.parameterGrid.length + 1);
    assert.equal(secondRow.parameters.familywiseLookCount, input.parameterGrid.length);
    assert.equal(secondRow.parameters.lookReservationSeq, secondReservation.seq);
    assert.equal(verifyWalkForwardResultLedger(ledgerPath, { trials: 4, tip: secondRow.hash }).valid, true);
    assert.equal(countVerifiedFamilywiseLooks(ledgerPath, { trials: 4, tip: secondRow.hash }).priorDeclaredLookCount, input.parameterGrid.length * 2);

    const lockPath = `${ledgerPath}.lock`;
    const lockedOutput = path.join(directory, "locked.json");
    fs.writeFileSync(lockPath, "held");
    const busy = spawnSync(process.execPath, [
      "scripts/run-walk-forward.js", "--request", requestPath, "--output", lockedOutput,
      "--ledger", ledgerPath, "--ledger-at", "2026-12-06T13:00:30Z",
      "--ledger-anchor-trials", "4", "--ledger-anchor-tip", secondRow.hash
    ], { encoding: "utf8" });
    assert.equal(busy.status, 1);
    assert.match(busy.stderr, /TRIAL_LOG_BUSY/);
    assert.equal(fs.existsSync(lockedOutput), false);
    fs.rmSync(lockPath);

    const invalidAnchorRun = spawnSync(process.execPath, [
      "scripts/run-walk-forward.js", "--request", requestPath, "--output", path.join(directory, "second.json"),
      "--ledger", ledgerPath, "--ledger-at", "2026-12-06T13:01:00Z",
      "--ledger-anchor-trials", "2", "--ledger-anchor-tip", ZERO_HASH
    ], { encoding: "utf8" });
    assert.equal(invalidAnchorRun.status, 1);
    assert.match(invalidAnchorRun.stderr, /TRIAL_LOG_ANCHOR_MISMATCH/);
    assert.equal(fs.existsSync(path.join(directory, "second.json")), false);
    assert.equal(verifyWalkForwardResultLedger(ledgerPath, { trials: 4, tip: secondRow.hash }).valid, true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("CLI reserves family-wise looks before a process can die in the first backtest", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "walk-forward-ledger-reservation-crash-"));
  const requestPath = path.join(directory, "request.json");
  const outputPath = path.join(directory, "result.json");
  const ledgerPath = path.join(directory, "results.jsonl");
  const preloadPath = path.join(directory, "abort-on-backtest.js");
  try {
    const input = request();
    fs.writeFileSync(requestPath, JSON.stringify(input));
    fs.writeFileSync(preloadPath, [
      '"use strict";',
      'const Module = require("node:module");',
      'const originalLoad = Module._load;',
      'Module._load = function(request, parent, isMain) {',
      '  const loaded = originalLoad.apply(this, arguments);',
      '  const normalizedRequest = typeof request === "string" ? request.split(String.fromCharCode(92)).join("/") : "";',
      '  if (normalizedRequest.endsWith("strategy/backtestEngine.js")) {',
      '    return { ...loaded, runBacktest: () => process.exit(77) };',
      '  }',
      '  return loaded;',
      '};'
    ].join("\n"));

    const interrupted = spawnSync(process.execPath, ["--require", preloadPath,
      "scripts/run-walk-forward.js", "--request", requestPath, "--output", outputPath,
      "--ledger", ledgerPath, "--ledger-at", "2026-12-06T13:00:00Z",
      "--ledger-anchor-trials", "0", "--ledger-anchor-tip", ZERO_HASH
    ], { encoding: "utf8" });
    assert.equal(interrupted.status, 77, `${interrupted.stderr}\n${interrupted.stdout}`);
    assert.match(interrupted.stdout, /look reservation sequence: 1/);
    assert.equal(fs.existsSync(outputPath), false);

    const rows = fs.readFileSync(ledgerPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].parameters.recordType, "LOOK_RESERVATION");
    assert.equal(rows[0].parameters.familywiseLookCount, input.parameterGrid.length);
    assert.equal(countVerifiedFamilywiseLooks(ledgerPath, { trials: 1, tip: rows[0].hash }).priorDeclaredLookCount, input.parameterGrid.length);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("CLI persists an invalid request without reserving family-wise looks", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "walk-forward-ledger-invalid-request-"));
  const requestPath = path.join(directory, "request.json");
  const outputPath = path.join(directory, "result.json");
  const ledgerPath = path.join(directory, "results.jsonl");
  try {
    const input = request();
    delete input.market;
    fs.writeFileSync(requestPath, JSON.stringify(input));
    const run = spawnSync(process.execPath, [
      "scripts/run-walk-forward.js", "--request", requestPath, "--output", outputPath,
      "--ledger", ledgerPath, "--ledger-at", "2026-12-06T13:00:00Z",
      "--ledger-anchor-trials", "0", "--ledger-anchor-tip", ZERO_HASH
    ], { encoding: "utf8" });
    assert.equal(run.status, 1, `${run.stderr}\n${run.stdout}`);
    const output = JSON.parse(fs.readFileSync(outputPath, "utf8"));
    assert.equal(output.result.status, "FAIL");
    assert.equal(output.verification.status, "SKIPPED_REQUEST_INVALID");
    const row = JSON.parse(fs.readFileSync(ledgerPath, "utf8").trim());
    assert.equal(row.parameters.recordType, "UNRESERVED_RESULT");
    assert.equal(row.parameters.requestedFamilywiseLookCount, input.parameterGrid.length);
    assert.equal(row.parameters.familywiseLookCount, 0);
    assert.equal(row.parameters.declaredLookCount, 0);
    assert.equal(countVerifiedFamilywiseLooks(ledgerPath, { trials: 1, tip: row.hash }).priorDeclaredLookCount, 0);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("the ledger refuses result records that violate the exploration-only contract", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "walk-forward-ledger-"));
  const ledger = path.join(directory, "results.jsonl");
  try {
    const input = request();
    const result = runWalkForwardRequest(input);
    const verification = verifyWalkForwardResult(input, result);
    assert.throws(
      () => appendWalkForwardResult(ledger, input, { result: { ...result, promotionEligible: true }, verification }, "2026-12-06T13:00:00Z", { trials: 0, tip: ZERO_HASH }),
      /WALK_FORWARD_LEDGER_PROMOTION_CONTRACT_INVALID/
    );
    assert.equal(fs.existsSync(ledger), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("request-level failures are still appended as unsuccessful exploration attempts", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "walk-forward-ledger-failed-"));
  const ledger = path.join(directory, "results.jsonl");
  try {
    const input = request();
    delete input.market;
    const result = runWalkForwardRequest(input);
    assert.equal(result.status, "FAIL");
    assert.equal(result.hashes, null);
    const verification = { status: "SKIPPED_REQUEST_INVALID", errors: [] };
    const row = appendWalkForwardResult(ledger, input, { result, verification }, "2026-12-06T13:00:00Z", { trials: 0, tip: ZERO_HASH });
    assert.equal(row.parameters.resultStatus, "FAIL");
    assert.equal(row.parameters.verificationStatus, "SKIPPED_REQUEST_INVALID");
    assert.equal(verifyWalkForwardResultLedger(ledger, { trials: 1, tip: row.hash }).valid, true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
