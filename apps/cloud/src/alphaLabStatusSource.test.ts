import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadAlphaLabStatusFromRepository } from "./alphaLabStatusSource";

test("loads an initialized empty E5 registry from the selected repository root", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "alpha-lab-source-"));
  try {
    fs.mkdirSync(path.join(root, "scripts/alpha-lab"), { recursive: true });
    fs.mkdirSync(path.join(root, "research/alpha-lab/registry"), { recursive: true });
    fs.copyFileSync(path.resolve(process.cwd(), "scripts/alpha-lab/registry.js"), path.join(root, "scripts/alpha-lab/registry.js"));
    fs.copyFileSync(path.resolve(process.cwd(), "scripts/alpha-lab/status-export.js"), path.join(root, "scripts/alpha-lab/status-export.js"));
    fs.writeFileSync(path.join(root, "research/alpha-lab/registry/events.jsonl"), "", { flag: "wx" });
    const snapshot = loadAlphaLabStatusFromRepository(root);
    assert.equal(snapshot.schemaVersion, 1);
    assert.deepEqual(snapshot.hypotheses, []);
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
