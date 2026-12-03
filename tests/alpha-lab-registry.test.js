"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  canonicalJson,
  projectRegistry,
  readRegistry,
  registerHypothesis: registerWithBudget,
  retireHypothesis,
  recordVerdict,
  runCli,
  validateHypothesis,
  verifyRegistry,
} = require("../scripts/alpha-lab/registry.js");

function registerHypothesis(registry, hypothesisFile, options = {}) {
  const programmePath = options.programmePath || path.join(path.dirname(path.dirname(registry)), "programme.json");
  return registerWithBudget(registry, hypothesisFile, { ...options, programmePath });
}

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-alpha-registry-"));
  const registry = path.join(directory, "registry", "events.jsonl");
  const hypothesisFile = path.join(directory, "hypothesis.json");
  const resultFile = path.join(directory, "result.json");
  const spec = {
    schemaVersion: 1,
    id: "momentum-test-001",
    shortNameKo: "모멘텀 시험",
    kContribution: 1,
    alphaSpent: 0.0125,
    hold: 20,
    universe: ["KRW-BTC", "KRW-ETH"],
    signal: { kind: "momentum", lookbackDays: 28 },
    looks: [
      { id: "L30", date: "2026-12-29" },
      { id: "L60", date: "2027-01-28" },
    ],
  };
  writeCanonical(hypothesisFile, spec);
  writeCanonical(path.join(directory, "programme.json"), { schemaVersion: 1, annualAlpha: 0.9 });
  return { directory, registry, hypothesisFile, resultFile, spec };
}

function writeCanonical(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${canonicalJson(value)}\n`);
}

function now(iso = "2026-11-28T12:00:00.000Z") {
  return () => new Date(iso);
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function replaceRegisteredSignalAndReseal(registry, spec, signal) {
  const rows = fs.readFileSync(registry, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  const row = rows[0];
  const changedSpec = { ...spec, signal };
  row.payload.signal = signal;
  row.payload.hypothesisSha256 = sha256(Buffer.from(`${canonicalJson(changedSpec)}\n`, "utf8"));
  delete row.rowSha256;
  row.rowSha256 = sha256(Buffer.from(canonicalJson(row), "utf8"));
  fs.writeFileSync(registry, `${rows.map((entry) => canonicalJson(entry)).join("\n")}\n`);
}

test("empty registry verifies without creating a hypothesis", () => {
  const { registry } = fixture();
  assert.deepEqual(verifyRegistry(registry), { valid: true, rows: 0, hypotheses: 0 });
  assert.equal(fs.existsSync(registry), false);
});

test("registration freezes canonical input, records required fields, and starts no earlier than next UTC day", () => {
  const f = fixture();
  const bytes = fs.readFileSync(f.hypothesisFile);
  const row = registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  assert.equal(row.rowType, "REGISTERED");
  assert.equal(row.id, f.spec.id);
  assert.equal(row.payload.hypothesisSha256, sha256(bytes));
  assert.equal(row.payload.kContribution, 1);
  assert.equal(row.payload.alphaSpent, 0.0125);
  assert.equal(row.payload.hold, 20);
  assert.deepEqual(row.payload.universe, ["KRW-BTC", "KRW-ETH"]);
  assert.equal(row.payload.firstEvaluableDate, "2026-11-29");
  assert.match(row.rowSha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(verifyRegistry(f.registry), { valid: true, rows: 1, hypotheses: 1 });
});

test("every CLI append prints its new row hash for external anchoring", () => {
  const f = fixture();
  const output = [];
  const errors = [];
  const io = { stdout: { write: (value) => output.push(value) }, stderr: { write: (value) => errors.push(value) } };
  const append = (args, at) => {
    output.length = 0;
    const status = runCli(args, io, {
      registryPath: f.registry,
      programmePath: path.join(f.directory, "programme.json"),
      now: now(at),
    });
    assert.equal(status, 0, errors.join(""));
    const row = JSON.parse(output.join(""));
    assert.match(row.rowSha256, /^[a-f0-9]{64}$/);
    return row;
  };

  assert.equal(append(["register", f.hypothesisFile], "2026-11-28T12:00:00.000Z").rowType, "REGISTERED");
  writeCanonical(f.resultFile, { schemaVersion: 1, id: f.spec.id, look: "L30", resultCode: "PASS", evaluatedAtUtc: "2026-12-29T00:00:00.000Z" });
  assert.equal(append(["verdict", f.spec.id, "L30", f.resultFile], "2026-12-29T00:00:00.000Z").rowType, "VERDICT");
  assert.equal(append(["retire", f.spec.id, "done"], "2026-12-29T00:00:00.000Z").rowType, "RETIRED");
});

test("a regressed clock cannot append a registration or retirement before the last registry event", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  const before = fs.readFileSync(f.registry);
  const other = path.join(f.directory, "other.json");
  writeCanonical(other, { ...f.spec, id: "other-rule", signal: { kind: "momentum", lookbackDays: 29 } });
  assert.throws(() => registerHypothesis(f.registry, other, { now: now("2026-11-28T11:59:59.999Z") }), /REGISTRY_TIMESTAMP_REGRESSED/);
  assert.throws(() => retireHypothesis(f.registry, f.spec.id, "finished", { now: now("2026-11-28T11:59:59.999Z") }), /REGISTRY_TIMESTAMP_REGRESSED/);
  assert.deepEqual(fs.readFileSync(f.registry), before);
  assert.doesNotThrow(() => retireHypothesis(f.registry, f.spec.id, "finished", { now: now() }));
});

test("registry replay rejects a regressed event timestamp even when the row is rehashed", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  retireHypothesis(f.registry, f.spec.id, "finished", { now: now("2026-11-28T12:00:01.000Z") });
  const rows = fs.readFileSync(f.registry, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  rows[1].recordedAtUtc = "2026-11-28T11:59:59.999Z";
  delete rows[1].rowSha256;
  rows[1].rowSha256 = sha256(Buffer.from(canonicalJson(rows[1]), "utf8"));
  fs.writeFileSync(f.registry, `${rows.map(canonicalJson).join("\n")}\n`);
  assert.throws(() => verifyRegistry(f.registry), /REGISTRY_TIMESTAMP_REGRESSED/);
});

test("registry rejects a registered hypothesis hash that does not match its frozen contents", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });

  const row = JSON.parse(fs.readFileSync(f.registry, "utf8"));
  row.payload.hypothesisSha256 = "a".repeat(64);
  delete row.rowSha256;
  row.rowSha256 = sha256(Buffer.from(canonicalJson(row), "utf8"));
  fs.writeFileSync(f.registry, `${canonicalJson(row)}\n`);

  assert.throws(() => verifyRegistry(f.registry), /HYPOTHESIS_HASH_MISMATCH/);
});

test("registration rejects a look before first evaluable date", () => {
  const f = fixture();
  f.spec.looks[0].date = "2026-11-28";
  writeCanonical(f.hypothesisFile, f.spec);
  assert.throws(() => registerHypothesis(f.registry, f.hypothesisFile, { now: now("2026-11-28T23:59:59.000Z") }), /HYPOTHESIS_LOOK_BEFORE_FIRST_EVALUABLE/);
  assert.equal(fs.existsSync(f.registry), false);
});

test("re-registering the same scientific rule is refused across ids and registry metadata", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  const changedSameId = { ...f.spec, shortNameKo: "바뀐 이름" };
  writeCanonical(f.hypothesisFile, changedSameId);
  assert.throws(() => registerHypothesis(f.registry, f.hypothesisFile, { now: now() }), /HYPOTHESIS_ID_DUPLICATE/);
  const second = path.join(f.directory, "second.json");
  const secondSpec = {
    ...f.spec,
    id: "another-id",
    shortNameKo: "다른 표시 이름",
    kContribution: 2,
    alphaSpent: 0.01,
    looks: [
      { id: "L30-again", date: "2027-12-29" },
      { id: "L60-again", date: "2028-01-28" },
    ],
  };
  writeCanonical(second, secondSpec);
  assert.throws(
    () => registerHypothesis(f.registry, second, { now: now() }),
    /HYPOTHESIS_SEMANTIC_DUPLICATE/,
  );
  assert.equal(verifyRegistry(f.registry).rows, 1);

  const genuinelyDifferent = { ...secondSpec, id: "different-rule", signal: { kind: "momentum", lookbackDays: 29 } };
  writeCanonical(second, genuinelyDifferent);
  assert.doesNotThrow(() => registerHypothesis(f.registry, second, { now: now() }));
  assert.equal(verifyRegistry(f.registry).rows, 2);
});

test("momentum signal cannot add ignored fields to bypass duplicate registration", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  const before = fs.readFileSync(f.registry);
  writeCanonical(f.hypothesisFile, {
    ...f.spec,
    id: "renamed-momentum",
    signal: { kind: "momentum", lookbackDays: 28, note: "same rule" },
  });
  assert.throws(() => registerHypothesis(f.registry, f.hypothesisFile, { now: now() }), /HYPOTHESIS_MOMENTUM_SIGNAL_INVALID/);
  assert.deepEqual(fs.readFileSync(f.registry), before);
});

test("momentum signal matches the recorder's exact shape and supported lookback range", () => {
  const { spec } = fixture();
  for (const lookbackDays of [1, 3650]) {
    assert.doesNotThrow(() => validateHypothesis({ ...spec, signal: { kind: "momentum", lookbackDays } }));
  }
  for (const signal of [
    { kind: "momentum" },
    { kind: "momentum", lookbackDays: 0 },
    { kind: "momentum", lookbackDays: 3651 },
    { kind: "momentum", lookbackDays: 1.5 },
    { kind: "momentum", lookbackDays: "28" },
    { kind: "momentum", lookbackDays: 28, description: "ignored" },
  ]) {
    assert.throws(() => validateHypothesis({ ...spec, signal }), /HYPOTHESIS_MOMENTUM_SIGNAL_INVALID/);
  }
});

test("verdict before the declared look date is refused before opening its result file", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  assert.throws(() => recordVerdict(f.registry, f.spec.id, "L30", path.join(f.directory, "missing.json"), { now: now() }), /VERDICT_BEFORE_LOOK_DATE/);
  assert.equal(verifyRegistry(f.registry).rows, 1);
});

test("a later look cannot skip an unresolved earlier declared look", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  writeCanonical(f.resultFile, {
    schemaVersion: 1,
    id: f.spec.id,
    look: "L60",
    resultCode: "PASS",
    evaluatedAtUtc: "2027-01-28T00:00:00.000Z",
  });

  assert.throws(
    () => recordVerdict(f.registry, f.spec.id, "L60", f.resultFile, { now: now("2027-01-28T00:00:00.000Z") }),
    /VERDICT_LOOK_OUT_OF_ORDER/,
  );
  assert.equal(verifyRegistry(f.registry).rows, 1);
});

test("registry verification rejects an out-of-order look even with a valid row hash", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  writeCanonical(f.resultFile, { schemaVersion: 1, id: f.spec.id, look: "L30", resultCode: "NO_INFORMATION_YET", evaluatedAtUtc: "2026-12-29T00:00:00.000Z" });
  recordVerdict(f.registry, f.spec.id, "L30", f.resultFile, { now: now("2026-12-29T00:00:00.000Z") });
  const rows = fs.readFileSync(f.registry, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  const row = rows[1];
  row.recordedAtUtc = "2027-01-28T00:00:00.000Z";
  row.payload.look = "L60";
  row.payload.lookDate = "2027-01-28";
  row.payload.evidenceEvaluatedAtUtc = "2027-01-28T00:00:00.000Z";
  delete row.rowSha256;
  row.rowSha256 = sha256(Buffer.from(canonicalJson(row), "utf8"));
  fs.writeFileSync(f.registry, `${rows.map((entry) => canonicalJson(entry)).join("\n")}\n`);
  assert.throws(() => verifyRegistry(f.registry), /VERDICT_LOOK_OUT_OF_ORDER/);
});

test("verdict must bind id and declared look and records only a hash of the result file", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  const result = { schemaVersion: 1, id: f.spec.id, look: "L30", resultCode: "NO_INFORMATION_YET", evaluatedAtUtc: "2026-12-29T00:00:00.000Z", note: "synthetic fixture" };
  writeCanonical(f.resultFile, result);
  const evidenceHash = sha256(fs.readFileSync(f.resultFile));
  const row = recordVerdict(f.registry, f.spec.id, "L30", f.resultFile, { now: now("2026-12-29T00:00:00.000Z") });
  assert.equal(row.rowType, "VERDICT");
  assert.equal(row.payload.lookDate, "2026-12-29");
  assert.equal(row.payload.resultCode, "NO_INFORMATION_YET");
  assert.equal(row.payload.evidenceSha256, evidenceHash);
  assert.equal("note" in row.payload, false);
  assert.throws(() => recordVerdict(f.registry, f.spec.id, "L30", f.resultFile, { now: now("2026-12-29T00:00:00.000Z") }), /VERDICT_LOOK_DUPLICATE/);
});

test("a recorded PASS is explicitly marked unverified by the registry", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  let item = projectRegistry(readRegistry(f.registry))[0];
  assert.equal(item.lastVerdictCode, null);
  assert.equal(item.verdictVerification, null);
  writeCanonical(f.resultFile, { schemaVersion: 1, id: f.spec.id, look: "L30", resultCode: "PASS", evaluatedAtUtc: "2026-12-29T00:00:00.000Z" });
  recordVerdict(f.registry, f.spec.id, "L30", f.resultFile, { now: now("2026-12-29T00:00:00.000Z") });
  item = projectRegistry(readRegistry(f.registry))[0];
  assert.equal(item.state, "CLAIMED_PASS");
  assert.equal(item.lastVerdictCode, "CLAIMED_PASS");
  assert.equal(item.verdictVerification, "NOT_VERIFIED_BY_REGISTRY");
  retireHypothesis(f.registry, f.spec.id, "finished", { now: now("2026-12-29T00:00:00.000Z") });
  item = projectRegistry(readRegistry(f.registry))[0];
  assert.equal(item.state, "RETIRED");
  assert.equal(item.verdictVerification, "NOT_VERIFIED_BY_REGISTRY");
});

test("invalid result codes, unknown looks, and cross-hypothesis result reuse are refused", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  writeCanonical(f.resultFile, { schemaVersion: 1, id: f.spec.id, look: "L60", resultCode: "PASS", evaluatedAtUtc: "2027-01-28T01:00:00.000Z" });
  assert.throws(() => recordVerdict(f.registry, f.spec.id, "L30", f.resultFile, { now: now("2026-12-29T00:00:00.000Z") }), /RESULT_FILE_BINDING_INVALID/);
  assert.throws(() => recordVerdict(f.registry, f.spec.id, "missing", f.resultFile, { now: now("2026-12-29T00:00:00.000Z") }), /VERDICT_LOOK_UNKNOWN/);
  writeCanonical(f.resultFile, { schemaVersion: 1, id: f.spec.id, look: "L30", resultCode: "MAYBE", evaluatedAtUtc: "2026-12-29T00:00:00.000Z" });
  assert.throws(() => recordVerdict(f.registry, f.spec.id, "L30", f.resultFile, { now: now("2026-12-29T00:00:00.000Z") }), /RESULT_FILE_BINDING_INVALID/);
});

test("terminal outcomes prevent later verdicts; nonterminal no-information can continue at the next look", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  writeCanonical(f.resultFile, { schemaVersion: 1, id: f.spec.id, look: "L30", resultCode: "FAIL_EARLY", evaluatedAtUtc: "2026-12-29T00:00:00.000Z" });
  recordVerdict(f.registry, f.spec.id, "L30", f.resultFile, { now: now("2026-12-29T00:00:00.000Z") });
  writeCanonical(f.resultFile, { schemaVersion: 1, id: f.spec.id, look: "L60", resultCode: "PASS", evaluatedAtUtc: "2027-01-28T01:00:00.000Z" });
  assert.throws(() => recordVerdict(f.registry, f.spec.id, "L60", f.resultFile, { now: now("2027-01-28T00:00:00.000Z") }), /VERDICT_AFTER_TERMINAL_RESULT/);

  const second = fixture();
  registerHypothesis(second.registry, second.hypothesisFile, { now: now() });
  writeCanonical(second.resultFile, { schemaVersion: 1, id: second.spec.id, look: "L30", resultCode: "NO_INFORMATION_YET", evaluatedAtUtc: "2026-12-29T00:00:00.000Z" });
  recordVerdict(second.registry, second.spec.id, "L30", second.resultFile, { now: now("2026-12-29T00:00:00.000Z") });
  writeCanonical(second.resultFile, { schemaVersion: 1, id: second.spec.id, look: "L60", resultCode: "NOT_INFORMATIVE", evaluatedAtUtc: "2027-01-28T00:00:00.000Z" });
  recordVerdict(second.registry, second.spec.id, "L60", second.resultFile, { now: now("2027-01-28T00:00:00.000Z") });
  assert.equal(verifyRegistry(second.registry).rows, 3);
});

test("retirement is append-only and blocks later verdicts", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  retireHypothesis(f.registry, f.spec.id, "owner retired", { now: now("2026-11-29T00:00:00.000Z") });
  writeCanonical(f.resultFile, { schemaVersion: 1, id: f.spec.id, look: "L30", resultCode: "PASS", evaluatedAtUtc: "2026-12-29T12:00:00.000Z" });
  assert.throws(() => recordVerdict(f.registry, f.spec.id, "L30", f.resultFile, { now: now("2026-12-29T00:00:00.000Z") }), /HYPOTHESIS_ALREADY_RETIRED/);
  assert.equal(verifyRegistry(f.registry).rows, 2);
  assert.equal(projectRegistry(readRegistry(f.registry))[0].state, "RETIRED");
});

test("result files evaluated before their declared look are refused", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  writeCanonical(f.resultFile, { schemaVersion: 1, id: f.spec.id, look: "L30", resultCode: "PASS", evaluatedAtUtc: "2026-12-28T23:59:59.999Z" });
  assert.throws(() => recordVerdict(f.registry, f.spec.id, "L30", f.resultFile, { now: now("2026-12-29T12:00:00.000Z") }), /RESULT_EVALUATED_BEFORE_LOOK_DATE/);
  assert.equal(verifyRegistry(f.registry).rows, 1);
});

test("registry rejects edited, reordered, truncated, or noncanonical rows", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  const original = fs.readFileSync(f.registry, "utf8");
  fs.writeFileSync(f.registry, original.replace("0.0125", "0.0126"));
  assert.throws(() => readRegistry(f.registry), /REGISTRY_ROW_HASH_MISMATCH/);
  fs.writeFileSync(f.registry, original.slice(0, -2));
  assert.throws(() => readRegistry(f.registry), /REGISTRY_NEWLINE_INVALID/);
  const lines = original.trimEnd().split("\n");
  fs.writeFileSync(f.registry, `${lines[0]}\n${lines[0]}\n`);
  assert.throws(() => readRegistry(f.registry), /REGISTRY_SEQUENCE_INVALID|REGISTRY_ROW_HASH_MISMATCH/);
});

test("registry verification refuses a verdict row dated before its declared look", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  writeCanonical(f.resultFile, { schemaVersion: 1, id: f.spec.id, look: "L30", resultCode: "PASS", evaluatedAtUtc: "2026-12-29T12:00:00.000Z" });
  recordVerdict(f.registry, f.spec.id, "L30", f.resultFile, { now: now("2026-12-29T12:00:00.000Z") });
  const rows = fs.readFileSync(f.registry, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  rows[1].recordedAtUtc = "2026-12-28T12:00:00.000Z";
  delete rows[1].rowSha256;
  rows[1].rowSha256 = sha256(Buffer.from(canonicalJson(rows[1]), "utf8"));
  fs.writeFileSync(f.registry, `${rows.map((row) => canonicalJson(row)).join("\n")}\n`);
  assert.throws(() => readRegistry(f.registry), /VERDICT_RECORDED_BEFORE_LOOK_DATE/);
});

test("concurrent append lock fails closed and a lock is released after success", () => {
  const f = fixture();
  fs.mkdirSync(path.dirname(f.registry), { recursive: true });
  fs.writeFileSync(`${f.registry}.lock`, "other writer\n");
  assert.throws(() => registerHypothesis(f.registry, f.hypothesisFile, { now: now() }), /REGISTRY_LOCKED/);
  fs.unlinkSync(`${f.registry}.lock`);
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  assert.equal(fs.existsSync(`${f.registry}.lock`), false);
});

test("append refuses a row that would exceed the readable registry limit without corrupting earlier rows", () => {
  const f = fixture();
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  const originalRegistry = fs.readFileSync(f.registry);
  const limit = 16 * 1024 * 1024;
  const oversized = { ...f.spec, id: "size-boundary", hold: f.spec.hold + 1, looks: [{ ...f.spec.looks[0], padding: "" }] };
  const baseHypothesisBytes = Buffer.byteLength(canonicalJson(oversized)) + 1;
  const targetHypothesisBytes = limit - originalRegistry.length - 1;
  oversized.looks[0].padding = "x".repeat(targetHypothesisBytes - baseHypothesisBytes);
  const oversizedPath = path.join(f.directory, "size-boundary.json");
  writeCanonical(oversizedPath, oversized);
  assert.equal(fs.statSync(oversizedPath).size, targetHypothesisBytes);

  assert.throws(() => registerHypothesis(f.registry, oversizedPath, { now: now() }), /REGISTRY_FILE_TOO_LARGE/);
  assert.deepEqual(fs.readFileSync(f.registry), originalRegistry);
  assert.deepEqual(verifyRegistry(f.registry), { valid: true, rows: 1, hypotheses: 1 });
  assert.equal(fs.existsSync(`${f.registry}.lock`), false);
});

test("new unsupported signal kinds cannot bypass semantic duplicate detection", () => {
  for (const [signal, index] of [
    [{ kind: "reversal", lookbackDays: 5 }, 0],
    [{ kind: "rev", lookbackDays: 1 }, 1],
    [{ kind: "rev", lookbackDays: 1, note: "same" }, 2],
  ]) {
    const f = fixture();
    writeCanonical(f.hypothesisFile, { ...f.spec, signal: { kind: "short_term_reversal", lookbackDays: 1 } });
    registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
    const before = fs.readFileSync(f.registry);
    writeCanonical(f.hypothesisFile, { ...f.spec, id: `alias-${index}`, signal });
    assert.throws(() => registerHypothesis(f.registry, f.hypothesisFile, { now: now() }), /HYPOTHESIS_SIGNAL_UNSUPPORTED/);
    assert.deepEqual(fs.readFileSync(f.registry), before);
  }
});

test("registry replay rejects unknown and extra signal fields even in a rehashed row", () => {
  for (const [signal, expected] of [
    [{ kind: "rev", lookbackDays: 1, note: "same rule" }, /HYPOTHESIS_SIGNAL_UNSUPPORTED/],
    [{ kind: "short_term_reversal", lookbackDays: 1, note: "ignored" }, /HYPOTHESIS_SIGNAL_GRAMMAR_INVALID/],
  ]) {
    const f = fixture();
    registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
    replaceRegisteredSignalAndReseal(f.registry, f.spec, signal);
    assert.throws(() => verifyRegistry(f.registry), expected);
  }
});

test("registration enforces the exact yearly budget and fails closed without a programme", () => {
  const f = fixture();
  const programme = path.join(f.directory, "programme.json");
  fs.unlinkSync(programme);
  assert.throws(() => registerHypothesis(f.registry, f.hypothesisFile, { now: now() }), /PROGRAMME_FILE_MISSING/);
  writeCanonical(programme, { schemaVersion: 1, annualAlpha: 0.025 });
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  writeCanonical(f.hypothesisFile, { ...f.spec, id: "second", signal: { kind: "momentum", lookbackDays: 29 } });
  registerHypothesis(f.registry, f.hypothesisFile, { now: now() });
  writeCanonical(f.hypothesisFile, { ...f.spec, id: "third", signal: { kind: "momentum", lookbackDays: 30 }, alphaSpent: 0.000000000000000001 });
  assert.throws(() => registerHypothesis(f.registry, f.hypothesisFile, { now: now() }), /PROGRAMME_ALPHA_EXCEEDED/);
  assert.equal(readRegistry(f.registry).rows.length, 2);
});

test("known cohort signals use exact registered windows and reject extra keys", () => {
  const f = fixture();
  for (const [index, kind, lookbackDays] of [[1, "long_term_reversal", 28], [2, "short_term_reversal", 1], [3, "low_volatility", 20]]) {
    writeCanonical(f.hypothesisFile, { ...f.spec, id: "kind-" + index, signal: { kind, lookbackDays } });
    assert.doesNotThrow(() => registerHypothesis(f.registry, f.hypothesisFile, { now: now() }));
    writeCanonical(f.hypothesisFile, { ...f.spec, id: "extra-" + index, signal: { kind, lookbackDays, note: "duplicate" } });
    assert.throws(() => registerHypothesis(f.registry, f.hypothesisFile, { now: now() }), /HYPOTHESIS_SIGNAL_GRAMMAR_INVALID/);
    writeCanonical(f.hypothesisFile, { ...f.spec, id: "window-" + index, signal: { kind, lookbackDays: lookbackDays + 1 } });
    assert.throws(() => registerHypothesis(f.registry, f.hypothesisFile, { now: now() }), /HYPOTHESIS_SIGNAL_GRAMMAR_INVALID/);
  }
});
