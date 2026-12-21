"use strict";

/**
 * Advisory only. Given the files changed between the SHA the host runs and main, say whether a server release changes anything the host runs.
 * Conservative on purpose: anything it does not recognise counts as UNKNOWN and makes the answer RELEASE_REQUIRED. It never says NOT_REQUIRED
 * because of a guess. It does not replace the Deployment Convergence Receipt, which still compares exact SHAs; it only tells the owner whether
 * a release would change behaviour or merely move the SHA.
 */

const NOT_HOST = [
  /^docs\//, /^\.aipos\//, /^tests\//, /\.md$/, /^\.gitignore$/, /^\.github\/(?!workflows\/paper-host-)/,
  /^apps\/mobile\//, /^apps\/desktop\//, /^scripts\/(lib\/)?nexus[-.]/, /^scripts\/validate-/, /^research\//,
];
const DEPENDENCY = [/^pnpm-lock\.yaml$/, /^pnpm-workspace\.yaml$/, /^package\.json$/, /^apps\/[^/]+\/package\.json$/, /^packages\/[^/]+\/package\.json$/];
const RUNTIME = [/^apps\/cloud\//, /^apps\/execution\//, /^apps\/autopilot\//, /^packages\//, /^services\//, /^deploy\//, /^config\//, /^tsconfig/, /^\.github\/workflows\/paper-host-/];

const classify = (file) => (RUNTIME.some((r) => r.test(file)) ? "RUNTIME" : DEPENDENCY.some((r) => r.test(file)) ? "DEPENDENCY" : NOT_HOST.some((r) => r.test(file)) ? "NOT_HOST" : "UNKNOWN");

/** files: changed paths. Returns { verdict, counts, runtimeFiles, unknownFiles, dependencyFiles }. */
function judge(files) {
  const list = [...new Set((files ?? []).filter((f) => typeof f === "string" && f.length > 0))];
  const by = { RUNTIME: [], DEPENDENCY: [], NOT_HOST: [], UNKNOWN: [] };
  for (const f of list) by[classify(f)].push(f);
  const verdict = by.RUNTIME.length + by.UNKNOWN.length > 0 ? "RELEASE_REQUIRED" : by.DEPENDENCY.length > 0 ? "DEPENDENCY_REVIEW" : "NOT_REQUIRED";
  return { verdict, counts: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v.length])), runtimeFiles: by.RUNTIME.slice(0, 20), unknownFiles: by.UNKNOWN.slice(0, 20), dependencyFiles: by.DEPENDENCY };
}

module.exports = { judge, classify };
