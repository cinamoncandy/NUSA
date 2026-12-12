import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadAlphaLabStatusFromRepository } from "./alphaLabStatusSource";

const supportsNoFollow = Number.isSafeInteger(fs.constants.O_NOFOLLOW) && fs.constants.O_NOFOLLOW !== 0;

function createSyntheticRoot(prefix: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.mkdirSync(path.join(root, "scripts/alpha-lab"), { recursive: true });
  fs.mkdirSync(path.join(root, "research/alpha-lab/registry"), { recursive: true });
  fs.copyFileSync(path.resolve(process.cwd(), "scripts/alpha-lab/registry.js"), path.join(root, "scripts/alpha-lab/registry.js"));
  fs.copyFileSync(path.resolve(process.cwd(), "scripts/alpha-lab/ai-research-record.js"), path.join(root, "scripts/alpha-lab/ai-research-record.js"));
  fs.copyFileSync(path.resolve(process.cwd(), "scripts/alpha-lab/status-export.js"), path.join(root, "scripts/alpha-lab/status-export.js"));
  return root;
}

test("loads an explicitly anchored empty E5 registry from the selected repository root", { skip: supportsNoFollow ? false : "requires O_NOFOLLOW for authoritative registry reads" }, () => {
  const root = createSyntheticRoot("alpha-lab-source-");
  try {
    const registryDir = path.join(root, "research/alpha-lab/registry");
    const registryBytes = Buffer.alloc(0);
    fs.writeFileSync(path.join(registryDir, "events.jsonl"), registryBytes, { flag: "wx" });
    const checkpoint = {
      registrySequence: 0,
      registrySha256: createHash("sha256").update(registryBytes).digest("hex"),
      schemaVersion: 1,
      tailRowSha256: "0".repeat(64),
    };
    fs.writeFileSync(path.join(registryDir, "anchor.json"), `${JSON.stringify(checkpoint)}\n`, { flag: "wx" });
    const snapshot = loadAlphaLabStatusFromRepository(root);
    assert.equal(snapshot.schemaVersion, 1);
    assert.deepEqual(snapshot.hypotheses, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fails closed when E5 is used on a platform without O_NOFOLLOW", { skip: supportsNoFollow }, () => {
  const root = createSyntheticRoot("alpha-lab-source-unsupported-");
  const registryPath = path.join(root, "research/alpha-lab/registry/events.jsonl");
  const registryBytes = Buffer.alloc(0);
  try {
    fs.writeFileSync(registryPath, registryBytes, { flag: "wx" });
    assert.throws(() => loadAlphaLabStatusFromRepository(root), /REGISTRY_NOFOLLOW_UNAVAILABLE/);
    assert.deepEqual(fs.readFileSync(registryPath), registryBytes);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("does not report an absent registry as an empty registered hypothesis list", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "alpha-lab-source-missing-"));
  try {
    assert.throws(() => loadAlphaLabStatusFromRepository(root), /ALPHA_LAB_REGISTRY_NOT_INSTALLED/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
