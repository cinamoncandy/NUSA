"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const registry = require("../scripts/alpha-lab/registry.js");
const { checkRegistration, main, reportProgramme } = require("../scripts/alpha-lab/programme.js");

const strictRegistrySupported = Number.isSafeInteger(fs.constants.O_NOFOLLOW) && fs.constants.O_NOFOLLOW !== 0;
function strictRegistryTest(name, fn) {
  return test(name, { skip: strictRegistrySupported ? false : "E1 registry I/O requires O_NOFOLLOW" }, fn);
}

function temporary() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alpha-lab-programme-"));
  const registryPath = path.join(dir, "events.jsonl");
  const checkpointPath = path.join(dir, "anchor.json");
  fs.writeFileSync(registryPath, "");
  writeCanonical(checkpointPath, {
    schemaVersion: 1,
    registrySha256: crypto.createHash("sha256").update(Buffer.alloc(0)).digest("hex"),
    registrySequence: 0,
    tailRowSha256: "0".repeat(64),
  });
  return {
    dir,
    registryPath,
    checkpointPath,
    programmePath: path.join(dir, "programme.json"),
    hypothesisPath: (id) => path.join(dir, `${id}.json`),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
function writeCanonical(file, value) {
  fs.writeFileSync(file, `${registry.canonicalJson(value)}\n`);
}
function hypothesis(id, alphaSpent, lookDate = "2026-12-01", secondLookDate = "2027-01-01", lookbackDays = 7) {
  return {
    schemaVersion: 1,
    id,
    shortNameKo: `가설 ${id}`,
    kContribution: 1,
    alphaSpent,
    hold: 7,
    universe: ["KRW-BTC", "KRW-ETH"],
    signal: { kind: "momentum", lookbackDays },
    looks: [{ id: "L1", date: lookDate }, { id: "L2", date: secondLookDate }],
  };
}
function registerAt(files, value, recordedAtUtc = "2026-11-28T12:00:00.000Z") {
  const file = files.hypothesisPath(value.id);
  writeCanonical(file, value);
  return registry.registerHypothesis(files.registryPath, file, { checkpointPath: files.checkpointPath, programmePath: files.programmePath, now: () => new Date(recordedAtUtc) });
}
function defaultProgramme(files, annualAlpha = 0.05) {
  writeCanonical(files.programmePath, { annualAlpha, schemaVersion: 1 });
}

strictRegistryTest("empty registry reports zero spend against the canonical programme budget", () => {
  const files = temporary();
  try {
    defaultProgramme(files);
    const report = reportProgramme({ registryPath: files.registryPath, programmePath: files.programmePath });
    assert.equal(report.registryRows, 0);
    assert.equal(report.registryHeadSha256, "0".repeat(64));
    assert.deepEqual(report.years, []);
    assert.match(report.reportSha256, /^[a-f0-9]{64}$/);
  } finally { files.cleanup(); }
});

strictRegistryTest("report groups tests and alpha by registration year and lists only open look dates", () => {
  const files = temporary();
  try {
    defaultProgramme(files);
    registerAt(files, hypothesis("HYP_26_A", 0.02));
    registerAt(files, hypothesis("HYP_26_B", 0.01, "2026-12-01", "2027-01-01", 8));
    registerAt(files, hypothesis("HYP_27_A", 0.03, "2027-01-03", "2027-02-01", 9), "2027-01-01T12:00:00.000Z");
    const report = reportProgramme({ registryPath: files.registryPath, programmePath: files.programmePath });
    assert.deepEqual(report.years.map((y) => y.year), [2026, 2027]);
    assert.equal(report.years[0].testsRegistered, 2);
    assert.equal(report.years[0].alphaSpent, 0.03);
    assert.equal(report.years[0].remainingAlpha, 0.02);
    assert.equal(report.years[0].alphaSpentExact, "0.03");
    assert.equal(report.years[0].remainingAlphaExact, "0.02");
    assert.deepEqual(report.years[0].openLooks, [
      { id: "HYP_26_A", look: "L1", date: "2026-12-01" },
      { id: "HYP_26_B", look: "L1", date: "2026-12-01" },
      { id: "HYP_26_A", look: "L2", date: "2027-01-01" },
      { id: "HYP_26_B", look: "L2", date: "2027-01-01" },
    ]);
    assert.equal(report.years[1].testsRegistered, 1);
    assert.equal(report.years[1].alphaSpent, 0.03);
    assert.equal(report.years[1].openLooks.length, 2);
  } finally { files.cleanup(); }
});

strictRegistryTest("registered test count includes each hypothesis's declared K contribution", () => {
  const files = temporary();
  try {
    defaultProgramme(files);
    registerAt(files, { ...hypothesis("MULTI_A", 0.01), kContribution: 4 });
    registerAt(files, { ...hypothesis("MULTI_B", 0.01, "2026-12-01", "2027-01-01", 8), kContribution: 3 });
    const report = reportProgramme({ registryPath: files.registryPath, programmePath: files.programmePath });
    assert.equal(report.years[0].hypothesesRegistered, 2);
    assert.equal(report.years[0].testsRegistered, 7);
    const candidatePath = files.hypothesisPath("MULTI_C");
    writeCanonical(candidatePath, hypothesis("MULTI_C", 0.01));
    const check = checkRegistration({ candidatePath, registryPath: files.registryPath, programmePath: files.programmePath, now: () => new Date("2026-11-28T12:00:00.000Z") });
    assert.equal(check.hypothesesRegistered, 2);
    assert.equal(check.testsRegistered, 7);
  } finally { files.cleanup(); }
});

strictRegistryTest("registered test count fails closed when K contributions exceed the safe integer range", () => {
  const files = temporary();
  try {
    defaultProgramme(files);
    registerAt(files, { ...hypothesis("LARGE_K_A", 0.01), kContribution: Number.MAX_SAFE_INTEGER });
    registerAt(files, hypothesis("LARGE_K_B", 0.01, "2026-12-01", "2027-01-01", 8));
    assert.throws(() => reportProgramme({ registryPath: files.registryPath, programmePath: files.programmePath }), /PROGRAMME_TEST_COUNT_OVERFLOW/);
  } finally { files.cleanup(); }
});

strictRegistryTest("budget check passes at the limit, fails closed above it, and never edits the registry", () => {
  const files = temporary();
  try {
    defaultProgramme(files);
    registerAt(files, hypothesis("EXISTING_A", 0.02));
    registerAt(files, hypothesis("EXISTING_B", 0.02, "2026-12-01", "2027-01-01", 8));
    const withinPath = files.hypothesisPath("CANDIDATE_IN");
    writeCanonical(withinPath, hypothesis("CANDIDATE_IN", 0.01));
    const overPath = files.hypothesisPath("CANDIDATE_OVER");
    writeCanonical(overPath, hypothesis("CANDIDATE_OVER", 0.011));
    const precisionEdgePath = files.hypothesisPath("CANDIDATE_PRECISION_EDGE");
    writeCanonical(precisionEdgePath, hypothesis("CANDIDATE_PRECISION_EDGE", 0.010000000000000002));
    const before = fs.readFileSync(files.registryPath);
    const now = () => new Date("2026-11-28T12:00:00.000Z");
    const check = (candidatePath) => checkRegistration({ candidatePath, registryPath: files.registryPath, programmePath: files.programmePath, now });
    const within = check(withinPath);
    const over = check(overPath);
    const precisionEdge = check(precisionEdgePath);
    assert.equal(within.withinBudget, true);
    assert.equal(within.reason, "WITHIN_ANNUAL_ALPHA_BUDGET");
    assert.equal(over.withinBudget, false);
    assert.equal(over.reason, "ANNUAL_ALPHA_BUDGET_EXCEEDED");
    assert.equal(over.remainingAlpha, 0.01);
    // Binary floating point rounds 0.05 - 0.04 to the same Number as this
    // candidate, although its canonical decimal sum is above the budget.
    assert.equal(precisionEdge.withinBudget, false);
    assert.equal(precisionEdge.alphaSpent, 0.04);
    assert.equal(precisionEdge.wouldSpend, 0.05);
    assert.equal(precisionEdge.remainingAlphaExact, "0.01");
    assert.equal(precisionEdge.wouldSpendExact, "0.050000000000000002");
    assert.deepEqual(fs.readFileSync(files.registryPath), before);
  } finally { files.cleanup(); }
});

strictRegistryTest("CLI returns a distinct denial code for an over-budget candidate", () => {
  const files = temporary();
  try {
    defaultProgramme(files, 0.01);
    writeCanonical(files.hypothesisPath("TOO_MUCH"), hypothesis("TOO_MUCH", 0.02));
    const stdout = { value: "", write(s) { this.value += s; } };
    const stderr = { value: "", write(s) { this.value += s; } };
    const exit = main(["check", files.hypothesisPath("TOO_MUCH"), files.registryPath, files.programmePath], { stdout, stderr });
    assert.equal(exit, 3);
    assert.equal(stderr.value, "");
    assert.equal(JSON.parse(stdout.value).withinBudget, false);
  } finally { files.cleanup(); }
});

strictRegistryTest("budget precheck derives the registration year from current UTC time", () => {
  const files = temporary();
  try {
    defaultProgramme(files);
    const candidatePath = files.hypothesisPath("CURRENT_YEAR_ONLY");
    writeCanonical(candidatePath, hypothesis("CURRENT_YEAR_ONLY", 0.01));
    const report = checkRegistration({
      candidatePath,
      // A caller-supplied year must have no effect on the admission year.
      registrationYear: 2099,
      registryPath: files.registryPath,
      programmePath: files.programmePath,
      now: () => new Date("2027-01-01T00:00:00.000Z"),
    });
    assert.equal(report.registrationYear, 2027);
    assert.equal(report.alphaSpent, 0);
  } finally { files.cleanup(); }
});

test("corrupt registry and invalid programme configuration fail closed", () => {
  const files = temporary();
  try {
    defaultProgramme(files);
    if (strictRegistrySupported) {
      fs.writeFileSync(files.registryPath, "{}\\n");
      assert.throws(() => reportProgramme({ registryPath: files.registryPath, programmePath: files.programmePath }));
    }
    defaultProgramme(files, 1);
    assert.throws(() => reportProgramme({ registryPath: path.join(files.dir, "missing.jsonl"), programmePath: files.programmePath }), /PROGRAMME_ALPHA_INVALID/);
  } finally { files.cleanup(); }
});
strictRegistryTest("an explicitly supplied missing registry path is not treated as an empty ledger", () => {
  const files = temporary();
  try {
    defaultProgramme(files);
    const candidatePath = files.hypothesisPath("MISSING_REGISTRY");
    writeCanonical(candidatePath, hypothesis("MISSING_REGISTRY", 0.01));
    fs.unlinkSync(files.registryPath);
    assert.throws(
      () => checkRegistration({ candidatePath, registryPath: files.registryPath, programmePath: files.programmePath }),
      /REGISTRY_FILE_MISSING/,
    );
    assert.throws(
      () => reportProgramme({ registryPath: files.registryPath, programmePath: files.programmePath }),
      /REGISTRY_FILE_MISSING/,
    );
    assert.throws(
      () => checkRegistration({ candidatePath, registryPath: "", programmePath: files.programmePath }),
      /REGISTRY_PATH_INVALID/,
    );
    const stdout = { value: "", write(s) { this.value += s; } };
    const stderr = { value: "", write(s) { this.value += s; } };
    const exit = main(["check", candidatePath, files.registryPath, files.programmePath], { stdout, stderr });
    assert.equal(exit, 1);
    assert.equal(stdout.value, "");
    assert.equal(stderr.value, "REGISTRY_FILE_MISSING\n");
  } finally { files.cleanup(); }
});

strictRegistryTest("programme refuses an existing synthetic registry without its checkpoint", () => {
  const files = temporary();
  try {
    defaultProgramme(files);
    writeCanonical(files.hypothesisPath("NO_CHECKPOINT"), hypothesis("NO_CHECKPOINT", 0.01));
    fs.unlinkSync(files.checkpointPath);
    assert.throws(
      () => reportProgramme({ registryPath: files.registryPath, programmePath: files.programmePath }),
      /REGISTRY_CHECKPOINT_FILE_MISSING/,
    );
    assert.throws(
      () => checkRegistration({ candidatePath: files.hypothesisPath("NO_CHECKPOINT"), registryPath: files.registryPath, programmePath: files.programmePath }),
      /REGISTRY_CHECKPOINT_FILE_MISSING/,
    );
  } finally { files.cleanup(); }
});

test("programme refuses registry reads when O_NOFOLLOW is unavailable", { skip: strictRegistrySupported }, () => {
  const files = temporary();
  try {
    defaultProgramme(files);
    const beforeRegistry = fs.readFileSync(files.registryPath);
    const beforeCheckpoint = fs.readFileSync(files.checkpointPath);
    const candidatePath = files.hypothesisPath("NOFOLLOW_UNAVAILABLE");
    writeCanonical(candidatePath, hypothesis("NOFOLLOW_UNAVAILABLE", 0.01));
    assert.throws(
      () => reportProgramme({ registryPath: files.registryPath, programmePath: files.programmePath }),
      /REGISTRY_NOFOLLOW_UNAVAILABLE/,
    );
    assert.throws(
      () => checkRegistration({ candidatePath, registryPath: files.registryPath, programmePath: files.programmePath }),
      /REGISTRY_NOFOLLOW_UNAVAILABLE/,
    );
    assert.deepEqual(fs.readFileSync(files.registryPath), beforeRegistry);
    assert.deepEqual(fs.readFileSync(files.checkpointPath), beforeCheckpoint);
  } finally { files.cleanup(); }
});

strictRegistryTest("programme refuses a checkpoint whose registry digest does not match", () => {
  const files = temporary();
  try {
    defaultProgramme(files);
    writeCanonical(files.checkpointPath, {
      schemaVersion: 1,
      registrySha256: "f".repeat(64),
      registrySequence: 0,
      tailRowSha256: "0".repeat(64),
    });
    assert.throws(
      () => reportProgramme({ registryPath: files.registryPath, programmePath: files.programmePath }),
      /REGISTRY_CHECKPOINT_DIGEST_MISMATCH/,
    );
  } finally { files.cleanup(); }
});

test("E4 rejects a registry path replaced with a symlink at open", {
  skip: !Number.isSafeInteger(fs.constants.O_NOFOLLOW) || fs.constants.O_NOFOLLOW === 0,
}, () => {
  const files = temporary();
  try {
    defaultProgramme(files);
    const replacementPath = path.join(files.dir, "replacement.jsonl");
    fs.writeFileSync(replacementPath, "");
    const openSync = fs.openSync;
    let swapped = false;
    fs.openSync = function patchedOpen(filePath, ...args) {
      if (!swapped && path.resolve(String(filePath)) === path.resolve(files.registryPath)) {
        fs.unlinkSync(files.registryPath);
        fs.symlinkSync(replacementPath, files.registryPath);
        swapped = true;
      }
      return openSync.call(fs, filePath, ...args);
    };
    try {
      assert.throws(
        () => reportProgramme({ registryPath: files.registryPath, programmePath: files.programmePath }),
        /REGISTRY_FILE_NOT_REGULAR/,
      );
      assert.equal(swapped, true);
    } finally {
      fs.openSync = openSync;
    }
  } finally { files.cleanup(); }
});

strictRegistryTest("terminal verdicts and retired hypotheses close open looks without refunding alpha", () => {
  const files = temporary();
  try {
    defaultProgramme(files);
    registerAt(files, hypothesis("TERMINAL_A", 0.02));
    registerAt(files, hypothesis("RETIRED_B", 0.01, "2026-12-01", "2027-01-01", 8));

    const resultPath = path.join(files.dir, "terminal-result.json");
    writeCanonical(resultPath, {
      schemaVersion: 1,
      id: "TERMINAL_A",
      look: "L1",
      resultCode: "FAIL",
      evaluatedAtUtc: "2026-12-02T12:00:00.000Z",
    });
    registry.recordVerdict(files.registryPath, "TERMINAL_A", "L1", resultPath, {
      checkpointPath: files.checkpointPath,
      now: () => new Date("2026-12-02T12:01:00.000Z"),
    });
    registry.retireHypothesis(files.registryPath, "RETIRED_B", "synthetic retirement fixture", {
      checkpointPath: files.checkpointPath,
      now: () => new Date("2026-12-02T12:02:00.000Z"),
    });

    const report = reportProgramme({ registryPath: files.registryPath, programmePath: files.programmePath });
    assert.equal(report.years[0].hypothesesRegistered, 2);
    assert.equal(report.years[0].alphaSpentExact, "0.03");
    assert.equal(report.years[0].remainingAlphaExact, "0.02");
    assert.deepEqual(report.years[0].openLooks, []);
  } finally { files.cleanup(); }
});

strictRegistryTest("valid-shaped registry rows fail closed when a digest or chain link is altered", () => {
  const files = temporary();
  try {
    defaultProgramme(files);
    registerAt(files, hypothesis("CHAIN_A", 0.01));
    registerAt(files, hypothesis("CHAIN_B", 0.01, "2026-12-01", "2027-01-01", 8));
    const originalBytes = fs.readFileSync(files.registryPath);
    const originalRows = originalBytes.toString("utf8").trimEnd().split("\n").map((line) => JSON.parse(line));

    const digestTamper = structuredClone(originalRows);
    digestTamper[0].payload.alphaSpent = 0.011;
    fs.writeFileSync(files.registryPath, digestTamper.map(registry.canonicalJson).join("\n") + "\n");
    assert.throws(
      () => reportProgramme({ registryPath: files.registryPath, programmePath: files.programmePath }),
      /REGISTRY_ROW_HASH_MISMATCH/,
    );

    const linkTamper = structuredClone(originalRows);
    linkTamper[1].previousRowSha256 = "0".repeat(64);
    fs.writeFileSync(files.registryPath, linkTamper.map(registry.canonicalJson).join("\n") + "\n");
    assert.throws(
      () => reportProgramme({ registryPath: files.registryPath, programmePath: files.programmePath }),
      /REGISTRY_CHAIN_LINK_INVALID/,
    );
  } finally { files.cleanup(); }
});
