#!/usr/bin/env node
"use strict";

/**
 * NEXUS flow: one command to start a guarded run and one to execute each step, so the tools are not called by hand one by one.
 *
 *   node scripts/nexus-flow.js start --run <id> --wo <WO-id> --steps a,b,c [--tokens N] [--credits N] [--minutes N] [--retries N]
 *                                    [--stall-limit N] [--context-tokens N] (--lease-id <id> | --no-lease)
 *   node scripts/nexus-flow.js step  --run <id> --step <s> [--key <k>] [--lease-view <file>] -- <command> [args...]
 *   node scripts/nexus-flow.js rebase --run <id> --reason <text>     (you edited your own scope files or committed: re-base the record; recorded in it)
 *   node scripts/nexus-flow.js report --run <id> [--append true]   (--append adds one measurement line to .aipos/nexus/measurements.jsonl)
 *
 * start: creates the run record WITH both guards (budget and loop, sealed into the record), the budget ledger, the loop state, a compiled
 * context bundle and the registry lessons that match the work order, and prints one summary.
 * step: begin (resume gate, guard files, budget, loop) -> run the command -> complete or fail -> record the loop attempt and the retry charge.
 * A step is never run when any gate refuses. Exit codes: 0 ok or skipped, 2 refused or the command failed, 1 usage error.
 * Anything run outside `step` is not guarded: this tool narrows the unguarded paths, it cannot see commands it was not asked to run.
 */

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync, execFileSync } = require("node:child_process");
const yaml = require("js-yaml");
const nexusRun = require("./nexus-run");
const nexusRunRecord = require("./lib/nexus-run");
const budgetLib = require("./lib/nexus-budget");
const loopLib = require("./lib/nexus-loop");
const contextLib = require("./lib/nexus-context");
const registryLib = require("./lib/nexus-registry");
const { listWorkOrderEntries } = require("./lib/aipos-work-order-paths");

const RUN_DIR = ".aipos/runs";
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");

function parse(argv) {
  const dash = argv.indexOf("--");
  const head = dash < 0 ? argv : argv.slice(0, dash);
  const command = dash < 0 ? [] : argv.slice(dash + 1);
  const [name, ...rest] = head;
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const key = rest[i].replace(/^--/, "");
    if (key === "no-lease") { flags[key] = true; continue; }
    flags[key] = rest[i + 1]; i += 1;
  }
  return { name, flags, command };
}

const runFile = (root, run, suffix) => path.join(root, RUN_DIR, `${run}${suffix}`);
const readJson = (file, parser) => parser(fs.readFileSync(file, "utf8"));
const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`); };

function loadWorkOrder(root, id) {
  const entry = listWorkOrderEntries(root).find((e) => e.name.startsWith(`${id}-`) || e.name === `${id}.yaml`);
  if (!entry) throw Object.assign(new Error("WORK_ORDER_NOT_FOUND"), { code: "WORK_ORDER_NOT_FOUND" });
  return yaml.load(fs.readFileSync(path.join(root, entry.path), "utf8"));
}

function start(flags, o) {
  const limits = Object.fromEntries(["tokens", "credits", "minutes", "retries"].filter((k) => flags[k] !== undefined).map((k) => [k, Number(flags[k])]));
  if (Object.keys(limits).length === 0) return { exit: 1, out: { ok: false, code: "USAGE", message: "give at least one of --tokens --credits --minutes --retries" } };
  const initArgs = ["init", "--run", flags.run, "--wo", flags.wo, "--steps", flags.steps ?? "", "--guards", "budget,loop", ...(flags["no-lease"] ? ["--no-lease"] : ["--lease-id", flags["lease-id"] ?? ""])];
  const init = nexusRun.run(initArgs, o);
  if (init.exit !== 0) return init;
  writeJson(runFile(o.root, flags.run, ".budget.json"), budgetLib.createLedger({ runId: flags.run, limits, now: o.now }));
  writeJson(runFile(o.root, flags.run, ".loop.json"), loopLib.createLoop({ runId: flags.run, now: o.now, ...(flags["stall-limit"] ? { stallLimit: Number(flags["stall-limit"]) } : {}) }));
  const wo = loadWorkOrder(o.root, flags.wo);
  const readFile = (f) => { const r = path.resolve(o.root, f); if (!r.startsWith(`${path.resolve(o.root)}${path.sep}`)) return null; try { return fs.readFileSync(r, "utf8"); } catch { return null; } };
  const context = contextLib.compile({ workOrder: wo, readFile, ...(flags["context-tokens"] ? { budgetTokens: Number(flags["context-tokens"]) } : {}) });
  writeJson(runFile(o.root, flags.run, ".context.json"), { ...context, rendered: contextLib.render(context) });
  let lessons = [];
  try { lessons = registryLib.find(yaml.load(fs.readFileSync(path.join(o.root, ".aipos/nexus/registry.yaml"), "utf8")), `${wo.title ?? ""} ${wo.change ?? ""}`, 3).map((h) => ({ id: h.id, status: h.status })); } catch { lessons = []; }
  return { exit: 0, out: { ok: true, run: flags.run, guards: ["budget", "loop"], next: init.out.next, contextTokensEstimate: context.usedTokensEstimate, contextNotInlined: context.excluded.length, lessons, contextFile: `${RUN_DIR}/${flags.run}.context.json` } };
}

function workspaceDigest(git) {
  return sha(`${git(["rev-parse", "HEAD"])}\n${git(["status", "--porcelain"])}\n${git(["diff", "HEAD"])}`).slice(0, 16);
}

function step(flags, command, o) {
  if (command.length === 0) return { exit: 1, out: { ok: false, code: "USAGE", message: "give the command after --" } };
  const key = flags.key ?? sha(command.join("\u0000")).slice(0, 16);
  // `flow step` promises both execution guards. Lower-level `run init` can create an unguarded
  // record, so reject it before a command runs instead of discovering missing ledgers afterward.
  const record = nexusRunRecord.parseRecord(fs.readFileSync(runFile(o.root, flags.run, ".json"), "utf8"));
  const missingGuards = ["budget", "loop"].filter((guard) => !record.guards.includes(guard));
  if (missingGuards.length > 0) return { exit: 2, out: { ok: false, ran: false, code: "FLOW_GUARDS_REQUIRED", missingGuards } };
  const beginArgs = ["begin", "--run", flags.run, "--step", flags.step, "--key", key];
  if (flags["lease-view"] !== undefined) beginArgs.push("--lease-view", flags["lease-view"]);
  const begin = nexusRun.run(beginArgs, o);
  if (begin.exit !== 0 || begin.out.action !== "RUN") return { exit: begin.exit, out: { ...begin.out, ran: false } };
  const started = Date.now();
  const result = o.exec(command[0], command.slice(1));
  const exitCode = result.status ?? 1;
  const outcome = exitCode === 0 ? "OK" : `EXIT_${Math.min(Math.abs(exitCode), 255)}`;
  nexusRun.run(exitCode === 0 ? ["complete", "--run", flags.run, "--step", flags.step, "--key", key] : ["fail", "--run", flags.run, "--step", flags.step, "--key", key, "--error-class", outcome], o);
  const loopFile = runFile(o.root, flags.run, ".loop.json"); const budgetFile = runFile(o.root, flags.run, ".budget.json");
  const loop = loopLib.record(readJson(loopFile, loopLib.parseLoop), { workspace: workspaceDigest(o.git), outcome }, o.now);
  writeJson(loopFile, loop);
  const ledger = exitCode === 0 ? readJson(budgetFile, budgetLib.parseLedger) : budgetLib.charge(readJson(budgetFile, budgetLib.parseLedger), { retries: 1 });
  if (exitCode !== 0) writeJson(budgetFile, ledger);
  return { exit: exitCode === 0 ? 0 : 2, out: { ok: exitCode === 0, ran: true, step: flags.step, outcome, seconds: Math.round((Date.now() - started) / 1000), loop: loopLib.decide(loop), budget: budgetLib.check(ledger, o.now).verdict } };
}

/** One measurement line. Field names say whether a number was measured or estimated; a value nobody reported is null, never zero. */
function measurementLine(flags, o, record, budget, loop, context) {
  const done = record.steps.filter((s) => s.status === "DONE").length;
  const scope = context?.scopeTokensEstimate ?? null; const used = context?.usedTokensEstimate ?? null;
  return {
    at: new Date(o.now).toISOString(), run: record.runId, workItem: record.workItem,
    stepsDone: done, stepsTotal: record.steps.length,
    measured_minutesSinceStart: Math.round((o.now - record.createdAt) / 600) / 100,
    measured_failedAttempts: record.steps.reduce((sum, s) => sum + (s.status === "FAILED" ? 1 : 0), 0),
    measured_attemptsTotal: record.steps.reduce((sum, s) => sum + s.attempts, 0),
    measured_loopStops: loop.decision === "STOP" ? 1 : 0,
    measured_budgetVerdict: budget.verdict,
    measured_tokensReported: budget.usage.tokens ?? null,
    measured_creditsReported: budget.usage.credits ?? null,
    estimate_contextTokensIncluded: used, estimate_contextTokensWholeScope: scope,
    estimate_contextReductionPercent: scope && used !== null ? Math.round((1 - used / scope) * 100) : null,
    note: "measured_* come from records or the clock; estimate_* are characters/4; null means nobody reported it",
  };
}

function report(flags, o) {
  const status = nexusRun.run(["status", "--run", flags.run], o);
  const budget = budgetLib.check(readJson(runFile(o.root, flags.run, ".budget.json"), budgetLib.parseLedger), o.now);
  const loop = loopLib.decide(readJson(runFile(o.root, flags.run, ".loop.json"), loopLib.parseLoop));
  if (flags.append === "true") {
    let context = null;
    try { context = JSON.parse(fs.readFileSync(runFile(o.root, flags.run, ".context.json"), "utf8")); } catch { context = null; }
    const record = readJson(runFile(o.root, flags.run, ".json"), require("./lib/nexus-run").parseRecord);
    const file = path.join(o.root, ".aipos/nexus/measurements.jsonl");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(measurementLine(flags, o, record, budget, loop, context))}\n`);
  }
  return { exit: 0, out: { ok: true, run: status.out, budget: { verdict: budget.verdict, usage: budget.usage, unmeasured: budget.unmeasured }, loop } };
}

/** opts: { root, git, now, exec } so tests run without spawning. */
function main(argv, opts = {}) {
  const root = opts.root ?? path.join(__dirname, "..");
  const o = {
    root, now: opts.now ?? Date.now(),
    git: opts.git ?? ((args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim()),
    exec: opts.exec ?? ((cmd, args) => spawnSync(cmd, args, { cwd: root, stdio: ["ignore", "inherit", "inherit"] })),
  };
  const { name, flags, command } = parse(argv);
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(flags.run ?? "")) return { exit: 1, out: { ok: false, code: "USAGE", message: "--run <id>" } };
  try {
    if (name === "start") return start(flags, o);
    if (name === "step") return step(flags, command, o);
    if (name === "report") return report(flags, o);
    if (name === "rebase") return nexusRun.run(["rebase", "--run", flags.run, "--reason", flags.reason ?? ""], o);
  } catch (error) { return { exit: 2, out: { ok: false, ...(name === "step" ? { ran: false } : {}), code: error.code ?? "ERROR" } }; }
  return { exit: 1, out: { ok: false, code: "USAGE", message: "start | step | report" } };
}

if (require.main === module) {
  const { exit, out } = main(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(out)}\n`);
  process.exitCode = exit;
}

module.exports = { main };
