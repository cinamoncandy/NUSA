#!/usr/bin/env node
"use strict";

/**
 * Does a host release change what the server runs? Read-only, advisory.
 *   node scripts/nexus-release-need.js --host <40-char sha> [--to <ref>]    (default --to HEAD)
 * Exit 0 NOT_REQUIRED, 3 DEPENDENCY_REVIEW, 2 RELEASE_REQUIRED, 1 usage or git error. Never starts a release.
 */

const { execFileSync } = require("node:child_process");
const { judge } = require("./lib/nexus-release-need");

function main(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 2) flags[argv[i].replace(/^--/, "")] = argv[i + 1];
  if (!/^[0-9a-f]{40}$/.test(flags.host ?? "")) { console.error("usage: --host <40-char sha> [--to <ref>]"); return 1; }
  const to = flags.to ?? "HEAD";
  if (!/^[A-Za-z0-9._\/-]{1,100}$/.test(to)) { console.error("bad --to"); return 1; }
  const names = execFileSync("git", ["diff", "--name-only", flags.host, to], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n").filter(Boolean);
  const result = judge(names);
  console.log(JSON.stringify({ host: flags.host.slice(0, 8), to, changedFiles: names.length, ...result }, null, 2));
  return result.verdict === "NOT_REQUIRED" ? 0 : result.verdict === "DEPENDENCY_REVIEW" ? 3 : 2;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) { console.error(String(error.message).split("\n")[0]); process.exitCode = 1; }
}

module.exports = { main };
