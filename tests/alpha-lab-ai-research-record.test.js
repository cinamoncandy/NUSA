"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const registry = require("../scripts/alpha-lab/registry.js");
const { validateAiResearchRecord } = require("../scripts/alpha-lab/ai-research-record.js");

const SUPPORTS_NOFOLLOW = Number.isSafeInteger(fs.constants.O_NOFOLLOW) && fs.constants.O_NOFOLLOW !== 0;
const RECORDED_AT = "2026-12-07T09:00:00.000Z";
const SHA256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

function writeCanonical(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${registry.canonicalJson(value)}\n`, { mode: 0o600 });
}

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-ai-research-record-"));
  const registryPath = path.join(directory, "registry", "events.jsonl");
  const checkpointPath = path.join(directory, "registry", "anchor.json");
  const hypothesisPath = path.join(directory, "hypothesis.json");
  const programmePath = path.join(directory, "programme.json");
  const empty = Buffer.alloc(0);
  fs.mkdirSync(path.dirname(registryPath), { recursive: true });
  fs.writeFileSync(registryPath, empty, { mode: 0o600 });
  writeCanonical(checkpointPath, { schemaVersion: 1, registrySha256: SHA256(empty), registrySequence: 0, tailRowSha256: "0".repeat(64) });
  writeCanonical(programmePath, { schemaVersion: 1, annualAlpha: 0.05 });

  const firstLookDate = "2026-12-08";
  writeCanonical(hypothesisPath, {
    schemaVersion: 1,
    id: "market-state-test-1",
    shortNameKo: "합성 AI 판단 기록 시험",
    kContribution: 1,
    alphaSpent: 0.01,
    hold: 5,
    universe: ["KRW-BTC"],
    signal: { kind: "momentum", lookbackDays: 3 },
    looks: [{ id: "L1", date: firstLookDate }],
  });

  registry.registerHypothesis(registryPath, hypothesisPath, {
    checkpointPath,
    programmePath,
    now: () => new Date(RECORDED_AT),
  });

  return { directory, registryPath, checkpointPath, hypothesisPath, programmePath };
}

function record(overrides = {}) {
  return {
    schemaVersion: 1,
    hypothesisId: "market-state-test-1",
    modelId: "research-assistant",
    modelVersion: "2026-12",
    market: "KRW-BTC",
    observedAt: RECORDED_AT,
    regime: "trend-up",
    direction: "up",
    setupQuality: "unrated",
    directionConfidence: 73,
    predictionHorizon: "5m",
    evidenceRefs: ["synthetic:quotes", "synthetic:candles"],
    inputHash: SHA256("synthetic-input"),
    promptVersion: "prompt-v1",
    invalidationReason: null,
    aiAuthority: "ZERO_AUTHORITY",
    ...overrides,
  };
}

function appendOptions(f) {
  return { checkpointPath: f.checkpointPath };
}

function freezeRegistryClock(t, iso = RECORDED_AT) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(iso) });
}

test("AI judgment schema is strict, preserves raw confidence, and never creates a probability field", () => {
  const validated = validateAiResearchRecord(record());
  assert.equal(validated.status, "VALID");
  assert.equal(validated.record.directionConfidence, 73);
  assert.equal(Object.hasOwn(validated.record, "probability"), false);
  assert.deepEqual(validated.record.evidenceRefs, ["synthetic:candles", "synthetic:quotes"]);
  assert.equal(Object.isFrozen(validated.record), true);

  const nonProbabilityScale = validateAiResearchRecord(record({ directionConfidence: 73.5 }));
  assert.equal(nonProbabilityScale.status, "VALID", "the raw confidence value is not thresholded or calibrated here");

  const unknownProbability = validateAiResearchRecord(record({ probability: 0.73 }));
  assert.equal(unknownProbability.status, "INVALID");
  assert.ok(unknownProbability.reasonCodes.includes("RECORD_KEYS_INVALID"));
});

test("input access failures return INVALID instead of escaping the schema boundary", () => {
  const hostileProxy = new Proxy({}, {
    getPrototypeOf() { throw new Error("synthetic proxy trap"); },
  });
  const accessorRecord = record();
  Object.defineProperty(accessorRecord, "modelId", {
    enumerable: true,
    get() { throw new Error("synthetic getter"); },
  });

  for (const input of [hostileProxy, accessorRecord]) {
    const result = validateAiResearchRecord(input);
    assert.equal(result.status, "INVALID");
    assert.deepEqual(result.reasonCodes, ["RECORD_ACCESS_INVALID"]);
  }
});

test("invalid schema and authority return INVALID and do not append to the synthetic registry", { skip: SUPPORTS_NOFOLLOW ? false : "requires O_NOFOLLOW for authoritative registry writes" }, () => {
  const f = fixture();
  try {
    const before = fs.readFileSync(f.registryPath);
    const result = registry.recordAiResearchJudgment(f.registryPath, record({ aiAuthority: "PAPER_ONLY" }), appendOptions(f));
    assert.equal(result.status, "INVALID");
    assert.ok(result.reasonCodes.includes("AI_AUTHORITY_INVALID"));
    assert.deepEqual(fs.readFileSync(f.registryPath), before);
  } finally {
    fs.rmSync(f.directory, { recursive: true, force: true });
  }
});

test("recorded AI judgment is an append-only hash-chain event bound to a registered hypothesis", { skip: SUPPORTS_NOFOLLOW ? false : "requires O_NOFOLLOW for authoritative registry writes" }, (t) => {
  freezeRegistryClock(t);
  const f = fixture();
  try {
    const result = registry.recordAiResearchJudgment(f.registryPath, record(), appendOptions(f));
    assert.equal(result.status, "RECORDED");
    assert.equal(result.row.rowType, "AI_JUDGMENT");
    assert.equal(result.row.payload.directionConfidence, 73);
    assert.equal(Object.hasOwn(result.row.payload, "probability"), false);
    const state = registry.readRegistry(f.registryPath, f.checkpointPath);
    assert.equal(state.rows.length, 2);
    assert.equal(state.aiJudgmentIdentities.size, 1);
    assert.equal(registry.projectRegistry(state)[0].state, "REGISTERED", "AI judgments do not become a registry verdict or promotion claim");
    assert.deepEqual(registry.verifyRegistry(f.registryPath, f.checkpointPath), { valid: true, rows: 2, hypotheses: 1 });
  } finally {
    fs.rmSync(f.directory, { recursive: true, force: true });
  }
});

test("the same model, prompt, input and observation cannot be re-recorded with a changed judgment", { skip: SUPPORTS_NOFOLLOW ? false : "requires O_NOFOLLOW for authoritative registry writes" }, (t) => {
  freezeRegistryClock(t);
  const f = fixture();
  try {
    assert.equal(registry.recordAiResearchJudgment(f.registryPath, record(), appendOptions(f)).status, "RECORDED");
    assert.throws(
      () => registry.recordAiResearchJudgment(
        f.registryPath,
        record({ observedAt: "2026-12-06T09:00:00.000Z" }),
        { checkpointPath: f.checkpointPath, now: () => new Date("2026-12-07T10:00:00.000Z") },
      ),
      /AI_JUDGMENT_DUPLICATE/,
      "retrying an identical input at a later registry time must remain idempotent",
    );
    assert.throws(
      () => registry.recordAiResearchJudgment(f.registryPath, record({ direction: "down", directionConfidence: 11 }), appendOptions(f)),
      /AI_JUDGMENT_IDENTITY_CONFLICT/,
    );
    assert.equal(registry.readRegistry(f.registryPath, f.checkpointPath).rows.length, 2, "conflicting retries must not append");
  } finally {
    fs.rmSync(f.directory, { recursive: true, force: true });
  }
});

test("registry time replaces caller observation time and unregistered hypotheses fail closed", { skip: SUPPORTS_NOFOLLOW ? false : "requires O_NOFOLLOW for authoritative registry writes" }, (t) => {
  freezeRegistryClock(t);
  const f = fixture();
  try {
    const recorded = registry.recordAiResearchJudgment(
      f.registryPath,
      record({ observedAt: "2026-12-06T09:00:00.000Z" }),
      { checkpointPath: f.checkpointPath, now: () => new Date("2026-12-06T09:00:00.000Z") },
    );
    assert.equal(recorded.status, "RECORDED");
    assert.equal(recorded.row.payload.observedAt, RECORDED_AT, "the registry clock is authoritative for the stored timestamp");
    const unregistered = registry.recordAiResearchJudgment(f.registryPath, record({ hypothesisId: "unknown-hypothesis" }), appendOptions(f));
    assert.equal(unregistered.status, "INVALID");
    assert.ok(unregistered.reasonCodes.includes("HYPOTHESIS_NOT_REGISTERED"));
    assert.equal(registry.readRegistry(f.registryPath, f.checkpointPath).rows.length, 2);
  } finally {
    fs.rmSync(f.directory, { recursive: true, force: true });
  }
});

test("AI judgment is rejected on and after the first evaluable UTC date, before any verdict exists", { skip: SUPPORTS_NOFOLLOW ? false : "requires O_NOFOLLOW for authoritative registry writes" }, (t) => {
  freezeRegistryClock(t, "2026-12-08T00:00:00.000Z");
  const f = fixture();
  try {
    const atBoundary = registry.recordAiResearchJudgment(
      f.registryPath,
      record({ observedAt: "2026-12-08T00:00:00.000Z" }),
      { checkpointPath: f.checkpointPath, now: () => new Date("2026-12-07T09:00:00.000Z") },
    );
    assert.equal(atBoundary.status, "INVALID");
    assert.ok(atBoundary.reasonCodes.includes("EVALUATION_ALREADY_STARTED"));
    t.mock.timers.setTime(Date.parse("2026-12-09T00:00:00.000Z"));
    const afterBoundary = registry.recordAiResearchJudgment(
      f.registryPath,
      record({ observedAt: "2026-12-09T00:00:00.000Z" }),
      { checkpointPath: f.checkpointPath, now: () => new Date("2026-12-07T09:00:00.000Z") },
    );
    assert.equal(afterBoundary.status, "INVALID");
    assert.ok(afterBoundary.reasonCodes.includes("EVALUATION_ALREADY_STARTED"));
    assert.equal(registry.readRegistry(f.registryPath, f.checkpointPath).rows.length, 1, "no post-start judgment may append without a verdict row");
  } finally {
    fs.rmSync(f.directory, { recursive: true, force: true });
  }
});

test("registry reader rejects a hash-consistent legacy AI judgment written after evaluation began", { skip: SUPPORTS_NOFOLLOW ? false : "requires O_NOFOLLOW for authoritative registry writes" }, () => {
  const f = fixture();
  try {
    const registeredRow = JSON.parse(fs.readFileSync(f.registryPath, "utf8").trim());
    const payload = validateAiResearchRecord(record({ observedAt: "2026-12-08T00:00:00.000Z" })).record;
    const identity = registry.canonicalJson({
      hypothesisId: payload.hypothesisId,
      modelId: payload.modelId,
      modelVersion: payload.modelVersion,
      observedAt: payload.observedAt,
      promptVersion: payload.promptVersion,
      inputHash: payload.inputHash,
    });
    const body = {
      schemaVersion: 1,
      sequence: 2,
      rowType: "AI_JUDGMENT",
      id: `ai-${SHA256(identity)}`,
      recordedAtUtc: "2026-12-08T00:00:00.000Z",
      previousRowSha256: registeredRow.rowSha256,
      payload,
    };
    const row = { ...body, rowSha256: SHA256(registry.canonicalJson(body)) };
    const bytes = Buffer.from(`${registry.canonicalJson(registeredRow)}\n${registry.canonicalJson(row)}\n`, "utf8");
    fs.writeFileSync(f.registryPath, bytes, { mode: 0o600 });
    writeCanonical(f.checkpointPath, {
      schemaVersion: 1,
      registrySha256: SHA256(bytes),
      registrySequence: 2,
      tailRowSha256: row.rowSha256,
    });

    assert.throws(() => registry.readRegistry(f.registryPath, f.checkpointPath), /AI_JUDGMENT_AFTER_EVALUATION_START/);
  } finally {
    fs.rmSync(f.directory, { recursive: true, force: true });
  }
});

test("an AI judgment cannot be added after the hypothesis has a recorded outcome", { skip: SUPPORTS_NOFOLLOW ? false : "requires O_NOFOLLOW for authoritative registry writes" }, (t) => {
  freezeRegistryClock(t, "2026-12-08T12:00:00.000Z");
  const f = fixture();
  try {
    const resultPath = path.join(f.directory, "result.json");
    writeCanonical(resultPath, {
      schemaVersion: 1,
      id: "market-state-test-1",
      look: "L1",
      resultCode: "PASS",
      evaluatedAtUtc: "2026-12-08T00:00:00.000Z",
    });
    registry.recordVerdict(f.registryPath, "market-state-test-1", "L1", resultPath, {
      checkpointPath: f.checkpointPath,
      now: () => new Date("2026-12-08T12:00:00.000Z"),
    });

    const afterOutcome = registry.recordAiResearchJudgment(
      f.registryPath,
      record({ observedAt: "2026-12-08T12:00:00.000Z" }),
      { checkpointPath: f.checkpointPath, now: () => new Date("2026-12-08T12:00:00.000Z") },
    );
    assert.equal(afterOutcome.status, "INVALID");
    assert.ok(afterOutcome.reasonCodes.includes("OUTCOME_ALREADY_RECORDED"));
    assert.equal(registry.readRegistry(f.registryPath, f.checkpointPath).rows.length, 2);
  } finally {
    fs.rmSync(f.directory, { recursive: true, force: true });
  }
});

test("registry chain tampering in an AI judgment is detected", { skip: SUPPORTS_NOFOLLOW ? false : "requires O_NOFOLLOW for authoritative registry writes" }, (t) => {
  freezeRegistryClock(t);
  const f = fixture();
  try {
    registry.recordAiResearchJudgment(f.registryPath, record(), appendOptions(f));
    const rows = fs.readFileSync(f.registryPath, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
    rows[1].previousRowSha256 = "0".repeat(64);
    fs.writeFileSync(f.registryPath, `${rows.map((row) => registry.canonicalJson(row)).join("\n")}\n`, { mode: 0o600 });
    assert.throws(() => registry.readRegistry(f.registryPath, f.checkpointPath), /REGISTRY_CHAIN_LINK_INVALID/);
  } finally {
    fs.rmSync(f.directory, { recursive: true, force: true });
  }
});
