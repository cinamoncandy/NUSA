"use strict";

/**
 * Shared, deterministic Stage 1 helpers for the existing walk-forward runner.
 * This module contains contracts and statistics only; it does not load data,
 * create strategies, register hypotheses, or grant a promotion/PAPER decision.
 */
const { canonicalHash } = require("./canonical-hash.js");
const fs = require("node:fs");
const path = require("node:path");

const MAX_LEDGER_BYTES = 32 * 1024 * 1024;

function assertLedgerPath(filePath, allowedRoot) {
  const resolvedFile = path.resolve(filePath);
  const resolvedRoot = path.resolve(allowedRoot);
  if (path.dirname(resolvedFile) !== resolvedRoot) throw new Error("ledger path must be a direct child of the approved reports directory");
  if (path.basename(resolvedFile).endsWith(".lock")) throw new Error("ledger path cannot use the lock-file suffix");
  return resolvedFile;
}

function noFollowFlag() {
  const flag = fs.constants.O_NOFOLLOW;
  if (!Number.isSafeInteger(flag) || flag === 0) throw new Error("LEDGER_NOFOLLOW_UNAVAILABLE");
  return flag;
}

function readLedgerFile(filePath) {
  let fd;
  try { fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | noFollowFlag()); }
  catch (error) { if (error?.code === "ENOENT") return []; throw error; }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new Error("LEDGER_NOT_REGULAR");
    if (stat.size > MAX_LEDGER_BYTES) throw new Error("LEDGER_OVER_LIMIT");
    const bytes = fs.readFileSync(fd);
    if (bytes.length === 0) return [];
    if (bytes[bytes.length - 1] !== 0x0a) throw new Error("LEDGER_PARTIAL_FINAL_ROW");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const lines = text.slice(0, -1).split("\n");
    return lines.map((line) => JSON.parse(line));
  } finally { fs.closeSync(fd); }
}

function readLedgerCheckpoint(filePath) {
  let fd;
  try { fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | noFollowFlag()); }
  catch (error) { if (error?.code === "ENOENT") return null; throw error; }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 1024) throw new Error("LEDGER_CHECKPOINT_INVALID");
    return JSON.parse(fs.readFileSync(fd, "utf8"));
  } finally { fs.closeSync(fd); }
}

function writeLedgerCheckpointAtomic(filePath, checkpoint) {
  const tempPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  let fd;
  try {
    fd = fs.openSync(tempPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollowFlag(), 0o600);
    fs.writeFileSync(fd, `${JSON.stringify(checkpoint)}\n`);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tempPath, filePath);
  } finally {
    if (fd != null) fs.closeSync(fd);
    try { fs.unlinkSync(tempPath); } catch (error) { if (error?.code !== "ENOENT") throw error; }
  }
}

function verifyLedgerCheckpoint(filePath, records) {
  const checkpointPath = `${filePath}.checkpoint.json`;
  const checkpoint = readLedgerCheckpoint(checkpointPath);
  const exists = fs.existsSync(filePath);
  if (!exists && checkpoint == null) return { status: "PASS", count: 0, tailHash: "0".repeat(64), errors: [] };
  if (!exists || checkpoint == null) return { status: "FAIL", count: records.length, tailHash: records.at(-1)?.hash ?? "0".repeat(64), errors: ["ledger/checkpoint presence mismatch"] };
  const chain = verifyLedgerRecords(records);
  if (checkpoint.schemaVersion !== 1 || checkpoint.count !== chain.count || checkpoint.tailHash !== chain.tailHash) {
    return { status: "FAIL", count: chain.count, tailHash: chain.tailHash, errors: [...chain.errors, "ledger checkpoint does not match the append-only tail"] };
  }
  return chain;
}

function appendLedgerFileSync(filePath, payloads, options = {}) {
  if (!Array.isArray(payloads) || payloads.length === 0) throw new Error("ledger append requires at least one payload");
  const resolvedFile = assertLedgerPath(filePath, options.allowedRoot);
  const rootFd = fs.openSync(path.dirname(resolvedFile), fs.constants.O_RDONLY | (fs.constants.O_DIRECTORY ?? 0));
  const lockPath = `${resolvedFile}.lock`;
  let lockFd;
  let ledgerFd;
  try {
    lockFd = fs.openSync(lockPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | noFollowFlag(), 0o600);
    fs.writeFileSync(lockFd, `${process.pid}\n`);
    fs.fsyncSync(lockFd);
    const current = readLedgerFile(resolvedFile);
    if (verifyLedgerCheckpoint(resolvedFile, current).status !== "PASS") throw new Error("refusing to append to an invalid ledger/checkpoint pair");
    const historicalRunIds = new Set(current.map((record) => record.payload?.runId).filter(Boolean));
    for (const payload of payloads) {
      if (payload?.runId && historicalRunIds.has(payload.runId)) throw new Error(`duplicate ledger runId: ${payload.runId}`);
    }
    const additions = [];
    let previous = current.at(-1) ?? null;
    for (const payload of payloads) {
      const record = createLedgerRecord(payload, previous);
      additions.push(record);
      previous = record;
    }
    const existing = fs.existsSync(resolvedFile);
    const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | noFollowFlag() | (existing ? 0 : fs.constants.O_CREAT | fs.constants.O_EXCL);
    ledgerFd = fs.openSync(resolvedFile, flags, 0o600);
    const ledgerStat = fs.fstatSync(ledgerFd);
    if (!ledgerStat.isFile()) throw new Error("LEDGER_NOT_REGULAR");
    const bytes = Buffer.from(`${additions.map((record) => JSON.stringify(record)).join("\n")}\n`, "utf8");
    if (ledgerStat.size + bytes.length > MAX_LEDGER_BYTES) throw new Error("LEDGER_OVER_LIMIT");
    let offset = 0;
    while (offset < bytes.length) offset += fs.writeSync(ledgerFd, bytes, offset, bytes.length - offset);
    fs.fsyncSync(ledgerFd);
    fs.fsyncSync(rootFd);
    const verified = readLedgerFile(resolvedFile);
    const verification = verifyLedgerRecords(verified);
    if (verification.status !== "PASS") throw new Error("ledger verification failed after append");
    writeLedgerCheckpointAtomic(`${resolvedFile}.checkpoint.json`, { schemaVersion: 1, count: verification.count, tailHash: verification.tailHash });
    fs.fsyncSync(rootFd);
    const verifiedPair = verifyLedgerFileSync(resolvedFile, { allowedRoot: path.dirname(resolvedFile) });
    if (verifiedPair.status !== "PASS") throw new Error("ledger/checkpoint verification failed after append");
    return { status: verifiedPair.status, count: verifiedPair.count, tailHash: verifiedPair.tailHash, errors: verifiedPair.errors };
  } finally {
    if (ledgerFd != null) fs.closeSync(ledgerFd);
    if (lockFd != null) {
      fs.closeSync(lockFd);
      fs.unlinkSync(lockPath);
    }
    fs.closeSync(rootFd);
  }
}

function verifyLedgerFileSync(filePath, options = {}) {
  const resolvedFile = assertLedgerPath(filePath, options.allowedRoot);
  const records = readLedgerFile(resolvedFile);
  return { ...verifyLedgerCheckpoint(resolvedFile, records), records };
}

function validateGauntletPolicy(policy, candidateCount, execution, windows = {}) {
  const errors = [];
  if (!policy || typeof policy !== "object") return ["gauntlet policy must be an object"];
  if (policy.stage !== "EXPLORATION") errors.push("gauntlet.stage must be EXPLORATION");
  if (!Number.isFinite(policy.alpha) || policy.alpha <= 0 || policy.alpha >= 1) errors.push("gauntlet.alpha must be between 0 and 1");
  if (!Number.isSafeInteger(policy.declaredLookCount) || policy.declaredLookCount < candidateCount) errors.push("gauntlet.declaredLookCount must be a safe integer covering every candidate look");
  if (!Number.isSafeInteger(policy.purgeCandles) || policy.purgeCandles < 0) errors.push("gauntlet.purgeCandles must be a non-negative safe integer");
  if (!Number.isSafeInteger(policy.embargoCandles) || policy.embargoCandles < 0) errors.push("gauntlet.embargoCandles must be a non-negative safe integer");
  if (!Number.isSafeInteger(policy.untouchedOosCandles) || policy.untouchedOosCandles < 1) errors.push("gauntlet.untouchedOosCandles must reserve at least one final candle");
  const requiredPurge = Math.max(policy.forwardLabelCandles ?? 0, policy.holdingCandles ?? 0);
  const requiredEmbargo = Math.max(policy.featureLookbackCandles ?? 0, policy.forwardLabelCandles ?? 0, policy.holdingCandles ?? 0);
  if (policy.purgeCandles < requiredPurge) errors.push("gauntlet.purgeCandles is shorter than the forward-label/holding horizon");
  if (policy.embargoCandles < requiredEmbargo) errors.push("gauntlet.embargoCandles is shorter than the declared maximum lookback/label/holding horizon");
  for (const key of ["featureLookbackCandles", "forwardLabelCandles", "holdingCandles"]) {
    if (!Number.isSafeInteger(policy[key]) || policy[key] < 0) errors.push(`gauntlet.${key} must be a non-negative safe integer`);
  }
  if (!Number.isSafeInteger(policy.regimeLookbackCandles) || policy.regimeLookbackCandles < 1) errors.push("gauntlet.regimeLookbackCandles must be a positive safe integer");
  if (!Number.isFinite(policy.regimeThreshold) || policy.regimeThreshold <= 0 || policy.regimeThreshold >= 1) errors.push("gauntlet.regimeThreshold must be between 0 and 1");
  if (Number.isSafeInteger(policy.regimeLookbackCandles) && Number.isSafeInteger(windows.testCandles) && policy.regimeLookbackCandles >= windows.testCandles) errors.push("gauntlet.regimeLookbackCandles must be smaller than each test window");
  if (policy.multipleTesting !== "HOLM_PLUS_BLOCK_SIGN_MAX") errors.push("gauntlet.multipleTesting must be HOLM_PLUS_BLOCK_SIGN_MAX");
  const bootstrap = policy.bootstrap ?? {};
  if (!Number.isSafeInteger(bootstrap.replicates) || bootstrap.replicates < 199 || bootstrap.replicates > 100_000) errors.push("gauntlet.bootstrap.replicates must be between 199 and 100000");
  if (!Number.isSafeInteger(bootstrap.blockLength) || bootstrap.blockLength < 1) errors.push("gauntlet.bootstrap.blockLength must be a positive safe integer");
  if (!Number.isSafeInteger(bootstrap.seed) || bootstrap.seed < 0 || bootstrap.seed > 0xffff_ffff) errors.push("gauntlet.bootstrap.seed must be a uint32");
  const costs = execution?.executionCosts ?? {};
  const perSideCostBps = execution?.feeRate * 10_000 + (costs.spreadBps ?? 0) / 2 + (costs.slippageBps ?? 0);
  if (!Number.isFinite(perSideCostBps) || Math.abs(perSideCostBps - 15) > 1e-9) errors.push("Gauntlet execution cost must equal the fixed 15 bps per side");
  return errors;
}

function buildProtectedWindowPlan(candleCount, windows, policy) {
  const availableCount = candleCount - policy.untouchedOosCandles;
  const plan = [];
  for (let index = 0, base = 0; ; index += 1, base += windows.stepCandles) {
    const trainingStartIndex = base;
    const trainingEndIndex = trainingStartIndex + windows.trainingCandles - 1;
    const validationStartIndex = windows.validationCandles > 0
      ? trainingEndIndex + 1 + policy.purgeCandles
      : null;
    const validationEndIndex = validationStartIndex == null
      ? null
      : validationStartIndex + windows.validationCandles - 1;
    const testStartIndex = validationEndIndex == null
      ? trainingEndIndex + 1 + policy.purgeCandles + policy.embargoCandles
      : validationEndIndex + 1 + policy.embargoCandles;
    const testEndIndex = testStartIndex + windows.testCandles - 1;
    if (testEndIndex >= availableCount) break;
    plan.push(Object.freeze({
      index,
      trainingStartIndex,
      trainingEndIndex,
      purgeStartIndex: trainingEndIndex + 1,
      purgeEndIndex: trainingEndIndex + policy.purgeCandles,
      validationStartIndex,
      validationEndIndex,
      embargoStartIndex: validationEndIndex == null ? null : validationEndIndex + 1,
      embargoEndIndex: validationEndIndex == null ? null : validationEndIndex + policy.embargoCandles,
      testStartIndex,
      testEndIndex,
      reservedOosStartIndex: availableCount,
      reservedOosEndIndex: candleCount - 1
    }));
  }
  return plan;
}

function holmCorrection(pValues, familySize = pValues.length, alpha = 0.05) {
  if (!Array.isArray(pValues) || !Number.isSafeInteger(familySize) || familySize < pValues.length || familySize < 1) throw new Error("invalid Holm family");
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) throw new Error("alpha must be between 0 and 1");
  const indexed = pValues.map((pValue, index) => {
    if (!Number.isFinite(pValue) || pValue < 0 || pValue > 1) throw new Error(`pValues[${index}] must be between 0 and 1`);
    return { index, pValue };
  }).sort((a, b) => a.pValue - b.pValue || a.index - b.index);
  let runningMaximum = 0;
  const adjusted = new Array(pValues.length);
  indexed.forEach((entry, rank) => {
    runningMaximum = Math.max(runningMaximum, Math.min(1, (familySize - rank) * entry.pValue));
    adjusted[entry.index] = runningMaximum;
  });
  return adjusted.map((adjustedPValue, index) => ({ pValue: pValues[index], adjustedPValue, significant: adjustedPValue <= alpha }));
}

function seededRandom(seed) {
  let state = seed >>> 0;
  // xorshift32 has an absorbing all-zero state. Keep the documented seed 0
  // deterministic while mapping it to a non-zero stream.
  if (state === 0) state = 0x9e3779b9;
  return () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}

function blockSignRealityCheck(returnMatrix, options = {}) {
  const lookIds = Object.keys(returnMatrix ?? {}).sort();
  if (lookIds.length === 0) throw new Error("reality check requires at least one look");
  const sampleCount = returnMatrix[lookIds[0]].length;
  if (sampleCount === 0 || lookIds.some((id) => !Array.isArray(returnMatrix[id]) || returnMatrix[id].length !== sampleCount || returnMatrix[id].some((value) => !Number.isFinite(value)))) throw new Error("reality-check return series must be finite and paired");
  const replicates = options.replicates ?? 999;
  const blockLength = options.blockLength ?? 1;
  const seed = options.seed ?? 1;
  if (!Number.isSafeInteger(replicates) || replicates < 1 || !Number.isSafeInteger(blockLength) || blockLength < 1 || !Number.isSafeInteger(seed) || seed < 0) throw new Error("invalid reality-check bootstrap settings");
  const means = Object.fromEntries(lookIds.map((id) => [id, returnMatrix[id].reduce((sum, value) => sum + value, 0) / sampleCount]));
  const observedMaximumMean = Math.max(...lookIds.map((id) => means[id]));
  // Test the zero-mean null with a centered wild bootstrap. Sign-flipping raw
  // returns would preserve a positive observed edge in the null distribution and
  // can make the reported tail probability meaningless.
  const centered = Object.fromEntries(lookIds.map((id) => [id, returnMatrix[id].map((value) => value - means[id])]));
  const random = seededRandom(seed);
  let atLeastObserved = 0;
  for (let replicate = 0; replicate < replicates; replicate += 1) {
    const signs = new Array(sampleCount);
    for (let start = 0; start < sampleCount; start += blockLength) {
      const sign = random() < 0.5 ? -1 : 1;
      for (let index = start; index < Math.min(sampleCount, start + blockLength); index += 1) signs[index] = sign;
    }
    let maximumMean = Number.NEGATIVE_INFINITY;
    for (const id of lookIds) {
      let sum = 0;
      for (let index = 0; index < sampleCount; index += 1) sum += centered[id][index] * signs[index];
      maximumMean = Math.max(maximumMean, sum / sampleCount);
    }
    if (maximumMean >= observedMaximumMean - Number.EPSILON) atLeastObserved += 1;
  }
  return { pValue: (atLeastObserved + 1) / (replicates + 1), observedMaximumMean, lookCount: lookIds.length, sampleCount, method: "CENTERED_BLOCK_SIGN_MAX", seed, blockLength, replicates };
}

function compoundReturn(returns) {
  return returns.reduce((product, value) => product * (1 + value), 1) - 1;
}

function maximumDrawdown(returns, initialCapital = 1) {
  if (!Number.isFinite(initialCapital) || initialCapital <= 0 || returns.some((value) => !Number.isFinite(value) || value < -1)) throw new Error("invalid return series or initial capital");
  let equity = initialCapital;
  let peak = equity;
  let drawdown = 0;
  for (const value of returns) {
    equity *= 1 + value;
    peak = Math.max(peak, equity);
    if (peak > 0) drawdown = Math.max(drawdown, (peak - equity) / peak);
  }
  return drawdown;
}

function pairedReturnMetrics(returns, baselineReturns, initialCapital = 1) {
  if (!Array.isArray(returns) || returns.length === 0 || returns.some((value) => !Number.isFinite(value) || value < -1)) throw new Error("returns must be a non-empty finite array");
  if (!Array.isArray(baselineReturns) || baselineReturns.length !== returns.length || baselineReturns.some((value) => !Number.isFinite(value) || value < -1)) throw new Error("baselineReturns must be finite and paired with returns");
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.length > 1 ? returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1) : 0;
  const downside = returns.filter((value) => value < 0);
  const downsideDeviation = downside.length ? Math.sqrt(downside.reduce((sum, value) => sum + value ** 2, 0) / downside.length) : 0;
  const gains = returns.filter((value) => value > 0).reduce((sum, value) => sum + value, 0);
  const losses = returns.filter((value) => value < 0).reduce((sum, value) => sum - value, 0);
  const compoundedNetReturn = compoundReturn(returns);
  return {
    compoundedNetReturn,
    compoundedBaselineReturn: compoundReturn(baselineReturns),
    netExcessReturn: compoundedNetReturn - compoundReturn(baselineReturns),
    maxDrawdown: maximumDrawdown(returns, initialCapital),
    sharpePerFold: variance > 0 ? mean / Math.sqrt(variance) : null,
    sortinoPerFold: downsideDeviation > 0 ? mean / downsideDeviation : null,
    profitFactorByFold: losses > 0 ? gains / losses : gains > 0 ? null : 0,
    expectancyPerFold: mean,
    profitableFoldRatio: returns.filter((value) => value > 0).length / returns.length,
    observationCount: returns.length
  };
}

function bootstrapMeanInterval(values, options = {}) {
  if (!Array.isArray(values) || values.length === 0 || values.some((value) => !Number.isFinite(value))) throw new Error("bootstrap values must be a non-empty finite array");
  const replicates = options.replicates ?? 999;
  const seed = options.seed ?? 1;
  if (!Number.isSafeInteger(replicates) || replicates < 199 || !Number.isSafeInteger(seed) || seed < 0) throw new Error("invalid confidence interval bootstrap settings");
  const random = seededRandom(seed);
  const means = new Array(replicates);
  for (let replicate = 0; replicate < replicates; replicate += 1) {
    let total = 0;
    for (let index = 0; index < values.length; index += 1) total += values[Math.floor(random() * values.length)];
    means[replicate] = total / values.length;
  }
  means.sort((a, b) => a - b);
  const at = (probability) => means[Math.min(means.length - 1, Math.floor(probability * means.length))];
  return { confidenceLevel: 0.95, lower: at(0.025), upper: at(0.975), method: "PERCENTILE_BOOTSTRAP", seed, replicates, sampleCount: values.length };
}

function classifyRegime(points, lookbackCandles, threshold) {
  if (!Array.isArray(points) || !Number.isSafeInteger(lookbackCandles) || lookbackCandles < 1 || points.length < lookbackCandles + 1 || !Number.isFinite(threshold) || threshold <= 0) throw new Error("insufficient points or invalid fixed regime rule");
  const endPrice = points.at(-1).close;
  const startPrice = points[points.length - 1 - lookbackCandles].close;
  if (!Number.isFinite(startPrice) || !Number.isFinite(endPrice) || startPrice <= 0 || endPrice <= 0) throw new Error("regime prices must be positive and finite");
  const change = endPrice / startPrice - 1;
  return { label: change > threshold ? "UP" : change < -threshold ? "DOWN" : "SIDEWAYS", change, lookbackCandles, threshold };
}

function resolveSameBarStopTarget(bar, side, stopPrice, targetPrice) {
  if (!bar || ![bar.open, bar.high, bar.low, bar.close, stopPrice, targetPrice].every(Number.isFinite) || !["LONG", "SHORT"].includes(side) || [bar.open, bar.high, bar.low, bar.close, stopPrice, targetPrice].some((value) => value <= 0) || (side === "LONG" ? stopPrice >= targetPrice : stopPrice <= targetPrice) || bar.low > bar.high || bar.open < bar.low || bar.open > bar.high || bar.close < bar.low || bar.close > bar.high) throw new Error("invalid same-bar stop/target input");
  const gapThroughStop = side === "LONG" ? bar.open <= stopPrice : bar.open >= stopPrice;
  const stopTouched = side === "LONG" ? bar.low <= stopPrice : bar.high >= stopPrice;
  const targetTouched = side === "LONG" ? bar.high >= targetPrice : bar.low <= targetPrice;
  if (stopTouched) return { outcome: "STOP", price: gapThroughStop ? bar.open : stopPrice, adverseTieBreak: stopTouched && targetTouched, gapThroughStop };
  if (targetTouched) return { outcome: "TARGET", price: targetPrice, adverseTieBreak: false, gapThroughStop: false };
  return { outcome: "NONE", price: null, adverseTieBreak: false, gapThroughStop: false };
}

function createLedgerRecord(payload, previousRecord = null) {
  if (payload == null || typeof payload !== "object" || Array.isArray(payload)) throw new Error("ledger payload must be an object");
  const sequence = previousRecord ? previousRecord.sequence + 1 : 1;
  const previousHash = previousRecord ? previousRecord.hash : "0".repeat(64);
  const body = { schemaVersion: 1, sequence, previousHash, payload: JSON.parse(JSON.stringify(payload)) };
  const record = { ...body, hash: canonicalHash(body) };
  const freezeDeep = (value) => {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
      for (const child of Object.values(value)) freezeDeep(child);
      Object.freeze(value);
    }
    return value;
  };
  return freezeDeep(record);
}

function verifyLedgerRecords(records) {
  const errors = [];
  let previousHash = "0".repeat(64);
  records.forEach((record, index) => {
    if (record?.schemaVersion !== 1 || record.sequence !== index + 1) errors.push(`record ${index + 1}: sequence/schema mismatch`);
    if (record?.previousHash !== previousHash) errors.push(`record ${index + 1}: previous hash mismatch`);
    const { hash, ...body } = record ?? {};
    if (typeof hash !== "string" || canonicalHash(body) !== hash) errors.push(`record ${index + 1}: content hash mismatch`);
    previousHash = record?.hash ?? "";
  });
  return { status: errors.length === 0 ? "PASS" : "FAIL", count: records.length, tailHash: previousHash, errors };
}

function appendLedgerRecord(records, payload) {
  const verified = verifyLedgerRecords(records);
  if (verified.status !== "PASS") throw new Error("refusing to append to an invalid ledger");
  return [...records, createLedgerRecord(payload, records.at(-1) ?? null)];
}

module.exports = {
  validateGauntletPolicy,
  buildProtectedWindowPlan,
  holmCorrection,
  blockSignRealityCheck,
  compoundReturn,
  maximumDrawdown,
  pairedReturnMetrics,
  bootstrapMeanInterval,
  classifyRegime,
  resolveSameBarStopTarget,
  createLedgerRecord,
  verifyLedgerRecords,
  appendLedgerRecord,
  appendLedgerFileSync,
  verifyLedgerFileSync
};
