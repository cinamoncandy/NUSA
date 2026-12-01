import fs from "node:fs";
import path from "node:path";
import type { AlphaLabStatusSnapshot } from "../../../packages/contracts/src/alphaLabStatus";

interface StatusExporter {
  buildStatus(): unknown;
}

/**
 * Reads the display-only E5 exporter from the checked-out release tree. The exporter opens the
 * hash-chain registry read-only; a missing registry is unavailable rather than a false empty result,
 * while an initialized empty file projects as an empty list and corrupt data throws.
 */
export function loadAlphaLabStatusFromRepository(repositoryRoot = process.cwd()): AlphaLabStatusSnapshot {
  const registryPath = path.resolve(repositoryRoot, "research/alpha-lab/registry/events.jsonl");
  if (!fs.existsSync(registryPath)) throw new Error("ALPHA_LAB_REGISTRY_NOT_INSTALLED");
  const exporterPath = path.resolve(repositoryRoot, "scripts/alpha-lab/status-export.js");
  const exporter = require(exporterPath) as StatusExporter;
  return exporter.buildStatus() as AlphaLabStatusSnapshot;
}
