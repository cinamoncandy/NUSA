#!/usr/bin/env node
"use strict";

/**
 * NEXUS Budget Controller CLI. Ledger lives in `.aipos/runs/<run>.budget.json` (git-ignored).
 *   node scripts/nexus-budget.js init   --run <id> [--tokens N] [--credits N] [--minutes N] [--retries N]
 *   node scripts/nexus-budget.js charge --run <id> [--tokens N] [--credits N] [--retries N]
 *   node scripts/nexus-budget.js status --run <id>
 * Exit codes: 0 ALLOW or WARN, 2 STOP or refused, 1 usage or I/O error. The limits are only as honest as what is charged: it records what is reported.
 * `nexus-run.js begin` refuses to start a step when a ledger for the run says STOP or cannot be trusted.
 */

const fs = require("node:fs");
const path = require("node:path");
const budget = require("./lib/nexus-budget");

const ROOT = path.join(__dirname, "..");
const file = (runId) => {
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(runId ?? "")) throw new budget.BudgetError("RUN_ID_INVALID");
  return path.join(ROOT, ".aipos/runs", `${runId}.budget.json`);
};
const numbers = (flags, names) => Object.fromEntries(names.filter((n) => flags[n] !== undefined).map((n) => [n, Number(flags[n])]));

function main(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 2) flags[rest[i].replace(/^--/, "")] = rest[i + 1];
  const path_ = file(flags.run);
  const now = Date.now();
  const write = (ledger) => { fs.mkdirSync(path.dirname(path_), { recursive: true }); fs.writeFileSync(path_, `${JSON.stringify(ledger, null, 2)}\n`); };
  const read = () => { try { return budget.parseLedger(fs.readFileSync(path_, "utf8")); } catch (e) { if (e.code === undefined) throw new budget.BudgetError("LEDGER_MISSING"); throw e; } };
  if (command === "init") {
    if (fs.existsSync(path_)) throw new budget.BudgetError("LEDGER_EXISTS", "limits are changed only by a new, explicit run");
    write(budget.createLedger({ runId: flags.run, limits: numbers(flags, ["tokens", "credits", "minutes", "retries"]), now }));
    console.log(JSON.stringify({ ok: true })); return 0;
  }
  if (command === "charge") {
    const next = budget.charge(read(), numbers(flags, ["tokens", "credits", "retries"]));
    write(next);
  }
  if (command !== "charge" && command !== "status") throw new budget.BudgetError("USAGE", "init|charge|status");
  const result = budget.check(read(), now);
  console.log(JSON.stringify(result));
  return result.verdict === "STOP" ? 2 : 0;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) { console.log(JSON.stringify({ ok: false, code: error.code ?? "ERROR", message: String(error.message) })); process.exitCode = error.code === "USAGE" ? 1 : 2; }
}

module.exports = { main };
