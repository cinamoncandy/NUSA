#!/usr/bin/env node
"use strict";

/**
 * NEXUS run record CLI (P0): checkpoint and safe resume for repeated, side-effecting steps. Any agent can use it the same way.
 *
 *   node scripts/nexus-run.js init      --run <id> --wo <WO-id> --steps a,b,c (--lease-id <id> [--lease-epoch <e>] | --no-lease) [--retry-budget N]
 *   node scripts/nexus-run.js verify    --run <id> [--lease-view <stateView.json>] [--max-age-hours N]
 *   node scripts/nexus-run.js begin     --run <id> --step <s> --key <k> [--lease-view <file>]   -> RUN | SKIP (exit 0); refusal exits 2
 *   node scripts/nexus-run.js complete  --run <id> --step <s> --key <k> [--result-digest <sha256>]
 *   node scripts/nexus-run.js fail      --run <id> --step <s> --key <k> --error-class <CODE>
 *   node scripts/nexus-run.js reconcile --run <id> --step <s> --outcome DONE|FAILED_NO_EFFECT|UNCERTAIN [--result-digest <sha256>]
 *   node scripts/nexus-run.js handoff   --run <id> --from <who> --to <who> [--note <text>] [--out <file>]
*   node scripts/nexus-run.js rebase    --run <id> --reason <text>   (the holder edited its own scope or committed: re-base HEAD and scope digest, recorded; refused while a step is IN_PROGRESS)
 *   node scripts/nexus-run.js accept    --packet <file>      (receiver: import a handoff packet; never overwrites a newer or diverged record)
 *   node scripts/nexus-run.js status    --run <id>
 *
 * Exit codes: 0 allowed, 2 refused (fail closed: the reason codes are printed), 1 usage or I/O error.
 * Records live in `.aipos/runs/<run>.json`. They are git-ignored except `*.handoff.json`, which is what is committed to hand a run to another agent.
 * The lease check reads a WIP/Lease `stateView` JSON supplied by whoever can read the lease; this tool never claims, renews or releases a lease.
 */

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const yaml = require("js-yaml");
const nexus = require("./lib/nexus-run");
const budgetLib = require("./lib/nexus-budget");
const loopLib = require("./lib/nexus-loop");
const { listWorkOrderEntries } = require("./lib/aipos-work-order-paths");

const DEFAULT_ROOT = path.join(__dirname, "..");
let ROOT = DEFAULT_ROOT;
const realGit = (args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
let gitFn = realGit;
const RUN_DIR = ".aipos/runs";

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith("--")) throw new nexus.NexusError("USAGE", `unexpected ${arg}`);
    const name = arg.slice(2);
    if (name === "no-lease") { flags[name] = true; continue; }
    const value = rest[i + 1];
    if (value === undefined || value.startsWith("--")) throw new nexus.NexusError("USAGE", `--${name} needs a value`);
    flags[name] = value;
    i += 1;
  }
  return { command, flags };
}

const git = (args) => gitFn(args);
const recordPath = (runId) => {
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(runId ?? "")) throw new nexus.NexusError("RUN_ID_INVALID");
  return path.join(ROOT, RUN_DIR, `${runId}.json`);
};

function workOrderScope(workOrderId) {
  const entry = listWorkOrderEntries(ROOT).find((e) => e.name.startsWith(`${workOrderId}-`) || e.name === `${workOrderId}.yaml`);
  if (entry === undefined) throw new nexus.NexusError("WORK_ORDER_NOT_FOUND", workOrderId);
  const doc = yaml.load(fs.readFileSync(path.join(ROOT, entry.path), "utf8"));
  const scope = Array.isArray(doc?.scope) ? doc.scope.filter((s) => typeof s === "string") : [];
  if (scope.length === 0) throw new nexus.NexusError("WORK_ORDER_SCOPE_MISSING", workOrderId);
  return { workItem: doc.id ?? workOrderId, scope };
}

const readOrNull = (file) => {
  try { return fs.readFileSync(path.join(ROOT, file)); } catch { return null; }
};

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, "wx", 0o600);
  try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

/** One writer at a time. A leftover lock (a killed writer) is never broken automatically: that would be a guess, so it is a refusal. */
function withLock(file, work) {
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let fd;
  try { fd = fs.openSync(lock, "wx", 0o600); } catch { throw new nexus.NexusError("RUN_LOCKED", "another writer holds or left a lock; inspect and remove it by hand"); }
  try { return work(); } finally { fs.closeSync(fd); fs.rmSync(lock, { force: true }); }
}

const load = (runId) => {
  let text;
  try { text = fs.readFileSync(recordPath(runId), "utf8"); } catch { throw new nexus.NexusError("RUN_NOT_FOUND", runId); }
  return nexus.parseRecord(text);
};
const save = (record) => writeAtomic(recordPath(record.runId), `${JSON.stringify(record, null, 2)}\n`);

function context(flags, now) {
  let leaseView = null;
  if (flags["lease-view"] !== undefined) {
    try { leaseView = JSON.parse(fs.readFileSync(flags["lease-view"], "utf8")); } catch { throw new nexus.NexusError("LEASE_VIEW_UNREADABLE"); }
  }
  const hours = flags["max-age-hours"] === undefined ? undefined : Number(flags["max-age-hours"]);
  if (hours !== undefined && (!Number.isFinite(hours) || hours <= 0 || hours > 168)) throw new nexus.NexusError("USAGE", "--max-age-hours");
  return { head: git(["rev-parse", "HEAD"]), branch: git(["rev-parse", "--abbrev-ref", "HEAD"]), now, leaseView, ...(hours === undefined ? {} : { maxAgeMs: hours * 3_600_000 }) };
}

function gate(record, flags, now) {
  const ctx = context(flags, now);
  ctx.scopeDigest = nexus.scopeDigestOf(record.scope, readOrNull);
  return nexus.verifyResume(record, ctx);
}

/** opts: { now, root, git } - the last two exist so tests can run the CLI logic in-process without spawning git. */
function run(argv, opts = {}) {
  const now = opts.now ?? Date.now();
  ROOT = opts.root ?? DEFAULT_ROOT;
  gitFn = opts.git ?? realGit;
  const { command, flags } = parseArgs(argv);
  switch (command) {
    case "init": {
      const { workItem, scope } = workOrderScope(flags.wo ?? "");
      const lease = flags["no-lease"] === true ? null : { leaseId: flags["lease-id"], epoch: flags["lease-epoch"] };
      if (lease !== null && !lease.leaseId) throw new nexus.NexusError("USAGE", "--lease-id or --no-lease is required");
      const file = recordPath(flags.run);
      return withLock(file, () => {
        if (fs.existsSync(file)) throw new nexus.NexusError("RUN_EXISTS", flags.run);
        const record = nexus.createRun({
          runId: flags.run, workItem, branch: git(["rev-parse", "--abbrev-ref", "HEAD"]), head: git(["rev-parse", "HEAD"]), scope,
          scopeDigest: nexus.scopeDigestOf(scope, readOrNull), lease,
          ...(flags["retry-budget"] === undefined ? {} : { retryBudget: Number(flags["retry-budget"]) }),
          steps: (flags.steps ?? "").split(",").filter(Boolean), guards: (flags.guards ?? "").split(",").filter(Boolean), now,
        });
        save(record);
        return { exit: 0, out: { ok: true, runId: record.runId, revision: record.revision, next: nexus.nextStep(record)?.id ?? null } };
      });
    }
    case "status": {
      const record = load(flags.run);
      return { exit: 0, out: { ok: true, runId: record.runId, revision: record.revision, head: record.head, steps: record.steps.map((s) => `${s.id}:${s.status}:${s.attempts}`), next: nexus.nextStep(record)?.id ?? null } };
    }
    case "verify": {
      const record = load(flags.run);
      const verdict = gate(record, flags, now);
      return { exit: verdict.ok ? 0 : 2, out: { ok: verdict.ok, reasons: verdict.reasons } };
    }
    case "begin": {
      return withLock(recordPath(flags.run), () => {
        const record = load(flags.run);
        const verdict = gate(record, flags, now);
        if (!verdict.ok) return { exit: 2, out: { ok: false, reasons: verdict.reasons } };
        const budgetFile = path.join(ROOT, RUN_DIR, `${record.runId}.budget.json`);
        const loopFileGuard = path.join(ROOT, RUN_DIR, `${record.runId}.loop.json`);
        for (const [name, file] of [["budget", budgetFile], ["loop", loopFileGuard]]) {
          if (record.guards.includes(name) && !fs.existsSync(file)) return { exit: 2, out: { ok: false, reasons: ["GUARD_MISSING", name] } };
        }
        if (fs.existsSync(budgetFile)) {
          // A ledger exists for this run: STOP, or a ledger that cannot be trusted, blocks the step (fail closed).
          let stop;
          try { const result = budgetLib.check(budgetLib.parseLedger(fs.readFileSync(budgetFile, "utf8")), now); stop = result.verdict === "STOP" ? result.reasons : null; } catch (e) { stop = [e.code ?? "LEDGER_UNREADABLE"]; }
          if (stop !== null) return { exit: 2, out: { ok: false, reasons: ["BUDGET_STOP", ...stop] } };
        }
        const loopFile = path.join(ROOT, RUN_DIR, `${record.runId}.loop.json`);
        if (fs.existsSync(loopFile)) {
          // A loop guard exists for this run: STOP, or state that cannot be trusted, blocks the step (fail closed).
          let stop;
          try { const verdict = loopLib.decide(loopLib.parseLoop(fs.readFileSync(loopFile, "utf8"))); stop = verdict.decision === "STOP" ? [verdict.reason] : null; } catch (e) { stop = [e.code ?? "LOOP_UNREADABLE"]; }
          if (stop !== null) return { exit: 2, out: { ok: false, reasons: ["LOOP_STOP", ...stop] } };
        }
        const { action, record: next } = nexus.beginStep(record, { stepId: flags.step, key: flags.key, now });
        if (action === "RUN") save(next);
        return { exit: 0, out: { ok: true, action, step: flags.step } };
      });
    }
    case "rebase": {
      return withLock(recordPath(flags.run), () => {
        const record = load(flags.run);
        const next = nexus.rebaseRun(record, { head: git(["rev-parse", "HEAD"]), branch: git(["rev-parse", "--abbrev-ref", "HEAD"]), scopeDigest: nexus.scopeDigestOf(record.scope, readOrNull), reason: flags.reason, now });
        save(next);
        return { exit: 0, out: { ok: true, rebases: next.rebases.length, head: next.head } };
      });
    }
    case "complete":
    case "fail":
    case "reconcile":
    case "handoff": {
      return withLock(recordPath(flags.run), () => {
        const record = load(flags.run);
        if (command === "complete") save(nexus.completeStep(record, { stepId: flags.step, key: flags.key, resultDigest: flags["result-digest"], now }));
        else if (command === "fail") save(nexus.failStep(record, { stepId: flags.step, key: flags.key, errorClass: flags["error-class"], now }));
        else if (command === "reconcile") save(nexus.reconcileStep(record, { stepId: flags.step, outcome: flags.outcome, resultDigest: flags["result-digest"], now }));
        else {
          const { record: sealed, packet } = nexus.recordHandoff(record, { from: flags.from, to: flags.to, note: flags.note, now });
          save(sealed);
          const out = flags.out ?? path.join(RUN_DIR, `${record.runId}.handoff.json`);
          writeAtomic(path.resolve(ROOT, out), `${JSON.stringify(packet, null, 2)}\n`);
          return { exit: 0, out: { ok: true, packet: out } };
        }
        return { exit: 0, out: { ok: true } };
      });
    }
    case "accept": {
      let text;
      try { text = fs.readFileSync(path.resolve(ROOT, flags.packet ?? ""), "utf8"); } catch { throw new nexus.NexusError("PACKET_UNREADABLE"); }
      let runId;
      try { runId = JSON.parse(text).runId; } catch { throw new nexus.NexusError("PACKET_CORRUPT", "not JSON"); }
      return withLock(recordPath(runId), () => {
        let local = null;
        try { local = load(runId); } catch (e) { if (e.code !== "RUN_NOT_FOUND") throw e; }
        const { action, record } = nexus.acceptPacket(text, local);
        if (action === "WRITE") save(record);
        return { exit: 0, out: { ok: true, action, runId, revision: record.revision, next: nexus.nextStep(record)?.id ?? null, note: "imported only; run verify before any step" } };
      });
    }
    default:
      throw new nexus.NexusError("USAGE", "init|status|accept|verify|begin|complete|fail|reconcile|handoff");
  }
}

if (require.main === module) {
  try {
    const { exit, out } = run(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(out)}\n`);
    process.exit(exit);
  } catch (error) {
    // A refusal is an answer, not a crash: callers must treat exit 2 and exit 1 alike as "do not proceed".
    const refusal = error instanceof nexus.NexusError;
    process.stdout.write(`${JSON.stringify({ ok: false, code: refusal ? error.code : "ERROR", message: refusal ? error.message : "unexpected error" })}\n`);
    process.exit(refusal ? 2 : 1);
  }
}

module.exports = { run };
