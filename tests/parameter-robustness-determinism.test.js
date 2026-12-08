const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { runParameterRobustnessRequest } = require("../scripts/lib/parameter-robustness-runner.js");
const { runCli } = require("../scripts/run-parameter-robustness.js");
const { writeExclusiveOutput } = require("../scripts/lib/write-exclusive-output.js");

function candle(openTime, close) {
  return { market: "KRW-BTC", interval: "1m", openTime, closeTime: openTime + 60_000, open: close, high: close + 5, low: close - 5, close, volume: 1 };
}
function trendingCandles(count) {
  return Array.from({ length: count }, (_, i) => candle(i * 60_000, Math.round(100_000 + Math.sin(i / 6) * 800 + Math.sin(i / 40) * 4000)));
}

function baseRequest() {
  return {
    schemaVersion: 1,
    id: "ROBUST-DETERMINISM-001",
    market: "KRW-BTC",
    candles: trendingCandles(300),
    referenceParameters: [{ source: "PRODUCTION_DEFAULT", shortWindow: 5, longWindow: 20 }],
    neighborhood: { shortOffsets: [-1, 0, 1], longOffsets: [-2, 0, 2] },
    minimumTrades: 0,
    execution: { initialCash: 10_000_000, executionCosts: { spreadBps: 0 }, latencyCandles: 0, riskPolicy: {} },
    evaluation: { mode: "FULL_SAMPLE" },
    costConditions: [
      { name: "BASE", feeRate: 0.0005, slippageBps: 5 },
      { name: "MODERATE", feeRate: 0.001, slippageBps: 10 },
      { name: "SEVERE", feeRate: 0.002, slippageBps: 30 }
    ]
  };
}

test("running the same request twice produces identical status, aggregate, and hashes", () => {
  const request = baseRequest();
  const first = runParameterRobustnessRequest(request);
  const second = runParameterRobustnessRequest(request);
  assert.equal(first.status, second.status);
  assert.deepEqual(first.aggregate, second.aggregate);
  assert.deepEqual(first.hashes, second.hashes);
});

test("requestSha256 changes when any request field changes", () => {
  const first = runParameterRobustnessRequest(baseRequest());
  const mutated = baseRequest();
  mutated.minimumTrades = 3;
  const second = runParameterRobustnessRequest(mutated);
  assert.notEqual(first.hashes.requestSha256, second.hashes.requestSha256);
});

test("CLI wrapper refuses to overwrite an existing output file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "robust-cli-test-"));
  const requestPath = path.join(dir, "request.json");
  const outputPath = path.join(dir, "result.json");
  fs.writeFileSync(requestPath, JSON.stringify(baseRequest()));

  const first = spawnSync(process.execPath, ["scripts/run-parameter-robustness.js", "--request", requestPath, "--output", outputPath], { encoding: "utf8" });
  assert.equal(first.status, 0, first.stderr);
  assert.ok(fs.existsSync(outputPath));

  const second = spawnSync(process.execPath, ["scripts/run-parameter-robustness.js", "--request", requestPath, "--output", outputPath], { encoding: "utf8" });
  assert.equal(second.status, 1);
  assert.match(second.stderr, /refusing to overwrite/);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("parameter-robustness CLI uses the shared exclusive-output publisher", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "robust-cli-atomic-test-"));
  const requestPath = path.join(dir, "request.json");
  const outputPath = path.join(dir, "result.json");
  fs.writeFileSync(requestPath, JSON.stringify(baseRequest()));

  let writerCalls = 0;
  const run = runCli({
    argv: ["--request", requestPath, "--output", outputPath],
    stdout: { write() {} },
    stderr: { write() {} },
    writeExclusiveOutput(filePath, contents) {
      writerCalls += 1;
      assert.equal(filePath, outputPath);
      writeExclusiveOutput(filePath, contents);
    }
  });
  assert.equal(run.exitCode, 0);
  assert.equal(writerCalls, 1);
  const written = JSON.parse(fs.readFileSync(outputPath, "utf8"));
  assert.equal(written.verification.status, "PASS");
  assert.deepEqual(fs.readdirSync(dir).sort(), ["request.json", "result.json"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("parameter-robustness CLI preserves a result published by a racing invocation", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "robust-cli-race-test-"));
  const requestPath = path.join(dir, "request.json");
  const outputPath = path.join(dir, "result.json");
  const racedContents = "published by another invocation\n";
  fs.writeFileSync(requestPath, JSON.stringify(baseRequest()));

  const run = runCli({
    argv: ["--request", requestPath, "--output", outputPath],
    stdout: { write() {} },
    stderr: { write() {} },
    writeExclusiveOutput(filePath, contents) {
      assert.equal(filePath, outputPath);
      fs.writeFileSync(outputPath, racedContents, { flag: "wx" });
      writeExclusiveOutput(filePath, contents);
    }
  });

  assert.equal(run.exitCode, 1);
  assert.equal(fs.readFileSync(outputPath, "utf8"), racedContents);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["request.json", "result.json"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("CLI wrapper writes a result whose independent verification status is PASS", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "robust-cli-test-"));
  const requestPath = path.join(dir, "request.json");
  const outputPath = path.join(dir, "result.json");
  fs.writeFileSync(requestPath, JSON.stringify(baseRequest()));

  const run = spawnSync(process.execPath, ["scripts/run-parameter-robustness.js", "--request", requestPath, "--output", outputPath], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const written = JSON.parse(fs.readFileSync(outputPath, "utf8"));
  assert.equal(written.result.status, "PASS", JSON.stringify(written.result.failures));
  assert.equal(written.verification.status, "PASS", JSON.stringify(written.verification.errors));

  fs.rmSync(dir, { recursive: true, force: true });
});
