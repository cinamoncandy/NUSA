"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { canonicalHash } = require("../scripts/lib/canonical-hash.js");
const { runParameterRobustnessRequest } = require("../scripts/lib/parameter-robustness-runner.js");
const { verifyParameterRobustnessResult } = require("../scripts/lib/parameter-robustness-verifier.js");
const {
  ZERO_HASH,
  appendParameterRobustnessResult,
  verifyParameterRobustnessResultLedger,
  countVerifiedFamilywiseLooks
} = require("../scripts/lib/walk-forward-result-ledger.js");

function candle(openTime, close) {
  return { market: "KRW-BTC", interval: "1m", openTime, closeTime: openTime + 60_000, open: close, high: close + 5, low: close - 5, close, volume: 1 };
}

function request() {
  return {
    schemaVersion: 1,
    id: "ROBUST-LEDGER-CLI",
    market: "KRW-BTC",
    candles: Array.from({ length: 300 }, (_, index) => candle(index * 60_000, Math.round(100_000 + Math.sin(index / 6) * 800 + Math.sin(index / 40) * 4000))),
    referenceParameters: [{ source: "PRODUCTION_DEFAULT", shortWindow: 5, longWindow: 20 }],
    neighborhood: { shortOffsets: [-2, -1, 0, 1, 2], longOffsets: [-5, -2, 0, 2, 5] },
    minimumTrades: 0,
    execution: { initialCash: 10_000_000, executionCosts: { spreadBps: 0 }, latencyCandles: 0, riskPolicy: {} },
    evaluation: { mode: "FULL_SAMPLE" },
    costConditions: [
      { name: "BASE", feeRate: 0.0005, slippageBps: 10 },
      { name: "MODERATE", feeRate: 0.001, slippageBps: 10 },
      { name: "SEVERE", feeRate: 0.002, slippageBps: 30 }
    ]
  };
}

function runCli(requestPath, outputPath, ledgerPath, at, trials, tip) {
  return spawnSync(process.execPath, [
    "scripts/run-parameter-robustness.js", "--request", requestPath, "--output", outputPath,
    "--ledger", ledgerPath, "--ledger-at", at,
    "--ledger-anchor-trials", String(trials), "--ledger-anchor-tip", tip
  ], { encoding: "utf8" });
}

test("Parameter Robustness runner and verifier ignore a caller-forged ledger source string", () => {
  const input = request();
  const forgedOptions = {
    priorDeclaredLookCount: 0,
    priorLookCountSource: "VERIFIED_HASH_CHAINED_ALPHA_LAB_LEDGER"
  };
  const result = runParameterRobustnessRequest(input, forgedOptions);
  assert.equal(result.searchAdjustment.priorLookCountSource, "CALLER_SUPPLIED_PRIOR_LOOK_COUNT");
  assert.equal(verifyParameterRobustnessResult(input, result, forgedOptions).status, "PASS");

  const forgedResult = structuredClone(result);
  forgedResult.searchAdjustment.priorLookCountSource = "VERIFIED_HASH_CHAINED_ALPHA_LAB_LEDGER";
  forgedResult.hashes.searchAdjustmentSha256 = canonicalHash(forgedResult.searchAdjustment);
  const verification = verifyParameterRobustnessResult(input, forgedResult, forgedOptions);
  assert.equal(verification.status, "FAIL");
  assert.ok(verification.errors.some((message) => message.includes("searchAdjustment")));
});

test("Parameter Robustness CLI logs candidate looks before writing output, including failed requests", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "parameter-robustness-ledger-"));
  const requestPath = path.join(directory, "request.json");
  const outputPath = path.join(directory, "result.json");
  const ledgerPath = path.join(directory, "results.jsonl");
  try {
    const input = request();
    fs.writeFileSync(requestPath, JSON.stringify(input));

    const withoutLedger = spawnSync(process.execPath, [
      "scripts/run-parameter-robustness.js", "--request", requestPath,
      "--output", path.join(directory, "unledgered.json")
    ], { encoding: "utf8" });
    assert.equal(withoutLedger.status, 1);
    assert.match(withoutLedger.stderr, /usage:.*--ledger/);
    assert.equal(fs.existsSync(path.join(directory, "unledgered.json")), false);

    const run = runCli(requestPath, outputPath, ledgerPath, "2026-12-06T13:00:00Z", 0, ZERO_HASH);
    assert.equal(run.status, 0, `${run.stderr}\n${run.stdout}`);
    const row = JSON.parse(fs.readFileSync(ledgerPath, "utf8").trim());
    const output = JSON.parse(fs.readFileSync(outputPath, "utf8"));
    assert.equal(output.result.searchAdjustment.priorLookCountSource, "VERIFIED_HASH_CHAINED_ALPHA_LAB_LEDGER");
    assert.equal(row.parameters.experimentKind, "PARAMETER_ROBUSTNESS");
    assert.equal(row.parameters.outputSha256, canonicalHash(output));
    assert.equal(row.parameters.requestSha256, canonicalHash(input));
    assert.equal(row.parameters.declaredLookCount, output.result.candidates.length);
    assert.equal(row.parameters.familywiseLookCount, output.result.candidates.length);
    assert.equal(row.parameters.familywiseLookCountSource, "REQUEST_GRID_V1");
    assert.equal(countVerifiedFamilywiseLooks(ledgerPath, { trials: 1, tip: row.hash }).priorDeclaredLookCount, output.result.candidates.length);
    assert.equal(row.kept, false);
    assert.equal(verifyParameterRobustnessResultLedger(ledgerPath, { trials: 1, tip: row.hash }).valid, true);

    const lockPath = `${ledgerPath}.lock`;
    const lockedOutput = path.join(directory, "locked.json");
    fs.writeFileSync(lockPath, "held");
    const busy = runCli(requestPath, lockedOutput, ledgerPath, "2026-12-06T13:01:00Z", 1, row.hash);
    assert.equal(busy.status, 1);
    assert.match(busy.stderr, /TRIAL_LOG_BUSY/);
    assert.equal(fs.existsSync(lockedOutput), false);
    fs.rmSync(lockPath);

    const invalid = request();
    delete invalid.market;
    const invalidPath = path.join(directory, "invalid.json");
    const invalidOutput = path.join(directory, "invalid-result.json");
    fs.writeFileSync(invalidPath, JSON.stringify(invalid));
    const failed = runCli(invalidPath, invalidOutput, ledgerPath, "2026-12-06T13:02:00Z", 1, row.hash);
    assert.equal(failed.status, 1);
    assert.match(failed.stdout, /ledger sequence: 2/);
    const rows = fs.readFileSync(ledgerPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(rows.length, 2);
    assert.equal(rows[1].kept, false);
    assert.equal(rows[1].parameters.resultStatus, "FAIL");
    assert.equal(rows[1].parameters.verificationStatus, "SKIPPED_REQUEST_INVALID");
    assert.equal(verifyParameterRobustnessResultLedger(ledgerPath, { trials: 2, tip: rows[1].hash }).valid, true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("verification-failed Parameter Robustness attempts count the request-derived candidate grid", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "parameter-robustness-ledger-verification-fail-"));
  const ledgerPath = path.join(directory, "results.jsonl");
  try {
    const input = {
      id: "ROBUST-GENERIC-LEDGER-FAIL",
      candidateGrid: [
        { key: "candidate-a", parameters: { period: 8 }, neighbors: ["candidate-b"] },
        { key: "candidate-b", parameters: { period: 12 }, neighbors: ["candidate-a"] }
      ]
    };
    const result = {
      researchConclusion: "EXPLORATION_ONLY",
      promotionEligible: false,
      status: "PASS",
      candidates: [],
      searchAdjustment: { familywise: { currentDeclaredLookCount: 1 } },
      hashes: { requestSha256: canonicalHash(input), neighborhoodGridSha256: canonicalHash([]) }
    };
    const verification = { status: "FAIL", errors: ["candidate grid mismatch"] };
    const row = appendParameterRobustnessResult(ledgerPath, input, { result, verification }, "2026-12-06T13:00:00Z", { trials: 0, tip: ZERO_HASH });
    const declaredLookCount = input.candidateGrid.length;

    assert.equal(row.parameters.verificationStatus, "FAIL");
    assert.equal(row.parameters.familywiseLookCount, declaredLookCount);
    assert.equal(row.parameters.familywiseLookCountSource, "REQUEST_GRID_V1");
    assert.equal(row.parameters.candidateGridSha256, canonicalHash(input.candidateGrid));
    assert.equal(countVerifiedFamilywiseLooks(ledgerPath, { trials: 1, tip: row.hash }).priorDeclaredLookCount, declaredLookCount);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("legacy Parameter Robustness familywise count is reconstructed from request offsets", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "parameter-robustness-ledger-legacy-grid-"));
  const ledgerPath = path.join(directory, "results.jsonl");
  try {
    const input = request();
    const result = {
      researchConclusion: "EXPLORATION_ONLY",
      promotionEligible: false,
      status: "PASS",
      candidates: [],
      searchAdjustment: { familywise: { currentDeclaredLookCount: 1 } },
      hashes: { requestSha256: canonicalHash(input), neighborhoodGridSha256: canonicalHash([]) }
    };
    const verification = { status: "FAIL", errors: ["candidate grid count mismatch"] };
    const row = appendParameterRobustnessResult(ledgerPath, input, { result, verification }, "2026-12-06T13:00:00Z", { trials: 0, tip: ZERO_HASH });

    assert.equal(row.parameters.verificationStatus, "FAIL");
    assert.equal(row.parameters.familywiseLookCount, 25);
    assert.equal(row.parameters.familywiseLookCountSource, "REQUEST_GRID_V1");
    assert.equal(countVerifiedFamilywiseLooks(ledgerPath, { trials: 1, tip: row.hash }).priorDeclaredLookCount, 25);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
