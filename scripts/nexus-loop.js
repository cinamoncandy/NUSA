#!/usr/bin/env node
"use strict";

/**
 * Adaptive loop guard CLI. State: `.aipos/runs/<run>.loop.json` (git-ignored).
 *   node scripts/nexus-loop.js init   --run <id> [--stall-limit N] [--max-iterations N]
 *   node scripts/nexus-loop.js record --run <id> --workspace <hex> --outcome OK|<CODE> [--result <hex>]
 *   node scripts/nexus-loop.js status --run <id>
 * Exit codes: 0 CONTINUE or CHANGE_APPROACH, 2 STOP or refused, 1 usage error. `nexus-run.js begin` refuses to start a step when the run's loop says STOP.
 */

const fs = require("node:fs");
const path = require("node:path");
const loop = require("./lib/nexus-loop");

const ROOT = path.join(__dirname, "..");

function main(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 2) flags[rest[i].replace(/^--/, "")] = rest[i + 1];
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(flags.run ?? "")) throw new loop.LoopError("RUN_ID_INVALID");
  const file = path.join(ROOT, ".aipos/runs", `${flags.run}.loop.json`);
  const write = (state) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`); };
  const read = () => { let text; try { text = fs.readFileSync(file, "utf8"); } catch { throw new loop.LoopError("LOOP_MISSING"); } return loop.parseLoop(text); };
  const now = Date.now();
  if (command === "init") {
    if (fs.existsSync(file)) throw new loop.LoopError("LOOP_EXISTS");
    write(loop.createLoop({ runId: flags.run, now, ...(flags["stall-limit"] ? { stallLimit: Number(flags["stall-limit"]) } : {}), ...(flags["max-iterations"] ? { maxIterations: Number(flags["max-iterations"]) } : {}) }));
    console.log(JSON.stringify({ ok: true })); return 0;
  }
  if (command === "record") write(loop.record(read(), { workspace: flags.workspace, outcome: flags.outcome, ...(flags.result ? { result: flags.result } : {}) }, now));
  else if (command !== "status") throw new loop.LoopError("USAGE", "init|record|status");
  const decision = loop.decide(read());
  console.log(JSON.stringify(decision));
  return decision.decision === "STOP" ? 2 : 0;
}

if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (error) { console.log(JSON.stringify({ ok: false, code: error.code ?? "ERROR" })); process.exitCode = error.code === "USAGE" ? 1 : 2; }
}

module.exports = { main };
