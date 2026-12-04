"use strict";

// CI exercises the E1 -> phone projection contract with a temporary synthetic
// registry. Production registry contents are audited separately and are never
// opened by this test.
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const registry = require("../scripts/alpha-lab/registry.js");
const statusExport = require("../scripts/alpha-lab/status-export.js");
const supportsNoFollow = Number.isSafeInteger(fs.constants.O_NOFOLLOW) && fs.constants.O_NOFOLLOW !== 0;

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

function writeCanonical(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${registry.canonicalJson(value)}\n`, { mode: 0o600 });
}

function syntheticRegistry(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alpha-lab-synthetic-registry-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const registryPath = path.join(directory, "registry", "events.jsonl");
  const checkpointPath = path.join(directory, "registry", "anchor.json");
  const hypothesisPath = path.join(directory, "hypothesis.json");
  const programmePath = path.join(directory, "programme.json");
  fs.mkdirSync(path.dirname(registryPath), { recursive: true });
  fs.writeFileSync(registryPath, Buffer.alloc(0), { mode: 0o600 });
  writeCanonical(checkpointPath, {
    schemaVersion: 1,
    registrySha256: sha256(Buffer.alloc(0)),
    registrySequence: 0,
    tailRowSha256: "0".repeat(64),
  });
  writeCanonical(programmePath, { annualAlpha: 0.05, schemaVersion: 1 });
  writeCanonical(hypothesisPath, {
    schemaVersion: 1,
    id: "SYNTHETIC_REGISTRATION_ONLY",
    shortNameKo: "합성 등록 시험",
    kContribution: 1,
    alphaSpent: 0.01,
    hold: 5,
    universe: ["KRW-AAA", "KRW-BBB"],
    signal: { kind: "momentum", lookbackDays: 2 },
    looks: [{ id: "L1", date: "2027-01-10" }],
  });
  return { registryPath, checkpointPath, hypothesisPath, programmePath };
}

describe("phone projection with strict registry file access", {skip: supportsNoFollow ? false : "requires O_NOFOLLOW for authoritative registry reads"}, () => {
test("the phone projection accepts only an explicitly anchored synthetic registration", (t) => {
  const fixture = syntheticRegistry(t);
  registry.registerHypothesis(fixture.registryPath, fixture.hypothesisPath, {
    checkpointPath: fixture.checkpointPath,
    programmePath: fixture.programmePath,
    now: () => new Date("2026-12-04T12:00:00.000Z"),
  });

  const state = registry.readRegistry(fixture.registryPath, fixture.checkpointPath);
  assert.equal(state.rows.length, 1);
  assert.deepEqual([...state.hypotheses.keys()], ["SYNTHETIC_REGISTRATION_ONLY"]);
  const snapshot = statusExport.buildStatusFromRegistry(state);
  assert.deepEqual(snapshot, {
    schemaVersion: 1,
    hypotheses: [{
      id: "SYNTHETIC_REGISTRATION_ONLY",
      shortNameKo: "합성 등록 시험",
      state: "REGISTERED",
      nextLookDate: "2027-01-10",
      lastVerdictCode: null,
    }],
  });
});

test("the phone projection refuses a missing synthetic registry instead of showing an empty ledger", (t) => {
  const fixture = syntheticRegistry(t);
  fs.unlinkSync(fixture.registryPath);
  assert.throws(() => statusExport.buildStatus(fixture.registryPath, fixture.checkpointPath), /REGISTRY_FILE_MISSING/);
});

test("the phone projection refuses a stale synthetic checkpoint", (t) => {
  const fixture = syntheticRegistry(t);
  fs.writeFileSync(fixture.registryPath, "synthetic-but-unanchored\n");
  assert.throws(() => statusExport.buildStatus(fixture.registryPath, fixture.checkpointPath), /REGISTRY_/);
});
});

test("the phone projection fails closed before reading when O_NOFOLLOW is unavailable", {skip: supportsNoFollow}, (t) => {
  const fixture = syntheticRegistry(t);
  const before = fs.readFileSync(fixture.registryPath);
  assert.throws(() => statusExport.buildStatus(fixture.registryPath, fixture.checkpointPath), /REGISTRY_NOFOLLOW_UNAVAILABLE/);
  assert.deepEqual(fs.readFileSync(fixture.registryPath), before);
});
