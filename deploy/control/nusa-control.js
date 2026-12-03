#!/usr/bin/env node
"use strict";
// nusa-control: the single decider and actor for the NUSA PAPER host (docs/NUSA_CORE_DESIGN_V5_2026-11-15.md).
// Installed root-owned at /opt/nusa-control, outside every release, byte-pinned. Started through nusa-control.sh, which
// holds the exclusive lock. No dependencies; every effect (filesystem, systemctl, health, process table, clocks) is
// injected so the whole state table runs in tests. It grants no LIVE authority and, in this version, can never select
// PAPER_ORDERS (CP4b: except the grant verb's commissioning order mode, see below). Rule of thumb for every verb: the result is either "nothing changed" or "every owned unit is stopped
// and disabled, verified"; anything that cannot be verified is reported as not confirmed, never as success.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const SCHEMA_VERSION = 1;
const MODES = Object.freeze(["STOPPED", "COLLECT_ONLY", "PAPER_ORDERS"]);
// The units this controller owns. The autopilot is a separate system and not part of a PAPER release (design v5 section 2).
const UNITS = Object.freeze(["nusa-research.timer", "nusa.service", "nusa-research.service"]);
const BOOT_UNITS = Object.freeze(["nusa-research.timer", "nusa.service"]); // units that start by themselves when enabled
const RUNTIME_UNIT = "nusa.service";
const SHA = /^[0-9a-f]{40}$/;
const RELEASE_PHASES = Object.freeze(["PREPARED", "UNITS_STOPPED", "ACTIVATING", "SWAPPING", "SWAPPED", "STARTING_NEW", "ROLLING_BACK", "STARTING_OLD"]);
const RELEASE_OUTCOMES = Object.freeze(["DEPLOYED", "ROLLED_BACK", "STOPPED_SAFE", "REFUSED", "SUPERSEDED"]);
const DEFAULTS = Object.freeze({
  stateDir: "/var/lib/nusa-control",
  modeFile: "/etc/nusa/run-mode.env",
  currentLink: "/opt/nusa/current",
  releasesDir: "/opt/nusa/releases",
  // Volatile directory (tmpfs): the stop marker and the single-use start grant live here, so a reboot erases both and the durable
  // state file alone decides what may start after a boot.
  runDir: "/run/nusa-control",
  // Volatile, root-owned directory the read-only cloud mounts: one grant file per grant plus the nonce record (CP2 contract). Only a bind target (CP11): grant-orders binds the already read-only stage tmpfs here in one step; every verb that ends orders unbinds it first (CP11).
  grantDir: "/run/nusa-commissioning",
  // CP11: the private staging directory. The tmpfs is mounted, filled, sealed read-only and verified HERE; the grant directory above is only the bind target.
  grantStageDir: "/run/nusa-commissioning-stage",
  grantTtlMs: 60_000,
  // The reviewed host helper does the real activation (design C4 3.6); the controller runs it as a child while it holds the lock.
  helperPath: "/opt/nusa/bin/nusa-release-step",
  activateTimeoutMs: 40 * 60 * 1000,
  activatingGrantTtlMs: 10 * 60 * 1000,
  healthPort: 41731,
  expectedUid: 0,
  checkAncestors: true,
  startCeilingMs: 20 * 60 * 1000,
  pollMs: 5000,
  // The periodic verify tolerates a runtime that is busy: "no answer" (no listener answering, or a sender not identified in time) is asked
  // again every verifyNoAnswerRetryMs for up to verifyNoAnswerBudgetMs before the runtime is stopped. Real host 2026-11-17 02:15 KST:
  // after about five hours the hourly research job kept /health unanswered for longer than the earlier 3 x 8 s allowance and the
  // controller safe-stopped a healthy collector, an 8-hour data gap, with orders OFF (a stop costs more than a wait in COLLECT_ONLY).
  // A WRONG answer (other build, other mode, foreign sender) is never retried and stops at once; so does a runtime that is no longer
  // active. The whole verify holds the controller lock, so a stop REQUEST (the stop marker, created before `stop` waits for the lock)
  // is looked at before every retry: the verify gives way within one retry gap plus one probe, far below the 90 s lock wait of `stop`.
  // The budget starts after the FIRST probe and is checked before each retry, so the whole verify can last up to the budget plus one retry gap plus
  // one probe (about 5 min 25 s); `stop` is not delayed by that because it is announced through the marker (see above).
  verifyNoAnswerBudgetMs: 300_000,
  verifyNoAnswerRetryMs: 15_000,
  // A maintenance window (design docs/NUSA_C4_MAINTENANCE_WINDOW_DESIGN_2026-11-17.md): a release announces its long host backup step so the
  // periodic verify does not stop a healthy collector whose /health is slow meanwhile. Hard limit; tied to one build sha and one boot.
  maintenanceMaxMs: 60 * 60 * 1000,
});

// ---- commissioning grant constants and the canonical file form (grant_file_contract, CP2 work order) ----------------------------
const GRANT_CLASS = "COMMISSIONING";
const GRANT_CLASS_ARG = "commissioning";
// CP6: a CLOSED allow-list, exactly these two markets, ONE market per grant, named by the owner with --market (never defaulted). Exact, upper-case, unpadded match only.
const GRANT_MARKETS = Object.freeze(["KRW-BTC", "KRW-XRP"]);
const grantMarketAllowed = (m) => typeof m === "string" && GRANT_MARKETS.includes(m);
const GRANT_NONCE_NAME = "commissioning-nonce";
const GRANT_LOG_NAME = "grant-log.jsonl";
// CP8: must equal OWNER_BASELINE_CANDIDATE_ID and OWNER_BASELINE_SPECIFICATION_HASH (apps/cloud/src/ownerBaselinePaperStrategy.ts); a test compares both.
const BASELINE_STRATEGY = Object.freeze({ id: "owner-baseline-sma-5-20", specificationHash: "0e16f87408502b0031a4a959ce4529cf1d66f8533addf54693558a103581313d" });
const GRANT_LIMITS = Object.freeze({ maxTtlMs: 24 * 3_600_000, maxTotalMs: 7 * 24 * 3_600_000, maxOrderNotionalKrw: 10_000, minOrderKrw: 5_050, maxOrdersPerKstDay: 4, maxOrdersPerGrant: 4 });
// OWNER-YYYYMMDD-<token>: the date must be within 3 days before and 1 day after now (time zone tolerance); each ref is usable once, ever.
const APPROVAL_REF = /^OWNER-(\d{4})(\d{2})(\d{2})-[A-Za-z0-9]{4,40}$/;
const REF_MAX_AGE_MS = 3 * 86_400_000;
const REF_MAX_AHEAD_MS = 86_400_000;
const GRANT_FIELDS = Object.freeze(["bootId", "buildSha", "caps", "class", "expiresAt", "fileSha256", "grantId", "issuedAt", "nonce", "ownerApprovalRef"]);
function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v !== null && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}
// fileSha256 is the SHA-256 (hex) of the canonical JSON of all the other fields; it detects partial writes, it is not a MAC.
const grantHash = (body) => require("node:crypto").createHash("sha256").update(canonicalJson(body)).digest("hex");
const grantFileText = (body) => `${canonicalJson({ ...body, fileSha256: grantHash(body) })}\n`;
function parseGrantText(text) {
  let o; try { o = JSON.parse(text); } catch { return null; }
  if (!(o && typeof o === "object" && !Array.isArray(o)) || Object.keys(o).sort().join() !== GRANT_FIELDS.join()) return null;
  const { fileSha256, ...rest } = o;
  if (o.class !== GRANT_CLASS || fileSha256 !== grantHash(rest) || text !== `${canonicalJson(o)}\n`) return null;
  if (!(o.caps && typeof o.caps === "object" && Number.isSafeInteger(o.caps.maxOrdersPerGrant) && Number.isSafeInteger(o.issuedAt) && Number.isSafeInteger(o.expiresAt) && typeof o.grantId === "string")) return null;
  return o;
}

class ControlError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// ---- the read-only-mount rule (CP10 M1) ---------------------------------------------------------------------------------------
// ONE rule, two callers: the cloud (apps/cloud/src/commissioningAuthority.ts, mountIsReadOnly) decides whether to accept a grant with it, and this
// controller applies it to what it has just mounted before it reports success. The controller ships as plain files and cannot import TypeScript, and
// the install manifest lists exactly two controller files, so the function is kept here and in the cloud file as a pair that tests/mount-rule-shared.test.js
// holds identical (real /proc/self/mountinfo fixtures plus a differential run over generated tables). A change to one without the other fails that test.
// The best-matching mount point (longest prefix) of `dir` must show "ro" in BOTH the per-mount options (field 6) and the superblock options (after " - ").
function mountIsReadOnly(dir, mountInfo) {
  let best = null;
  for (const line of mountInfo.split("\n")) {
    const parts = line.split(" ");
    const dash = parts.indexOf("-");
    if (parts.length < 7 || dash < 6) continue;
    const mountPoint = (parts[4] ?? "").replace(/\\040/g, " ");
    if (!(dir === mountPoint || dir.startsWith(mountPoint.endsWith("/") ? mountPoint : `${mountPoint}/`))) continue;
    const ro = (parts[5] ?? "").split(",").includes("ro") && (parts[dash + 3] ?? "").split(",").includes("ro");
    if (best == null || mountPoint.length >= best.mountPoint.length) best = { mountPoint, ro };
  }
  return best?.ro === true;
}
// True when `dir` itself is a mount point (not merely below one).
function isMountPoint(dir, mountInfo) {
  for (const line of mountInfo.split("\n")) {
    const parts = line.split(" ");
    const dash = parts.indexOf("-");
    if (parts.length < 7 || dash < 6) continue;
    if ((parts[4] ?? "").replace(/\\040/g, " ") === dir) return true;
  }
  return false;
}
// The real mount host: fixed absolute tools, no shell, no inherited environment, bounded time. Tests inject a fake with the same five functions.
function realMountOps(spawn = spawnSync) {
  const run = (args) => { const r = spawn(args[0], args.slice(1), { stdio: ["ignore", "ignore", "ignore"], timeout: 20_000, env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C" } }); return r.status === null ? 99 : r.status; };
  return {
    mountTmpfs: (dir) => run(["/usr/bin/mount", "-t", "tmpfs", "-o", "nosuid,nodev,noexec,size=1m,mode=0755", "nusa-commissioning", dir]),
    remount: (dir, mode) => run(["/usr/bin/mount", "-o", `remount,${mode === "ro" ? "ro" : "rw"}`, dir]),
    // CP11: ONE plain bind of an already read-only mount. Never `-o bind,ro`, never a bind followed by a remount: the propagation must see ro from the start.
    bind: (src, dst) => run(["/usr/bin/mount", "--bind", src, dst]),
    umount: (dir) => run(["/usr/bin/umount", dir]),
    mountinfo: () => fs.readFileSync("/proc/self/mountinfo", "utf8"),
  };
}
const GRANT_MOUNT_STUCK_NAME = "grant-mount-stuck";

// ---- safe file primitives ---------------------------------------------------------------------------------------
// A directory the controller writes into must be a real directory (not a symlink), owned by the expected user and not
// writable by group or others. Files are opened with O_NOFOLLOW and created with O_EXCL under a random name.
function assertSafeDir(fsx, dir, uid, { exactMode, ancestors = false } = {}) {
  // With ancestors, every parent up to / must also be a real directory owned by root (or uid) and not writable by group or
  // others, so nobody but root can swap a path component between the check and the use (no TOCTOU without root).
  if (ancestors) {
    for (let d = path.dirname(dir); ; d = path.dirname(d)) {
      let a;
      try { a = fsx.lstatSync(d); } catch { throw new ControlError("UNSAFE_PATH", `${d} is missing`); }
      if (a.isSymbolicLink() || !a.isDirectory() || (a.uid !== 0 && a.uid !== uid) || (a.mode & 0o022) !== 0) throw new ControlError("UNSAFE_PATH", `ancestor ${d} is not a root-owned, non-writable real directory`);
      if (d === path.dirname(d)) break;
    }
  }
  let st;
  try { st = fsx.lstatSync(dir); } catch { throw new ControlError("UNSAFE_PATH", `${dir} is missing`); }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new ControlError("UNSAFE_PATH", `${dir} is not a real directory`);
  if (st.uid !== uid) throw new ControlError("UNSAFE_PATH", `${dir} is not owned by uid ${uid}`);
  if ((st.mode & 0o022) !== 0) throw new ControlError("UNSAFE_PATH", `${dir} is writable by group or others`);
  if (exactMode !== undefined && (st.mode & 0o777) !== exactMode) throw new ControlError("UNSAFE_PATH", `${dir} mode is not ${exactMode.toString(8)}`);
}
function readNoFollow(fsx, file) {
  const fd = fsx.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const st = fsx.fstatSync(fd);
    if (!st.isFile()) throw new ControlError("UNSAFE_PATH", `${file} is not a regular file`);
    return fsx.readFileSync(fd, "utf8");
  } finally { fsx.closeSync(fd); }
}
function atomicWrite(fsx, dir, target, text, mode) {
  const tmp = path.join(dir, `.${path.basename(target)}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
  const fd = fsx.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, mode);
  try {
    fsx.writeSync(fd, text);
    fsx.fsyncSync(fd);
  } catch (e) { fsx.closeSync(fd); try { fsx.unlinkSync(tmp); } catch { /* best effort */ } throw e; }
  fsx.closeSync(fd);
  try { fsx.renameSync(tmp, target); } catch (e) { try { fsx.unlinkSync(tmp); } catch { /* best effort */ } throw e; }
  const dfd = fsx.openSync(dir, fs.constants.O_RDONLY);
  try { fsx.fsyncSync(dfd); } finally { fsx.closeSync(dfd); }
}

// ---- state file -------------------------------------------------------------------------------------------------
function validateState(s) {
  const fail = (why) => { throw new ControlError("STATE_INVALID", why); };
  if (s === null || typeof s !== "object" || Array.isArray(s)) fail("not an object");
  const allowed = new Set(["schemaVersion", "version", "desired", "active", "adopted", "proven", "attempt", "grant", "intent"]);
  for (const k of Object.keys(s)) if (!allowed.has(k)) fail(`unknown field ${k}`);
  if (s.schemaVersion !== SCHEMA_VERSION) fail("schema version");
  if (!Number.isSafeInteger(s.version) || s.version < 1) fail("version");
  if (!MODES.includes(s.desired)) fail("desired");
  if (s.active !== null && !(typeof s.active === "string" && SHA.test(s.active))) fail("active");
  if (typeof s.adopted !== "boolean") fail("adopted");
  if (!Array.isArray(s.proven) || !s.proven.every((p) => p && SHA.test(p.sha) && typeof p.evidence === "string" && p.evidence.length > 0 && p.evidence.length <= 200)) fail("proven");
  if (s.attempt !== null) fail("attempt (not supported in this version)");
  if (s.grant !== null) fail("grant (orders are not available in this version)");
  if (s.desired === "PAPER_ORDERS") fail("PAPER_ORDERS is not available in this version");
  if (s.intent !== null) {
    const i = s.intent;
    if (!(i && ["stop", "collect", "release"].includes(i.verb) && Number.isSafeInteger(i.version) && Number.isSafeInteger(i.at))) fail("intent");
    if (i.verb === "collect" && !(i.owner && Number.isSafeInteger(i.owner.pid) && typeof i.owner.ident === "string" && i.owner.ident.length > 0 && typeof i.owner.bootId === "string" && i.owner.bootId.length > 0 && Number.isSafeInteger(i.owner.atMono))) fail("collect intent needs an owner (pid, ident, bootId, atMono)");
    if (i.verb === "release") {
      const owner = i.owner;
      if (!(typeof i.runId === "string" && /^[0-9a-f]{32}$/.test(i.runId) && SHA.test(i.from) && SHA.test(i.to) && i.from !== i.to && RELEASE_PHASES.includes(i.phase))) fail("release intent needs runId, from, to and a known phase");
      if (!(owner && Number.isSafeInteger(owner.pid) && typeof owner.ident === "string" && owner.ident.length > 0 && typeof owner.bootId === "string" && owner.bootId.length > 0 && Number.isSafeInteger(owner.atMono))) fail("release intent needs an owner (pid, ident, bootId, atMono)");
    }
  }
  return s;
}

function stateStore(fsx, stateDir, uid, ancestors = false) {
  const file = path.join(stateDir, "state.json");
  const read = () => {
    try { assertSafeDir(fsx, stateDir, uid, { exactMode: 0o700, ancestors }); } catch (e) { return { ok: false, reason: `STATE_DIR_UNSAFE:${e.message}` }; }
    let text;
    try { text = readNoFollow(fsx, file); } catch (e) {
      if (e.code === "ENOENT") return { ok: false, reason: "STATE_MISSING" };
      return { ok: false, reason: e.code === "UNSAFE_PATH" || e.code === "ELOOP" ? "STATE_UNSAFE" : "STATE_UNREADABLE" };
    }
    try { return { ok: true, state: validateState(JSON.parse(text)) }; } catch (e) { return { ok: false, reason: e.code === "STATE_INVALID" ? `STATE_INVALID:${e.message}` : "STATE_NOT_JSON" }; }
  };
  // Compare-and-swap: the current file must be valid AND at exactly prevVersion, and the new version must be one more.
  // A missing, corrupt or replaced file is never overwritten here (only create() can make the first file).
  const write = (prevVersion, next) => {
    validateState(next);
    if (next.version !== prevVersion + 1) throw new ControlError("STATE_VERSION", "version must increase by exactly one");
    const now = read();
    if (!now.ok) throw new ControlError("STATE_CONFLICT", `refusing to write over ${now.reason}`);
    if (now.state.version !== prevVersion) throw new ControlError("STATE_CONFLICT", "state changed underneath");
    atomicWrite(fsx, stateDir, file, `${JSON.stringify(next, null, 2)}\n`, 0o600);
    return next;
  };
  const create = (first) => {
    validateState(first);
    assertSafeDir(fsx, stateDir, uid, { exactMode: 0o700, ancestors });
    const fd = fsx.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { fsx.writeSync(fd, `${JSON.stringify(first, null, 2)}\n`); fsx.fsyncSync(fd); } finally { fsx.closeSync(fd); }
    const dfd = fsx.openSync(stateDir, fs.constants.O_RDONLY);
    try { fsx.fsyncSync(dfd); } finally { fsx.closeSync(dfd); }
  };
  // Leftover temp files from an interrupted write are moved aside, never used.
  const quarantineTemps = () => {
    let moved = 0;
    for (const name of fsx.readdirSync(stateDir)) if (/^\.state\.json\..*\.tmp$/.test(name)) { fsx.renameSync(path.join(stateDir, name), path.join(stateDir, `quarantine-${name.slice(1)}`)); moved += 1; }
    return moved;
  };
  return { file, read, write, create, quarantineTemps };
}

function writeModeFile(fsx, modeFile, mode, uid, ancestors = false) {
  if (mode !== "COLLECT_ONLY") throw new ControlError("MODE_REFUSED", `mode ${mode} cannot be written`);
  const dir = path.dirname(modeFile);
  assertSafeDir(fsx, dir, uid, { ancestors });
  try { const st = fsx.lstatSync(modeFile); if (st.isSymbolicLink() || !st.isFile()) throw new ControlError("UNSAFE_PATH", `${modeFile} is not a regular file`); } catch (e) { if (e.code !== "ENOENT") throw e; }
  atomicWrite(fsx, dir, modeFile, `NUSA_RUN_MODE=${mode}\n`, 0o644);
}

// CP4b D5 (owner decision 2026-12-02, option 1; ADR-RISK-20261202-COMMISSIONING-D5-GRANT-TO-RUN-MODE): the ONLY writer of the commissioning order
// mode. writeModeFile above still refuses everything but COLLECT_ONLY, and the state file still cannot represent PAPER_ORDERS: the order mode lives
// only in this mode file, only together with a live valid grant of the same id, and only until stop, collect, expiry, reboot or a crash end it.
const ORDER_MODE_RE = /^NUSA_RUN_MODE=PAPER_ORDERS\nNUSA_COMMISSIONING_GRANT_ID=([0-9a-f]{32})\n$/;
// A close-only grant is issued already expired, so its order mode is bounded by this window after issue instead (one closing order needs no more).
const CLOSE_ONLY_ORDER_MODE_MS = 60 * 60 * 1000;
function writeCommissioningModeFile(fsx, modeFile, grantId, uid, ancestors = false) {
  if (!/^[0-9a-f]{32}$/.test(String(grantId))) throw new ControlError("MODE_REFUSED", "the commissioning order mode needs a grant id");
  const dir = path.dirname(modeFile);
  assertSafeDir(fsx, dir, uid, { ancestors });
  try { const st = fsx.lstatSync(modeFile); if (st.isSymbolicLink() || !st.isFile()) throw new ControlError("UNSAFE_PATH", `${modeFile} is not a regular file`); } catch (e) { if (e.code !== "ENOENT") throw e; }
  atomicWrite(fsx, dir, modeFile, `NUSA_RUN_MODE=PAPER_ORDERS\nNUSA_COMMISSIONING_GRANT_ID=${grantId}\n`, 0o644);
}

// ---- systemd and process identity -------------------------------------------------------------------------------
function unitState(sys, unit) {
  const active = sys(["is-active", "--quiet", unit]);
  const enabled = sys(["is-enabled", "--quiet", unit]);
  return {
    active: active === 0 ? "active" : active === 3 || active === 4 ? "inactive" : `unknown:${active}`,
    enabled: enabled === 0 ? "enabled" : enabled === 1 || enabled === 4 ? "disabled" : `unknown:${enabled}`,
  };
}
function stopAll(sys) {
  const problems = [];
  for (const unit of UNITS) {
    let rc;
    try { rc = sys(["disable", unit]); } catch { rc = 99; }
    if (rc !== 0) problems.push(`${unit}:disable-failed`);
    try { rc = sys(["stop", unit]); } catch { rc = 99; }
    if (rc !== 0) problems.push(`${unit}:stop-failed`);
  }
  for (const unit of UNITS) {
    let st;
    try { st = unitState(sys, unit); } catch { st = { active: "unknown:throw", enabled: "unknown:throw" }; }
    if (st.active !== "inactive") problems.push(`${unit}:${st.active}`);
    if (BOOT_UNITS.includes(unit) && st.enabled !== "disabled") problems.push(`${unit}:${st.enabled}`);
  }
  return problems;
}

// The /health answer counts only if it is bound to its sender: the controller opens the TCP connection itself, finds the
// SERVER side of that very connection in the kernel socket tables (IPv4 and IPv6), resolves the process holding it and
// requires that process to be in the nusa.service cgroup, all while the connection is open and before the answer is read.
// A stale or foreign process on the port, or a listener swapped between checks, can therefore never pass.
async function verifyRuntime(deps, cfg, expectedSha, expectedMode) {
  let r; let error = null;
  try { r = await deps.identifiedHealth(cfg.healthPort); } catch (e) { r = null; error = e; }
  // The diagnostics survive every failure path: the identification record, or the connection/response error with its record.
  const diag = (r && r.diag) || (error && error.diag) || null;
  if (!r || !Array.isArray(r.ownerPids) || r.ownerPids.length === 0) return { ok: false, reason: "SENDER_UNKNOWN", ...(diag ? { diag } : {}), ...(error ? { error: String(error.message || error).slice(0, 120) } : {}) };
  const withDiag = (o) => ({ ...o, ...(diag ? { diag } : {}) });
  for (const pid of r.ownerPids) {
    let cg;
    try { cg = deps.cgroupOf(pid); } catch { cg = null; }
    if (typeof cg !== "string" || !cg.split("\n").some((line) => line.endsWith(`/${RUNTIME_UNIT}`))) return withDiag({ ok: false, reason: "FOREIGN_SENDER", pid });
  }
  const h = r.body;
  if (!h || !h.runtime) return withDiag({ ok: false, reason: "HEALTH_UNAVAILABLE" });
  if (h.runtime.sourceCommitSha !== expectedSha) return withDiag({ ok: false, reason: "BUILD_MISMATCH", seen: h.runtime.sourceCommitSha });
  if (h.runtime.runMode !== expectedMode) return withDiag({ ok: false, reason: "MODE_MISMATCH", seen: h.runtime.runMode });
  return { ok: true };
}

// Only "no answer yet" can be a start in progress; any answer from a sender that identified itself with another build or
// any other mode is wrong at once. Used by collect and verify alike.
const NO_ANSWER_REASONS = Object.freeze(["HEALTH_UNAVAILABLE", "SENDER_UNKNOWN"]);
const isWrongAnswer = (v) => !v.ok && !NO_ANSWER_REASONS.includes(v.reason);

// ---- verbs ------------------------------------------------------------------------------------------------------
function makeController(deps) {
  const cfg = { ...DEFAULTS, ...(deps.config || {}) };
  // A grant directory that is not the default gets a sibling stage path of its own, so a test (or another host layout) never touches the real stage path.
  if (!(deps.config && deps.config.grantStageDir)) cfg.grantStageDir = cfg.grantDir === DEFAULTS.grantDir ? DEFAULTS.grantStageDir : `${cfg.grantDir}-stage`;
  const fsx = deps.fs || fs;
  const sys = deps.systemctl;
  const now = deps.now || (() => Date.now());
  const monotonic = deps.monotonic || (() => Number(process.hrtime.bigint() / 1_000_000n));
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const store = stateStore(fsx, cfg.stateDir, cfg.expectedUid, cfg.checkAncestors);
  const modeWrite = () => writeModeFile(fsx, cfg.modeFile, "COLLECT_ONLY", cfg.expectedUid, cfg.checkAncestors);
  const currentSha = () => { try { const t = fsx.readlinkSync(cfg.currentLink); const sha = path.basename(t); return SHA.test(sha) ? sha : null; } catch { return null; } };
  // True when any owned unit is active, or a unit that starts by itself is still enabled: either needs the verified stop.
  const anyOwnedUnitRunning = () => UNITS.some((u) => { try { const st = unitState(sys, u); return st.active !== "inactive" || (BOOT_UNITS.includes(u) && st.enabled !== "disabled"); } catch { return true; } });
  // A collect is "in flight" only while the process that wrote the intent is still the same process (pid and start time), in
  // the same boot, and the intent is younger than the start ceiling plus a margin. Anything else is a stale intent.
  const collectInFlight = (intent) => {
    if (!intent || intent.verb !== "collect" || !intent.owner) return false;
    try {
      if (intent.owner.bootId !== deps.bootId()) return false;
      if (deps.processIdentity(intent.owner.pid) !== intent.owner.ident) return false;
    } catch { return false; }
    // Same boot, so the monotonic clock is comparable across processes; the wall clock plays no part.
    const age = monotonic() - intent.owner.atMono;
    return age >= 0 && age <= cfg.startCeilingMs + 60_000;
  };
  // Gate denial: stop what is running, disable what would start by itself, and leave inactive units alone (a stop on a unit
  // with a queued start job is avoided; the failed gate already fails that job).
  const gateStop = () => {
    const problems = [];
    for (const unit of UNITS) {
      let st;
      try { st = unitState(sys, unit); } catch { st = { active: "unknown:throw", enabled: "unknown:throw" }; }
      if (BOOT_UNITS.includes(unit) && st.enabled !== "disabled") { let rc; try { rc = sys(["disable", unit]); } catch { rc = 99; } if (rc !== 0) problems.push(`${unit}:disable-failed`); }
      if (st.active !== "inactive") { let rc; try { rc = sys(["stop", unit]); } catch { rc = 99; } if (rc !== 0) problems.push(`${unit}:stop-failed`); }
    }
    for (const unit of UNITS) {
      let st;
      try { st = unitState(sys, unit); } catch { st = { active: "unknown:throw", enabled: "unknown:throw" }; }
      if (st.active !== "inactive") problems.push(`${unit}:${st.active}`);
      if (BOOT_UNITS.includes(unit) && st.enabled !== "disabled") problems.push(`${unit}:${st.enabled}`);
    }
    return problems;
  };
  // Orders end first: the grant is removed and a commissioning order mode in the mode file is put back to COLLECT_ONLY, whatever stops the host.
  const scrubOrderMode = () => {
    const problems = [];
    try { problems.push(...removeGrant()); } catch { problems.push("grant-scrub-failed"); }
    try { if (readHostMode().kind === "ORDERS") modeWrite(); } catch { problems.push("mode-not-restored"); }
    return problems;
  };
  const stoppedResult = (code, extra = {}) => { scrubOrderMode(); const problems = stopAll(sys); return { ok: false, code, stopped: problems.length === 0, problems, ...extra }; };
  // The mode file as the controller reads it: COLLECT_ONLY, the commissioning order mode (with its grant id), or something else.
  const readHostMode = () => {
    let text; try { text = readNoFollow(fsx, cfg.modeFile); } catch { return { kind: "UNREADABLE" }; }
    if (text === "NUSA_RUN_MODE=COLLECT_ONLY\n") return { kind: "COLLECT_ONLY" };
    const m = ORDER_MODE_RE.exec(text);
    return m ? { kind: "ORDERS", grantId: m[1] } : { kind: "OTHER" };
  };
  // A grant that still justifies the order mode: exactly one grant file, of this id, intact, of this boot, and not past its deadline.
  const liveOrderGrant = (grantId) => {
    const l = listGrantDir();
    if (!l.ok) return { ok: false, why: "GRANT_DIR_UNREADABLE" };
    const names = l.names.filter((n) => /^grant-/.test(n));
    if (names.length !== 1 || names[0] !== `grant-${grantId}.json`) return { ok: false, why: "GRANT_NOT_ONE_OF_THIS_ID" };
    let g = null; try { g = parseGrantText(readNoFollow(fsx, path.join(grantDir, names[0]))); } catch { g = null; }
    if (!g || g.grantId !== grantId) return { ok: false, why: "GRANT_INTEGRITY" };
    let boot = null; try { boot = deps.bootId(); } catch { boot = null; }
    if (boot === null || g.bootId !== boot) return { ok: false, why: "GRANT_OTHER_BOOT" };
    let t; try { t = now(); } catch { t = NaN; }
    const deadline = g.expiresAt === g.issuedAt ? g.issuedAt + CLOSE_ONLY_ORDER_MODE_MS : g.expiresAt;
    if (!Number.isSafeInteger(t) || t < g.issuedAt) return { ok: false, why: "CLOCK" };
    if (t > deadline) return { ok: false, why: "GRANT_EXPIRED" };
    return { ok: true, grant: g, deadline };
  };
  // The mode the runtime must report right now: the commissioning order mode only while its grant is live, otherwise COLLECT_ONLY.
  const expectedRuntimeMode = () => { const m = readHostMode(); return m.kind === "ORDERS" && liveOrderGrant(m.grantId).ok ? "PAPER_ORDERS" : "COLLECT_ONLY"; };

  // ---- volatile control files: the stop marker and the single-use start grant (design C4 sections 3.1 and 3.4) ----------
  const markerFile = path.join(cfg.runDir, "stop-requested");
  const grantFile = path.join(cfg.runDir, "start-grant");
  const unlinkQuiet = (f) => { try { fsx.unlinkSync(f); } catch { /* best effort */ } };
  const peek = (file) => { try { return { exists: true, text: readNoFollow(fsx, file) }; } catch (e) { if (e.code === "ENOENT" || e.code === "ENOTDIR") return { exists: false }; return { exists: true, text: null }; } };
  // An unreadable or unsafe marker still counts as a marker (fail closed).
  const markerState = () => { const m = peek(markerFile); if (!m.exists) return { present: false, rec: null }; let rec = null; try { rec = JSON.parse(m.text); } catch { rec = null; } return { present: true, rec }; };
  const markerLive = (rec) => { try { return !!(rec && Number.isSafeInteger(rec.pid) && typeof rec.ident === "string" && deps.processIdentity(rec.pid) === rec.ident); } catch { return false; } };
  const exclusiveWrite = (file, obj) => {
    assertSafeDir(fsx, cfg.runDir, cfg.expectedUid, { exactMode: 0o700 });
    const fd = fsx.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { fsx.writeSync(fd, `${JSON.stringify(obj)}\n`); fsx.fsyncSync(fd); } finally { fsx.closeSync(fd); }
  };
  // `stop` creates the marker first (O_EXCL; an existing marker is joined, never replaced).
  const createMarker = () => {
    try { const me = deps.selfIdentity(); exclusiveWrite(markerFile, { pid: me.pid, ident: me.ident, createdAt: now() }); return true; } catch (e) { return e.code === "EEXIST"; }
  };
  // A grant is one file per permitted start (start-grant.1, start-grant.2). A gate CLAIMS a start by renaming one slot file: rename is
  // atomic, so of two gates racing for the same slot exactly one wins and the other gets ENOENT. The count can never be exceeded.
  const clearGrants = () => { try { for (const n of fsx.readdirSync(cfg.runDir)) if (n.startsWith("start-grant")) unlinkQuiet(path.join(cfg.runDir, n)); } catch { /* best effort */ } };
  const writeGrant = (intent, phase, sha, { uses = 1, ttlMs = cfg.grantTtlMs } = {}) => {
    if (!(uses === 1 || uses === 2)) throw new ControlError("GRANT_USES", String(uses));
    clearGrants();
    const me = deps.selfIdentity();
    const at = monotonic();
    const rec = { runId: intent.runId, phase, sha, pid: me.pid, ident: me.ident, bootId: deps.bootId(), atMono: at, expiresAtMono: at + ttlMs };
    for (let n = 1; n <= uses; n += 1) exclusiveWrite(`${grantFile}.${n}`, rec);
  };
  // The gate's check of a release start: every condition must hold, and the grant is consumed (deleted) when it permits.
  const takeGrant = (s) => {
    const no = (why) => ({ ok: false, why });
    let slots = [];
    try { slots = fsx.readdirSync(cfg.runDir).filter((n) => /^start-grant\.[12]$/.test(n)).sort(); } catch { slots = []; }
    if (slots.length === 0) return no("NO_GRANT");
    const g = peek(path.join(cfg.runDir, slots[0]));
    if (!g.exists) return no("NO_GRANT");
    let rec;
    try { rec = JSON.parse(g.text); } catch { return no("GRANT_UNREADABLE"); }
    const i = s.intent;
    if (!rec || typeof rec !== "object" || !i || i.verb !== "release") return no("NO_RELEASE_INTENT");
    if (rec.runId !== i.runId) return no("WRONG_RUN");
    if (!["STARTING_NEW", "STARTING_OLD", "ACTIVATING"].includes(i.phase) || rec.phase !== i.phase) return no("WRONG_PHASE");
    const expected = i.phase === "STARTING_OLD" ? i.from : i.to;
    // While the helper activates, the helper swaps the link before its restarts: the link must already be the new build and the
    // record must still say the old one (it is only advanced after the controller's own verification).
    const recordOk = i.phase === "ACTIVATING" ? s.active === i.from : rec.sha === s.active;
    if (rec.sha !== expected || rec.sha !== currentSha() || !recordOk) return no("WRONG_BUILD");
    try { if (rec.bootId !== deps.bootId()) return no("OTHER_BOOT"); } catch { return no("OTHER_BOOT"); }
    const at = monotonic();
    if (!(Number.isFinite(rec.atMono) && Number.isFinite(rec.expiresAtMono) && at >= rec.atMono && at <= rec.expiresAtMono)) return no("EXPIRED");
    if (!(rec.pid === i.owner.pid && rec.ident === i.owner.ident)) return no("WRONG_OWNER");
    let alive = false; let isRelease = false; let holdsLock = false;
    try { alive = deps.processIdentity(rec.pid) === rec.ident; } catch { alive = false; }
    try { isRelease = !!(deps.cmdlineIsRelease && deps.cmdlineIsRelease(rec.pid)); } catch { isRelease = false; }
    try { holdsLock = !!(deps.lockHeldBy && deps.lockHeldBy(rec.pid)); } catch { holdsLock = false; }
    if (!alive) return no("OWNER_GONE");
    if (!isRelease) return no("OWNER_NOT_RELEASE");
    if (!holdsLock) return no("OWNER_NOT_HOLDING_LOCK");
    // Claim one start by an atomic rename of a slot file. Losing the race on every slot means the grant is used up.
    let claimed = false;
    for (const n of slots) {
      const from = path.join(cfg.runDir, n);
      try { fsx.renameSync(from, `${from}.used-${process.pid}`); claimed = true; break; } catch (e) { if (e && e.code === "ENOENT") continue; return no("GRANT_NOT_CONSUMED"); }
    }
    if (!claimed) return no("NO_GRANT");
    // A stop marker that appeared between the gate's first check and this claim still denies the start (the claimed slot is lost: fail closed).
    if (markerState().present) return no("STOP_REQUESTED_DURING_START");
    return { ok: true };
  };
  const swapLink = (sha) => {
    const dest = path.join(cfg.releasesDir, sha);
    const st = fsx.lstatSync(dest);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new ControlError("RELEASE_NOT_STAGED", dest);
    const tmp = `${cfg.currentLink}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
    fsx.symlinkSync(dest, tmp);
    try { fsx.renameSync(tmp, cfg.currentLink); } catch (e) { try { fsx.unlinkSync(tmp); } catch { /* best effort */ } throw e; }
  };

  // Recovery of a release intent whose process is gone (design C4 section 3.2). Called only with the controller lock held, so no
  // live release can exist. It never moves forward and never starts anything: it ends STOPPED on the previous build, or STOPPED
  // with the link untouched and active=null when the facts match no allowed combination.
  const recoverRelease = () => {
    const r = store.read();
    if (!r.ok || !r.state.intent || r.state.intent.verb !== "release") return { recovered: false };
    const s = r.state; const i = s.intent; const link = currentSha();
    const problems = stopAll(sys);
    if (problems.length > 0) return { recovered: true, ok: false, code: "STOPPED_UNCONFIRMED", problems };
    const both = (a, b) => (link === a || link === b);
    let combo;
    switch (i.phase) {
      case "PREPARED": case "UNITS_STOPPED": case "STARTING_OLD": combo = link === i.from && s.active === i.from; break;
      case "SWAPPING": case "ACTIVATING": combo = both(i.from, i.to) && s.active === i.from; break;
      // From SWAPPED on, link and record may each be either of the two known builds (a crash between the two writes of this very
      // recovery leaves exactly such a pair, and running the recovery again must reach the same end).
      case "SWAPPED": case "STARTING_NEW": case "ROLLING_BACK": combo = both(i.from, i.to) && (s.active === i.from || s.active === i.to); break;
      default: combo = false;
    }
    try {
      clearGrants();
      if (!combo) {
        store.write(s.version, { ...s, version: s.version + 1, desired: "STOPPED", active: null, intent: null });
        return { recovered: true, ok: true, code: "RECOVERY_UNKNOWN", detail: `phase ${i.phase} link ${link} active ${s.active}; the link was left untouched` };
      }
      if (link !== i.from) swapLink(i.from);
      store.write(s.version, { ...s, version: s.version + 1, desired: "STOPPED", active: i.from, intent: null });
      return { recovered: true, ok: true, code: "RECOVERED_STOPPED" };
    } catch (e) { return { recovered: true, ok: false, code: "RECOVERY_FAILED", detail: String(e.code || e.message).slice(0, 120) }; }
  };

  // ---- maintenance window (volatile, root-only, in the run directory: a reboot erases it) ---------------------------------------
  const windowFile = path.join(cfg.runDir, "maintenance");
  const maxWindowMs = Number.isSafeInteger(cfg.maintenanceMaxMs) && cfg.maintenanceMaxMs > 0 ? cfg.maintenanceMaxMs : 60 * 60 * 1000;
  // The window that is in force RIGHT NOW, or null. Anything unreadable, malformed, from another boot, not yet begun, expired, longer
  // than the hard limit, or with an expiry further away than the limit (a clock set back) is NOT a window: today's behaviour applies.
  const openWindow = () => {
    const m = peek(windowFile);
    if (!m.exists || m.text == null) return null;
    let rec; try { rec = JSON.parse(m.text); } catch { return null; }
    if (!rec || typeof rec !== "object" || !SHA.test(String(rec.sha)) || typeof rec.bootId !== "string" || !Number.isSafeInteger(rec.beginsAtMs) || !Number.isSafeInteger(rec.expiresAtMs)) return null;
    if (rec.expiresAtMs - rec.beginsAtMs > maxWindowMs) return null;
    let boot; try { boot = deps.bootId(); } catch { return null; }
    if (rec.bootId !== boot) return null;
    const t = now();
    if (!(rec.beginsAtMs <= t && t < rec.expiresAtMs && rec.expiresAtMs - t <= maxWindowMs)) return null;
    return rec;
  };
  const clearWindow = () => unlinkQuiet(windowFile);
  const ordersOffSafe = async () => { try { return !!(deps.ordersOff && (await deps.ordersOff())); } catch { return false; } };
  const maintenance = async (action, sha) => {
    if (action !== "begin" && action !== "end") return { ok: false, code: "MAINTENANCE_BAD_ACTION" };
    if (!SHA.test(String(sha))) return { ok: false, code: action === "begin" ? "MAINTENANCE_REFUSED" : "MAINTENANCE_END_REFUSED", reason: "BAD_SHA" };
    const refuse = (reason, detail) => ({ ok: false, code: "MAINTENANCE_REFUSED", reason, ...(detail ? { detail } : {}) });
    if (action === "end") {
      const w = openWindow();
      const present = peek(windowFile).exists;
      // Only the run that began a window ends it. A leftover, expired or unreadable file is removed by anyone (it is no window).
      if (w && w.sha !== sha) return { ok: false, code: "MAINTENANCE_END_REFUSED", reason: "OTHER_RUN" };
      if (present) clearWindow();
      return { ok: true, code: present ? "MAINTENANCE_ENDED" : "MAINTENANCE_NONE" };
    }
    // begin: nothing is started, stopped or restarted. It only records that a bounded step is about to run.
    if (markerState().present) return refuse("STOP_REQUESTED");
    const rec = recoverRelease();
    if (rec.recovered) return refuse("RELEASE_RECOVERY_RAN", rec.code);
    const r0 = store.read();
    if (!r0.ok) return refuse(r0.reason);
    const cur = r0.state;
    if (cur.desired !== "COLLECT_ONLY") return refuse("NOT_COLLECT_ONLY");
    if (cur.intent !== null) return refuse("INTENT_PENDING");
    if (!cur.active || currentSha() !== cur.active) return refuse("ACTIVE_MISMATCH");
    if (openWindow()) return refuse("WINDOW_ALREADY_OPEN");
    if (!(await ordersOffSafe())) return refuse("ORDERS_NOT_OFF");
    const v = await verifyRuntime(deps, cfg, cur.active, "COLLECT_ONLY");
    if (!v.ok) return refuse("RUNTIME_NOT_VERIFIED", v.reason);
    let boot; try { boot = deps.bootId(); } catch { return refuse("BOOT_ID_UNAVAILABLE"); }
    clearWindow(); // an expired, foreign or unreadable leftover is removed before the new window is written
    const t = now();
    try { exclusiveWrite(windowFile, { sha, bootId: boot, beginsAtMs: t, expiresAtMs: t + maxWindowMs }); } catch (e) { return refuse("WINDOW_WRITE_FAILED", String(e.code || e.message).slice(0, 80)); }
    return { ok: true, code: "MAINTENANCE_BEGUN", sha, expiresAtMs: t + maxWindowMs };
  };

  const status = async () => {
    const r = store.read();
    const units = Object.fromEntries(UNITS.map((u) => [u, unitState(sys, u)]));
    const runtime = r.ok && r.state.active ? await verifyRuntime(deps, cfg, r.state.active, expectedRuntimeMode()) : null;
    return { ok: true, state: r.ok ? r.state : null, stateProblem: r.ok ? null : r.reason, current: currentSha(), units, runtime, stopMarker: markerState().present };
  };

  // stop never depends on the state file: it records a "stop" intent first when it can (so a concurrent gate sees a command in
  // progress), always stops the units, and records STOPPED afterwards if it can.
  const stop = async () => {
    const markerCreated = createMarker();
    const grantProblems = [...removeGrant(), ...(() => { try { if (readHostMode().kind === "ORDERS") modeWrite(); return []; } catch { return ["mode-not-restored"]; } })()]; // orders end first: the grant is removed and the mode put back before anything else
    clearWindow(); // a stop request ends any maintenance window at once
    recoverRelease(); // repairs link and record of an interrupted release; the stop below goes on whatever it says
    let r = store.read();
    if (r.ok) { try { store.write(r.state.version, { ...r.state, version: r.state.version + 1, intent: { verb: "stop", version: r.state.version + 1, at: now() } }); } catch { /* the stop goes on without the marker */ } }
    const problems = [...stopAll(sys), ...grantProblems];
    let stateRecorded = false;
    let stateProblem = null;
    r = store.read();
    if (r.ok) {
      try { store.write(r.state.version, { ...r.state, version: r.state.version + 1, desired: "STOPPED", intent: null }); stateRecorded = true; } catch (e) { stateProblem = e.code || "STATE_WRITE_FAILED"; }
    } else stateProblem = r.reason;
    if (problems.length > 0) return { ok: false, code: "STOP_NOT_CONFIRMED", problems, stateRecorded, stateProblem };
    // State first, marker second: a crash between the two leaves a marker with a STOPPED record, which is harmless.
    if (stateRecorded && markerCreated) unlinkQuiet(markerFile);
    return { ok: stateRecorded, code: stateRecorded ? "STOPPED" : "STOPPED_STATE_NOT_RECORDED", stateRecorded, stateProblem };
  };

  const collect = async () => {
    // A refused collect changes nothing when the host is already stopped; if owned units are running in a state the
    // controller cannot vouch for (invalid record, other build, unproven build), it stops them instead of leaving them.
    const refuse = (code, detail) => (anyOwnedUnitRunning() ? stoppedResult(code, { detail }) : { ok: false, code, detail });
    const grantLeft = removeGrant(); // collect ends orders: any live grant goes first
    if (grantLeft.length > 0) return stoppedResult("GRANT_NOT_REMOVED", { detail: grantLeft.join(",") });
    const rec = recoverRelease();
    if (rec.recovered && !rec.ok) return { ok: false, code: rec.code, problems: rec.problems, detail: rec.detail };
    // An explicit collect by the owner may clear a LEFTOVER stop marker, only when no live process matches it and the record says STOPPED.
    const mk = markerState();
    if (mk.present) {
      if (markerLive(mk.rec)) return refuse("STOP_IN_PROGRESS");
      const rs = store.read();
      if (!(rs.ok && rs.state.desired === "STOPPED" && rs.state.intent === null)) return refuse("STOP_MARKER_STATE_NOT_STOPPED", "run stop first; a leftover marker is only cleared when the record says STOPPED");
      unlinkQuiet(markerFile);
    }
    const r2 = store.read();
    if (!r2.ok) return refuse(r2.reason, "only status and stop are allowed while the state file is not valid");
    const s = r2.state;
    const cur = currentSha();
    if (!s.active || cur !== s.active) return refuse("ACTIVE_MISMATCH", `state active=${s.active} current=${cur}`);
    if (!s.adopted && !s.proven.some((p) => p.sha === s.active)) return refuse("ACTIVE_NOT_PROVEN");
    let intentState;
    try {
      const me = deps.selfIdentity();
      intentState = store.write(s.version, { ...s, version: s.version + 1, intent: { verb: "collect", version: s.version + 1, at: now(), owner: { pid: me.pid, ident: me.ident, bootId: deps.bootId(), atMono: monotonic() } } });
    } catch (e) { return { ok: false, code: e.code || "STATE_WRITE_FAILED", detail: "no unit was touched; if the record holds a pending intent, verify or the boot reconcile resolves it to STOPPED" }; }
    try {
      modeWrite();
      for (const unit of BOOT_UNITS) if (sys(["enable", unit]) !== 0) throw new ControlError("ENABLE_FAILED", unit);
      if (sys(["restart", RUNTIME_UNIT]) !== 0) throw new ControlError("START_FAILED", RUNTIME_UNIT);
      if (sys(["start", "nusa-research.timer"]) !== 0) throw new ControlError("START_FAILED", "nusa-research.timer");
      const deadline = monotonic() + cfg.startCeilingMs;
      let last = null;
      while (monotonic() < deadline) {
        last = await verifyRuntime(deps, cfg, s.active, "COLLECT_ONLY");
        if (last.ok) {
          store.write(intentState.version, { ...intentState, version: intentState.version + 1, desired: "COLLECT_ONLY", intent: null });
          return { ok: true, code: "COLLECT_ONLY" };
        }
        // An answer that is wrong (not merely absent) ends the attempt at once.
        if (isWrongAnswer(last)) throw new ControlError(last.reason, JSON.stringify(last));
        await sleep(cfg.pollMs);
      }
      throw new ControlError("START_CEILING", `not verified within ${cfg.startCeilingMs} ms (last ${last ? JSON.stringify(last).slice(0, 600) : "none"})`);
    } catch (e) {
      const out = stoppedResult(e.code || "COLLECT_FAILED", { detail: e.message });
      // The intent stays recorded if this write fails; the boot reconcile or a later stop completes it as STOPPED.
      try { const after = store.read(); if (after.ok) store.write(after.state.version, { ...after.state, version: after.state.version + 1, desired: "STOPPED", intent: null }); } catch { out.stateRecorded = false; }
      return out;
    }
  };

  // Install-time initialisation: stops every owned unit (so the record matches reality), then records the running build
  // as adopted (not proven) and desired STOPPED. Never overwrites an existing, unreadable or invalid state file.
  const init = async (sha) => {
    if (!SHA.test(String(sha))) return { ok: false, code: "BAD_SHA" };
    const r = store.read();
    if (r.ok) return { ok: false, code: "ALREADY_INITIALISED" };
    if (r.reason !== "STATE_MISSING") return { ok: false, code: r.reason, detail: "an unreadable, unsafe or invalid state file is never overwritten by init" };
    if (currentSha() !== sha) return { ok: false, code: "ACTIVE_MISMATCH" };
    const problems = stopAll(sys);
    if (problems.length > 0) return { ok: false, code: "STOP_NOT_CONFIRMED", problems, detail: "init records nothing until the units are stopped" };
    try { store.create({ schemaVersion: SCHEMA_VERSION, version: 1, desired: "STOPPED", active: sha, adopted: true, proven: [], attempt: null, grant: null, intent: null }); } catch (e) { return stoppedResult(e.code || "STATE_CREATE_FAILED", { detail: "re-checked: the units were stopped again" }); }
    return { ok: true, code: "INITIALISED_STOPPED" };
  };

  // Start gate (runs before the runtime units; they Require= it, and the gate unit has no RemainAfterExit, so it is
  // evaluated again for every start). It succeeds ONLY when a start is permitted: a valid record whose build is the running
  // build, and either desired COLLECT_ONLY with nothing pending, or a collect that is verifiably in flight (its owner process
  // is alive, same start time, same boot, intent still fresh). Everything else FAILS the gate, so systemd fails the runtime
  // start jobs. With { readonly: true } (the controller lock is held by another command) it never writes or stops anything.
  const reconcileSync = ({ readonly = false } = {}) => {
    try {
      const quarantined = readonly ? 0 : store.quarantineTemps();
      if (!readonly) recoverRelease(); // a dead release is settled to STOPPED before any gate decision
      const deny = (code, extra = {}) => {
        if (readonly) return { ok: false, code, readonly: true, ...extra };
        scrubOrderMode();
        const problems = gateStop();
        return { ok: false, code, quarantined, stopped: problems.length === 0, problems, ...extra };
      };
      const r = store.read();
      if (!r.ok) return deny(`GATE_DENIED:${r.reason}`);
      const s = r.state;
      // A stop marker denies every start, even one with a valid grant: the file's existence is the atomic authority (design C4 3.4).
      if (markerState().present) return deny("GATE_DENIED:STOP_REQUESTED");
      // A release intent is never a settled or collect state: only a valid single-use grant from the live release verb permits.
      if (s.intent !== null && s.intent.verb === "release") {
        const g = takeGrant(s);
        if (!g.ok) return deny(`GATE_DENIED:RELEASE_${g.why}`);
        return { ok: true, code: "START_PERMITTED_RELEASE_PHASE", phase: s.intent.phase, quarantined };
      }
      const resolveStopped = (out) => { if (!readonly && out.stopped && (s.desired !== "STOPPED" || s.intent !== null)) { try { store.write(s.version, { ...s, version: s.version + 1, desired: "STOPPED", intent: null }); } catch { out.stateRecorded = false; } } return out; };
      if (s.active !== currentSha()) return resolveStopped(deny("GATE_DENIED:MISMATCH"));
      const inFlight = collectInFlight(s.intent);
      // With the lock held by another command (readonly) a settled record is NOT enough: that command may be a stop that has
      // not recorded yet. Only a verifiably live collect, whose own lock this is, may start the runtime.
      const settledCollect = !readonly && s.desired === "COLLECT_ONLY" && s.intent === null;
      if (!inFlight && !settledCollect) {
        const stale = s.intent !== null;
        const busy = readonly && s.desired === "COLLECT_ONLY" && s.intent === null;
        return resolveStopped(deny(busy ? "GATE_DENIED:CONTROLLER_COMMAND_RUNNING" : stale ? "GATE_DENIED:STALE_OR_UNKNOWN_INTENT" : "GATE_DENIED:STOPPED"));
      }
      if (!readonly) {
        // CP4b D5: a start of nusa.service always begins in COLLECT_ONLY with no grant (a reboot, a crash restart, any restart). The ONE exception is a
        // start that is not the runtime's own (the research job starts while nusa.service is up): the live commissioning order mode is left as it is.
        const hm = readHostMode();
        let runtimeUp = false; try { runtimeUp = unitState(sys, RUNTIME_UNIT).active === "active"; } catch { runtimeUp = false; }
        if (hm.kind === "ORDERS" && runtimeUp && liveOrderGrant(hm.grantId).ok) return { ok: true, code: "START_PERMITTED_ORDER_MODE_UNCHANGED", quarantined };
        const left = removeGrant();
        if (left.length > 0) return deny("GATE_DENIED:GRANT_NOT_REMOVED", { detail: left.join(",") });
        modeWrite();
      }
      return { ok: true, code: "START_PERMITTED_COLLECT_ONLY", quarantined };
    } catch (e) {
      if (readonly) return { ok: false, code: `GATE_DENIED:${e.code || "ERROR"}`, readonly: true };
      const problems = stopAll(sys);
      return { ok: false, code: `GATE_DENIED:${e.code || "ERROR"}`, detail: e.message, stopped: problems.length === 0, problems };
    }
  };
  const reconcile = async (o) => reconcileSync(o);

  // CP4b D5: ends the commissioning order mode by the collect verb itself (grant removed, mode file COLLECT_ONLY, runtime restarted and verified in
  // COLLECT_ONLY). If that cannot be verified, collect stops every unit. The caller's verify therefore never leaves orders on.
  const endOrderMode = async (code) => {
    const back = await collect();
    return back.ok ? { ok: true, code, reverted: true, back: back.code } : { ...back, code: `${code}:${back.code}`, reverted: false };
  };

  // Post-start and periodic check: the recorded desired state must match reality (units, listener identity, build, mode).
  const verify = async ({ readonly = false } = {}) => {
    // Another controller command holds the lock: it is responsible for its own result; a periodic check never interferes.
    // The result says plainly that NOTHING was verified; the next timer run verifies again once the command has finished.
    if (readonly) return { ok: true, verified: false, skipped: true, code: "VERIFY_SKIPPED_CONTROLLER_COMMAND_RUNNING" };
    try {
      const rr = recoverRelease();
      if (rr.recovered) return rr.ok ? { ok: false, code: "VERIFY_STOPPED:RELEASE_INTERRUPTED", recovery: rr.code, stopped: true } : stoppedResult(`VERIFY_STOPPED:${rr.code}`);
      const r = store.read();
      if (!r.ok) return stoppedResult(`VERIFY_STOPPED:${r.reason}`);
      const s = r.state;
      if (markerState().present && s.desired !== "STOPPED") return stoppedResult("VERIFY_STOPPED:STOP_REQUESTED");
      if (s.desired === "STOPPED") {
        const bad = UNITS.filter((u) => { const st = unitState(sys, u); return st.active !== "inactive" || (BOOT_UNITS.includes(u) && st.enabled !== "disabled"); });
        return bad.length === 0 ? { ok: true, code: "STOPPED_VERIFIED" } : stoppedResult("VERIFY_STOPPED:UNIT_RUNNING_OR_ENABLED_WHILE_STOPPED", { units: bad });
      }
      if (s.intent !== null && collectInFlight(s.intent) && s.active === currentSha()) return { ok: true, code: "COLLECT_IN_PROGRESS", verified: false };
      if (s.intent !== null || s.active !== currentSha()) return stoppedResult("VERIFY_STOPPED:MISMATCH_OR_PENDING_INTENT");
      if (unitState(sys, RUNTIME_UNIT).active !== "active") return stoppedResult("VERIFY_STOPPED:RUNTIME_NOT_ACTIVE");
      // CP4b D5: the commissioning order mode is looked at before anything else. A grant that is past its deadline, gone, damaged or from another boot
      // ends it at once (back to COLLECT_ONLY with no grant); so does a runtime that does not report the order mode. COLLECT_ONLY with a grant
      // file present means a crash between the steps of the grant verb: the orphan grant is removed.
      const hostMode = readHostMode();
      let expectedMode = "COLLECT_ONLY";
      if (hostMode.kind === "ORDERS") {
        const live = liveOrderGrant(hostMode.grantId);
        if (!live.ok) return await endOrderMode(`ORDER_MODE_ENDED:${live.why}`);
        expectedMode = "PAPER_ORDERS";
      } else if (hostMode.kind === "COLLECT_ONLY" && (listGrantDir().names.some((n) => /^\.?grant-/.test(n) || /^\.?commissioning-nonce/.test(n)) || listGrantDir(stageDir).names.some((n) => /^\.?grant-/.test(n) || /^\.?commissioning-nonce/.test(n)) || (() => { const mi = readMountInfo(); return mi === null || isMountPoint(grantDir, mi) || isMountPoint(stageDir, mi); })())) {
        const left = removeGrant();
        if (left.length > 0) return stoppedResult("VERIFY_STOPPED:GRANT_NOT_REMOVED", { detail: left.join(",") });
      }
      let v = await verifyRuntime(deps, cfg, s.active, expectedMode);
      // A valid maintenance window tolerates ONLY "no answer yet": every wrong answer, orders not OFF, a stop request, a state problem and an
      // inactive runtime were handled above or below exactly as without a window. No waiting here: the window itself is the allowance.
      if (!v.ok && !isWrongAnswer(v)) {
        const w = openWindow();
        if (w) { if (!(await ordersOffSafe())) return stoppedResult("VERIFY_STOPPED:ORDERS_NOT_OFF"); return { ok: true, code: "MAINTENANCE_WINDOW", verified: false, reason: v.reason, sha: w.sha }; }
      }
      const patienceEnd = monotonic() + cfg.verifyNoAnswerBudgetMs;
      while (!v.ok && !isWrongAnswer(v) && monotonic() < patienceEnd) {
        await sleep(cfg.verifyNoAnswerRetryMs);
        // A stop request wins at once (the stop is the owner's decision; this verify must not keep the lock): no more probes.
        if (markerState().present) return stoppedResult("VERIFY_STOPPED:STOP_REQUESTED");
        // The runtime may have died while we waited: that is a stop now, not another probe.
        if (unitState(sys, RUNTIME_UNIT).active !== "active") return stoppedResult("VERIFY_STOPPED:RUNTIME_NOT_ACTIVE");
        v = await verifyRuntime(deps, cfg, s.active, expectedMode);
      }
      if (v.ok) return { ok: true, code: expectedMode === "PAPER_ORDERS" ? "COMMISSIONING_ORDER_MODE_VERIFIED" : "COLLECT_ONLY_VERIFIED" };
      if (expectedMode === "PAPER_ORDERS") return await endOrderMode(`ORDER_MODE_ENDED:RUNTIME_${v.reason}`);
      // A wrong answer stops at once. No answer yet is tolerated only while the unit is younger than the start ceiling.
      // Only "no answer yet" (HEALTH_UNAVAILABLE, SENDER_UNKNOWN) can be a start in progress. Any answer that arrives from a
      // process that identified itself, with another build or any other mode, is wrong at once.
      const wrong = isWrongAnswer(v);
      let age = null;
      try { age = deps.unitActiveAgeMs(RUNTIME_UNIT); } catch { age = null; }
      if (!wrong && Number.isFinite(age) && age >= 0 && age < cfg.startCeilingMs) return { ok: true, code: "STARTING_WITHIN_CEILING", reason: v.reason, ageMs: age };
      return stoppedResult(`VERIFY_STOPPED:${v.reason}`, { seen: v.seen });
    } catch (e) {
      return stoppedResult(`VERIFY_STOPPED:${e.code || "ERROR"}`, { detail: e.message });
    }
  };

  // ---- release <sha> (design C4): one verb changes the build, the unit state and the record together ---------------------
  // Outcomes: DEPLOYED (new build verified), ROLLED_BACK (previous proven build verified), STOPPED_SAFE (nothing verified, every unit
  // stopped), REFUSED (a precondition failed, nothing changed), SUPERSEDED (decided by the workflow before the host is touched),
  // plus STOPPED_UNCONFIRMED (a unit would not stop: never a success). Only DEPLOYED has ok=true. It never sets PAPER_ORDERS.
  const releaseResult = (outcome, extra = {}) => ({ ok: outcome === "DEPLOYED", code: outcome, outcome, ...extra });
  const release = async (sha) => {
    const refuse = (reason, detail) => releaseResult("REFUSED", { reason, ...(detail ? { detail } : {}) });
    if (!SHA.test(String(sha))) return refuse("BAD_SHA");
    const rec = recoverRelease();
    if (rec.recovered && !rec.ok) return releaseResult("STOPPED_UNCONFIRMED", { reason: rec.code, problems: rec.problems });
    if (markerState().present) return refuse("STOP_REQUESTED");
    const r0 = store.read();
    if (!r0.ok) return refuse(r0.reason);
    let cur = r0.state;
    if (cur.intent !== null) return refuse("INTENT_PENDING");
    if (!cur.active) return refuse("NO_ACTIVE_BUILD");
    if (currentSha() !== cur.active) return refuse("ACTIVE_MISMATCH");
    if (cur.active === sha) return refuse("SAME_BUILD");
    if (!cur.adopted && !cur.proven.some((p) => p.sha === cur.active)) return refuse("ROLLBACK_TARGET_NOT_PROVEN");
    try { const st = fsx.lstatSync(path.join(cfg.releasesDir, sha)); if (st.isSymbolicLink() || !st.isDirectory()) return refuse("RELEASE_NOT_STAGED"); } catch { return refuse("RELEASE_NOT_STAGED"); }
    const ordersOffNow = async () => { try { return !!(deps.ordersOff && (await deps.ordersOff())); } catch { return false; } };
    if (!(await ordersOffNow())) return refuse("ORDERS_NOT_OFF");
    if (cur.desired === "COLLECT_ONLY") {
      let v = await verifyRuntime(deps, cfg, cur.active, "COLLECT_ONLY");
      // Nothing has been touched yet, so waiting is safe. A busy collector can leave its accept queue unserved for tens of seconds (event
      // loop stalls up to 71 s measured on the real host, 2026-11-18; the first controller release was refused with SENDER_UNKNOWN right after
      // the backup). Only "no answer yet" is waited out, for the same bounded budget as verify; any wrong answer refuses at once.
      const patienceEnd = monotonic() + cfg.verifyNoAnswerBudgetMs;
      while (!v.ok && !isWrongAnswer(v) && monotonic() < patienceEnd) {
        await sleep(cfg.verifyNoAnswerRetryMs);
        if (markerState().present) return refuse("STOP_REQUESTED");
        if (unitState(sys, RUNTIME_UNIT).active !== "active") break;
        v = await verifyRuntime(deps, cfg, cur.active, "COLLECT_ONLY");
      }
      if (!v.ok) return refuse("RUNTIME_NOT_VERIFIED", v.reason);
    } else if (anyOwnedUnitRunning()) return refuse("UNITS_RUNNING_WHILE_STOPPED");
    const from = cur.active; const to = sha;
    const me = deps.selfIdentity();
    const runId = (deps.randomId || (() => require("node:crypto").randomBytes(16).toString("hex")))();
    const owner = { pid: me.pid, ident: me.ident, bootId: deps.bootId(), atMono: monotonic() };
    const setPhase = (phase, patch = {}) => { cur = store.write(cur.version, { ...cur, ...patch, version: cur.version + 1, intent: { verb: "release", version: cur.version + 1, at: now(), runId, from, to, phase, owner } }); };
    const finish = (patch) => { cur = store.write(cur.version, { ...cur, ...patch, version: cur.version + 1, intent: null }); };
    try { setPhase("PREPARED"); } catch (e) { return refuse(e.code || "STATE_WRITE_FAILED", "no unit was touched"); }
    // Back to a verified stop: units stopped, link and record back on the previous build, intent cleared.
    const settleStopped = (why) => {
      const problems = stopAll(sys);
      if (problems.length > 0) return releaseResult("STOPPED_UNCONFIRMED", { reason: why, problems });
      try {
        if (currentSha() !== from) swapLink(from);
        finish({ desired: "STOPPED", active: from });
        return releaseResult("STOPPED_SAFE", { reason: why });
      } catch (e) { return releaseResult("STOPPED_SAFE", { reason: why, stateRecorded: false, detail: "recovery settles the record on the next command" }); }
    };
    const guard = async () => (markerState().present ? "STOP_REQUESTED" : (await ordersOffNow()) ? null : "ORDERS_NOT_OFF");
    // The controller's OWN check that the running runtime is the expected build in COLLECT_ONLY (the helper's readiness is not trusted alone).
    const waitVerified = async (build) => {
      const deadline = monotonic() + cfg.startCeilingMs;
      let last = null;
      while (monotonic() < deadline) {
        if (markerState().present) return { ok: false, reason: "STOP_REQUESTED" };
        last = await verifyRuntime(deps, cfg, build, "COLLECT_ONLY");
        if (last.ok) return { ok: true };
        if (isWrongAnswer(last)) return { ok: false, reason: last.reason };
        await sleep(cfg.pollMs);
      }
      return { ok: false, reason: "START_CEILING" };
    };
    // Rollback start of the previous proven build: the controller starts it itself, one grant per gated start.
    const startAndVerify = async (phase, build) => {
      try {
        modeWrite();
        writeGrant(cur.intent, phase, build);
        for (const unit of BOOT_UNITS) if (sys(["enable", unit]) !== 0) throw new ControlError("ENABLE_FAILED", unit);
        if (sys(["restart", RUNTIME_UNIT]) !== 0) throw new ControlError("START_FAILED", RUNTIME_UNIT);
        // The research timer has its own gate check: one grant is one start, so it gets its own grant (same run, same phase).
        writeGrant(cur.intent, phase, build);
        if (sys(["start", "nusa-research.timer"]) !== 0) throw new ControlError("START_FAILED", "nusa-research.timer");
        return await waitVerified(build);
      } catch (e) { return { ok: false, reason: e.code || "START_FAILED" }; } finally { clearGrants(); }
    };
    // Delegation (design C4 3.6): the reviewed host helper does the real activation (link swap, unit files, source identity,
    // restarts, readiness, soak). Its two gated starts (nusa.service, research timer) use ONE grant with two uses.
    const activate = async (build) => {
      try {
        modeWrite();
        writeGrant(cur.intent, "ACTIVATING", build, { uses: 2, ttlMs: cfg.activatingGrantTtlMs });
        const r = deps.runHelper ? deps.runHelper(build) : { status: 127 };
        if (!r || r.status !== 0) return { ok: false, reason: `HELPER_EXIT_${r ? r.status : "NONE"}` };
        if (currentSha() !== build) return { ok: false, reason: "HELPER_LINK_MISMATCH" };
        return { ok: true };
      } catch (e) { return { ok: false, reason: e.code || "HELPER_ERROR" }; } finally { clearGrants(); }
    };
    const settleRunning = (outcome, patch, extra = {}) => {
      finish({ desired: "COLLECT_ONLY", ...patch });
      return releaseResult(outcome, extra);
    };
    try {
      let g = await guard(); if (g) return settleStopped(g);
      const problems = stopAll(sys);
      if (problems.length > 0) return releaseResult("STOPPED_UNCONFIRMED", { reason: "STOP_NOT_CONFIRMED", problems });
      setPhase("UNITS_STOPPED", { desired: "STOPPED" });
      g = await guard(); if (g) return settleStopped(g);
      setPhase("ACTIVATING");
      let started = await activate(to);
      if (started.ok) {
        // Only now does the record move to the new build; then the controller verifies on its own.
        g = await guard(); if (g) return settleStopped(g);
        setPhase("SWAPPED", { active: to });
        started = await waitVerified(to);
      }
      if (started.ok) {
        const proven = cur.proven.some((p) => p.sha === to) ? cur.proven : [...cur.proven, { sha: to, evidence: `RELEASE_VERIFIED:${runId}` }];
        return settleRunning("DEPLOYED", { proven });
      }
      // The new build failed: roll back to the previous proven build, unless a stop was requested (then stop, no start).
      if (started.reason === "STOP_REQUESTED" || markerState().present) return settleStopped("STOP_REQUESTED");
      const down = stopAll(sys);
      if (down.length > 0) return releaseResult("STOPPED_UNCONFIRMED", { reason: started.reason, problems: down });
      g = await guard(); if (g) return settleStopped(g);
      setPhase("ROLLING_BACK"); swapLink(from); setPhase("STARTING_OLD", { active: from });
      const back = await startAndVerify("STARTING_OLD", from);
      if (back.ok) return settleRunning("ROLLED_BACK", {}, { reason: started.reason });
      return settleStopped(`ROLLBACK_FAILED:${back.reason}`);
    } catch (e) { return settleStopped(e.code || "RELEASE_ERROR"); }
  };

  // ---- commissioning grant (WO-RISK-20261202-COMMISSIONING-CP1; file format = grant_file_contract of the CP2 work order) ----------
  // The verb only writes the grant file, its single-use nonce record and a durable log record. It never changes the desired mode, the
  // mode file or any unit: PAPER_ORDERS stays unrepresentable in the state file (validateState) and unwritable (writeModeFile).
  const grantDir = cfg.grantDir;
  const stageDir = cfg.grantStageDir;
  const grantLogFile = path.join(cfg.stateDir, GRANT_LOG_NAME);
  const nonceFile = path.join(grantDir, GRANT_NONCE_NAME);
  const grantFilePath = (id) => path.join(grantDir, `grant-${id}.json`);
  const stageNonceFile = path.join(stageDir, GRANT_NONCE_NAME);
  const stageGrantFilePath = (id) => path.join(stageDir, `grant-${id}.json`);
  const listGrantDir = (dir = grantDir) => {
    try { return { ok: true, names: fsx.readdirSync(dir) }; } catch (e) { return e && (e.code === "ENOENT" || e.code === "ENOTDIR") ? { ok: true, names: [] } : { ok: false, names: [] }; }
  };
  const isGrantName = (n) => /^\.?grant-/.test(n) || /^\.?commissioning-nonce/.test(n);
  // Removes every grant artefact (grant files, the nonce record and leftover temp names). Returns the problems; empty means none remain.
  const removeGrantFiles = (dir = grantDir) => {
    const problems = [];
    const l1 = listGrantDir(dir);
    if (!l1.ok) return ["grant-dir-unreadable"];
    for (const n of l1.names.filter(isGrantName)) { try { fsx.unlinkSync(path.join(dir, n)); } catch (e) { if (!(e && e.code === "ENOENT")) problems.push(`grant-not-removed:${n}`); } }
    const l2 = listGrantDir(dir);
    if (!l2.ok) problems.push("grant-dir-unreadable");
    else for (const n of l2.names.filter(isGrantName)) if (!problems.includes(`grant-not-removed:${n}`)) problems.push(`grant-not-removed:${n}`);
    return problems;
  };
  // ---- CP10: the grant directory is a tmpfs that the controller seals read-only (seal in grant-orders, unseal here) ----
  const mountOps = deps.mountOps || realMountOps();
  const stuckFile = path.join(cfg.stateDir, GRANT_MOUNT_STUCK_NAME);
  const readMountInfo = () => { try { const t = mountOps.mountinfo(); return typeof t === "string" ? t : null; } catch { return null; } };
  const mountRc = (f) => { try { const rc = f(); return Number.isInteger(rc) ? rc : 99; } catch { return 99; } };
  // Unknown (unreadable table) counts as present: a later grant is refused rather than guessed.
  const stuckPresent = () => { try { fsx.lstatSync(stuckFile); return true; } catch (e) { return !(e && e.code === "ENOENT"); } };
  // Unseal (CP11, the reverse of the seal): umount the final directory FIRST, then remount the stage rw if needed, delete the grant and nonce files in the stage,
  // umount the stage, remove both directories. Never a lazy unmount. Returns the problems; empty means no grant file, no mount and no directory remain.
  // If a mount cannot be removed, or files remain, the unsealed-state marker is written and every later grant is refused until the owner clears it.
  // A failed remount alone is not a problem when the unmount that follows removes the whole tmpfs (the files go with it).
  // `weMounted`: true (a plain unseal of whatever the table shows, or blind when it cannot be read) or { stage, final } (this very verb issued that mount, so the table is not trusted to say it is gone).
  const unsealGrantDir = (weMounted = false) => {
    const info = readMountInfo();
    // An unreadable table is "maybe mounted": the same steps are tried blind, and the end state must then be proven by a table that can be read.
    const issued = (k) => weMounted === true || (weMounted !== false && weMounted && weMounted[k] === true);
    const finalMaybe = issued("final") || info === null || isMountPoint(grantDir, info);
    const stageMaybe = issued("stage") || info === null || isMountPoint(stageDir, info);
    const mountProblems = [];
    const proveGone = (dir) => {
      const after = readMountInfo();
      if (after === null) { if (!mountProblems.includes("grant-mount-unreadable")) mountProblems.push("grant-mount-unreadable"); return false; }
      if (isMountPoint(dir, after)) { if (!mountProblems.includes("grant-unmount-failed")) mountProblems.push("grant-unmount-failed"); return false; }
      return true;
    };
    const addAll = (into, more) => { for (const p of more) if (!into.includes(p)) into.push(p); };
    let finalGone = true;
    if (finalMaybe) { mountRc(() => mountOps.umount(grantDir)); finalGone = proveGone(grantDir); } // step 1: the bind first
    if (stageMaybe) mountRc(() => mountOps.remount(stageDir, "rw")); // step 2
    let problems = removeGrantFiles(stageDir); // step 3
    if (finalGone) addAll(problems, removeGrantFiles(grantDir)); // anything below a removed final mount (none expected)
    if (stageMaybe) {
      mountRc(() => mountOps.umount(stageDir)); // step 4
      if (proveGone(stageDir)) { problems = removeGrantFiles(stageDir); if (finalGone) addAll(problems, removeGrantFiles(grantDir)); } // only what really remains below the removed mount counts
    }
    // Step 5: both directories go, but only when this unseal had a mount to take away: with nothing mounted (the idle host, a reboot) there is nothing to undo and an empty directory is left as it is,
    // and a directory that cannot be removed is a problem only in that case (a stray file in an idle directory is the seal's refusal, not a stuck unseal).
    if (mountProblems.length === 0 && (finalMaybe || stageMaybe)) {
      for (const d of [grantDir, stageDir]) {
        try { fsx.rmdirSync(d); } catch (e) { if (e && e.code !== "ENOENT" && e.code !== "ENOTDIR") problems.push(`grant-dir-not-removed:${path.basename(d)}`); }
      }
    }
    if ((finalMaybe || stageMaybe) && (mountProblems.length > 0 || problems.length > 0)) {
      try { atomicWrite(fsx, cfg.stateDir, stuckFile, `${JSON.stringify({ code: "GRANT_MOUNT_STUCK", at: now(), problems: [...mountProblems, ...problems] })}\n`, 0o600); } catch { mountProblems.push("stuck-marker-not-written"); }
    }
    return [...problems, ...mountProblems];
  };
  const removeGrant = unsealGrantDir;
  const readGrantLog = () => {
    let text;
    try { text = readNoFollow(fsx, grantLogFile); } catch (e) { return e && e.code === "ENOENT" ? { ok: true, entries: [] } : { ok: false }; }
    const entries = [];
    for (const line of text.split("\n")) {
      if (line === "") continue;
      let o; try { o = JSON.parse(line); } catch { return { ok: false }; }
      if (!(o && typeof o === "object" && typeof o.grantId === "string" && Number.isSafeInteger(o.issuedAt) && Number.isSafeInteger(o.expiresAt) && o.expiresAt >= o.issuedAt && typeof o.ownerApprovalRef === "string")) return { ok: false };
      entries.push(o);
    }
    return { ok: true, entries };
  };
  const totalGrantedMs = (entries) => entries.reduce((a, e) => a + (e.expiresAt - e.issuedAt), 0);
  const grantRandom = () => (deps.randomId || (() => require("node:crypto").randomBytes(16).toString("hex")))();
  const parseGrantArgs = (argv) => {
    const valueFlags = ["--class", "--ttl", "--sha", "--approval-ref", "--strategy-id", "--strategy-hash", "--scaled-max-order-notional", "--market", "--side", "--quantity"];
    const f = {};
    for (let i = 0; i < argv.length; i += 1) {
      const a = argv[i];
      if (a === "--close-only") { if ("closeOnly" in f) return null; f.closeOnly = true; continue; }
      if (!valueFlags.includes(a) || i + 1 >= argv.length || a in f) return null;
      f[a] = argv[i + 1]; i += 1;
    }
    return f;
  };
  const grantOrders = async (...argv) => {
    const refuse = (code, detail) => ({ ok: false, code, ...(detail ? { detail } : {}) });
    const ci = argv.indexOf("--class");
    if (!(ci >= 0 && argv[ci + 1] === GRANT_CLASS_ARG)) return refuse("NOT_AVAILABLE", "grant-orders is available only as --class commissioning"); // REFUSAL:WRONG_CLASS
    let uid = null; try { uid = deps.callerUid ? deps.callerUid() : null; } catch { uid = null; }
    if (uid !== 0) return refuse("NOT_ROOT", "grant-orders runs only as root"); // REFUSAL:NOT_ROOT
    const f = parseGrantArgs(argv);
    if (!f) return refuse("BAD_ARGS"); // REFUSAL:BAD_ARGS
    const closeOnly = f.closeOnly === true;
    const ref = f["--approval-ref"];
    if (typeof ref !== "string" || ref === "") return refuse("APPROVAL_REF_MISSING"); // REFUSAL:APPROVAL_REF_MISSING
    const m = APPROVAL_REF.exec(ref);
    if (!m) return refuse("APPROVAL_REF_FORMAT"); // REFUSAL:APPROVAL_REF_FORMAT
    let t; try { t = now(); } catch { t = NaN; }
    if (!Number.isSafeInteger(t) || t <= 0) return refuse("CLOCK_UNREADABLE"); // REFUSAL:CLOCK_UNREADABLE
    const day = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const dd = new Date(day);
    if (dd.getUTCFullYear() !== Number(m[1]) || dd.getUTCMonth() !== Number(m[2]) - 1 || dd.getUTCDate() !== Number(m[3])) return refuse("APPROVAL_REF_FORMAT");
    if (t - day > REF_MAX_AGE_MS) return refuse("APPROVAL_REF_STALE"); // REFUSAL:APPROVAL_REF_STALE
    if (day - t > REF_MAX_AHEAD_MS) return refuse("APPROVAL_REF_FUTURE"); // REFUSAL:APPROVAL_REF_FUTURE
    const sha = f["--sha"];
    if (!SHA.test(String(sha))) return refuse("BAD_SHA"); // REFUSAL:BAD_SHA
    let ttlMs = 0;
    if (!closeOnly) {
      const ttlH = Number(f["--ttl"]);
      if (f["--ttl"] === undefined || !Number.isFinite(ttlH) || ttlH <= 0) return refuse("TTL_INVALID"); // REFUSAL:TTL_INVALID
      ttlMs = Math.round(ttlH * 3_600_000);
      if (ttlMs < 60_000) return refuse("TTL_INVALID", "the minimum ttl is one minute"); // REFUSAL:TTL_MIN
      if (ttlMs > GRANT_LIMITS.maxTtlMs) return refuse("TTL_TOO_LONG"); // REFUSAL:TTL_TOO_LONG
    } else if (f["--ttl"] !== undefined) return refuse("BAD_ARGS", "--close-only takes no --ttl");
    const sid = f["--strategy-id"]; const shash = f["--strategy-hash"];
    if (!(typeof sid === "string" && /^[A-Za-z0-9._:-]{1,100}$/.test(sid) && typeof shash === "string" && /^[0-9a-f]{64}$/.test(shash))) return refuse("STRATEGY_PIN_INVALID"); // REFUSAL:STRATEGY_PIN
    // CP8: only the owner baseline pair may be pinned. The values are a table kept equal to the cloud constants by a test; nothing is computed here.
    if (sid !== BASELINE_STRATEGY.id || shash !== BASELINE_STRATEGY.specificationHash) return refuse("NOT_BASELINE_STRATEGY", `--strategy-id must be ${BASELINE_STRATEGY.id} and --strategy-hash its specification hash`); // REFUSAL:NOT_BASELINE
    const market = f["--market"];
    if (!closeOnly && !grantMarketAllowed(market)) return refuse("MARKET_NOT_ALLOWED", `--market must be exactly one of ${GRANT_MARKETS.join(", ")}`); // REFUSAL:MARKET
    // Build the caps first: a request whose minimum order cannot fit under the cap is refused before anything is read or written.
    let maxOrderNotionalKrw = 0;
    if (!closeOnly) {
      const scaled = Number(f["--scaled-max-order-notional"]);
      if (f["--scaled-max-order-notional"] === undefined || !Number.isFinite(scaled) || scaled <= 0) return refuse("NOTIONAL_INPUT_INVALID");
      maxOrderNotionalKrw = Math.min(GRANT_LIMITS.maxOrderNotionalKrw, Math.floor(scaled * 0.5));
      if (maxOrderNotionalKrw < GRANT_LIMITS.minOrderKrw) return refuse("MINIMUM_ORDER_CANNOT_FIT", `cap ${maxOrderNotionalKrw} KRW is below ${GRANT_LIMITS.minOrderKrw} KRW`); // REFUSAL:MINIMUM_ORDER
    }
    if (closeOnly) {
      if (f["--side"] !== "SELL") return refuse("CLOSE_ONLY_SIDE", "only SELL can be closed"); // REFUSAL:CLOSE_SIDE
      if (!grantMarketAllowed(market)) return refuse("CLOSE_ONLY_MARKET", `only ${GRANT_MARKETS.join(", ")}`); // REFUSAL:CLOSE_MARKET
      if (f["--scaled-max-order-notional"] !== undefined) return refuse("BAD_ARGS");
    }
    // Host facts.
    const l = listGrantDir();
    if (!l.ok || l.names.some((n) => /^grant-/.test(n))) return refuse("LIVE_GRANT_PRESENT", "stop or collect removes the live grant first"); // REFUSAL:LIVE_GRANT
    const r0 = store.read();
    if (!r0.ok) return refuse("STATE_NOT_USABLE", r0.reason);
    const cur = r0.state;
    if (cur.desired !== "COLLECT_ONLY" || cur.intent !== null) return refuse("NOT_COLLECT_ONLY", "the record must say COLLECT_ONLY with no intent pending"); // REFUSAL:STATE_MODE
    if (!cur.active || cur.active !== sha || currentSha() !== sha) return refuse("BUILD_MISMATCH", `running ${cur.active} link ${currentSha()}`); // REFUSAL:BUILD
    let modeText = null; try { modeText = readNoFollow(fsx, cfg.modeFile); } catch { modeText = null; }
    if (modeText !== "NUSA_RUN_MODE=COLLECT_ONLY\n") return refuse("MODE_FILE_NOT_COLLECT_ONLY"); // REFUSAL:MODE_FILE
    if (markerState().present) return refuse("STOP_REQUESTED"); // REFUSAL:STOP_REQUESTED
    if (!(await ordersOffSafe())) return refuse("ORDERS_NOT_OFF"); // REFUSAL:ORDERS_NOT_OFF
    const v = await verifyRuntime(deps, cfg, cur.active, "COLLECT_ONLY");
    if (!v.ok) return refuse("COLLECTOR_UNHEALTHY", v.reason); // REFUSAL:UNHEALTHY
    let boot; try { boot = deps.bootId(); } catch { boot = null; }
    if (typeof boot !== "string" || boot === "") return refuse("BOOT_ID_UNAVAILABLE");
    const log = readGrantLog();
    if (!log.ok) return refuse("GRANT_LOG_UNREADABLE"); // REFUSAL:LOG_UNREADABLE
    if (log.entries.some((e) => e.ownerApprovalRef === ref)) return refuse("APPROVAL_REF_REUSED"); // REFUSAL:REF_REUSED
    if (log.entries.some((e) => e.issuedAt > t)) return refuse("CLOCK_BACKWARDS"); // REFUSAL:CLOCK_BACKWARDS
    if (!closeOnly && totalGrantedMs(log.entries) + ttlMs > GRANT_LIMITS.maxTotalMs) return refuse("TOTAL_DAYS_EXCEEDED", "a new written approval is needed"); // REFUSAL:TOTAL
    let qty = null;
    if (closeOnly) {
      let pos = null; try { pos = deps.openCommissioningPosition ? await deps.openCommissioningPosition() : null; } catch { pos = null; }
      if (!(pos && pos.market === market && Number.isFinite(pos.quantity) && pos.quantity > 0)) return refuse("NO_OPEN_POSITION"); // REFUSAL:NO_POSITION
      qty = Number(f["--quantity"]);
      if (f["--quantity"] === undefined || !Number.isFinite(qty) || qty <= 0 || qty > pos.quantity) return refuse("CLOSE_ONLY_QUANTITY", "quantity must be above 0 and at most the open position"); // REFUSAL:CLOSE_QTY
    }
    // CP11 seal, step 1: every earlier refusal has passed. A stuck marker, a mount point already (the grant directory or the stage), a directory that is unsafe or not empty refuse here.
    if (stuckPresent()) return refuse("GRANT_MOUNT_STUCK", "an earlier unseal did not finish; the owner must check the host and clear the marker"); // REFUSAL:MOUNT_STUCK
    const info0 = readMountInfo();
    if (info0 === null) return refuse("GRANT_MOUNT_FAILED", "the mount table is unreadable"); // REFUSAL:MOUNT_TABLE
    if (isMountPoint(grantDir, info0)) return refuse("GRANT_DIR_UNSAFE", `${grantDir} is already a mount point`); // REFUSAL:ALREADY_MOUNTED
    if (isMountPoint(stageDir, info0)) return refuse("GRANT_DIR_UNSAFE", `${stageDir} is already a mount point`); // REFUSAL:STAGE_ALREADY_MOUNTED
    // Step 2: the stage (0700) and the final bind target (0755), both root-owned. An existing one must be a real, safe, empty directory.
    const created = [];
    const prepDir = (dir, mode) => {
      let exists = true;
      try { fsx.lstatSync(dir); } catch (e) { if (e && e.code === "ENOENT") exists = false; else return `${dir} cannot be examined`; }
      if (exists) {
        try { assertSafeDir(fsx, dir, cfg.expectedUid, { ancestors: cfg.checkAncestors }); } catch (e) { return e.message; }
        const ls = listGrantDir(dir);
        if (!ls.ok || ls.names.length > 0) return `${dir} is not empty`; // REFUSAL:NOT_EMPTY
        return null;
      }
      try { fsx.mkdirSync(dir, { mode }); fsx.chmodSync(dir, mode); created.push(dir); } catch (e) { return `${dir} could not be created: ${String(e && e.code).slice(0, 40)}`; }
      return null;
    };
    const dirProblem = prepDir(stageDir, 0o700) ?? prepDir(grantDir, 0o755);
    if (dirProblem !== null) { for (const d of created) { try { fsx.rmdirSync(d); } catch { /* an empty directory this verb made; best effort */ } } return refuse("GRANT_DIR_UNSAFE", dirProblem); }
    // From the mount on, every failure is undone by the unseal: no grant file, no mount, COLLECT_ONLY (or the stuck marker and GRANT_MOUNT_STUCK).
    let bindIssued = false;
    const undo = (code, detail) => {
      const left = unsealGrantDir({ stage: true, final: bindIssued });
      if (left.length === 0) return refuse(code, detail);
      return refuse(left.includes("grant-unmount-failed") || left.includes("grant-mount-unreadable") ? "GRANT_MOUNT_STUCK" : code, `${detail}; cleanup incomplete: ${left.join(",")}`);
    };
    if (mountRc(() => mountOps.mountTmpfs(stageDir)) !== 0) return undo("GRANT_MOUNT_FAILED", "the tmpfs could not be mounted"); // step 3, on the STAGE path
    const info1 = readMountInfo();
    if (info1 === null || !isMountPoint(stageDir, info1)) return undo("GRANT_MOUNT_FAILED", "the stage is not a mount point after the mount"); // the mount said yes but the table does not show it: the undo takes it away blind
    try { assertSafeDir(fsx, stageDir, cfg.expectedUid, { ancestors: cfg.checkAncestors }); } catch (e) { return undo("GRANT_MOUNT_FAILED", `the mounted stage is not safe: ${e.message}`); } // step 4
    const lsMounted = listGrantDir(stageDir);
    if (!lsMounted.ok || lsMounted.names.length > 0) return undo("GRANT_MOUNT_FAILED", "the mounted stage is not empty");
    // A close-only grant is issued already expired (expiresAt = issuedAt): the contract's after_expiry rule then allows closing SELLs only.
    const body = {
      class: GRANT_CLASS, grantId: grantRandom(), buildSha: sha, bootId: boot, nonce: grantRandom(), issuedAt: t, expiresAt: t + ttlMs,
      caps: { market, strategyId: sid, strategyParameterHash: shash, maxOrderNotionalKrw, maxOrdersPerKstDay: closeOnly ? 1 : GRANT_LIMITS.maxOrdersPerKstDay, maxOrdersPerGrant: closeOnly ? 1 : GRANT_LIMITS.maxOrdersPerGrant, maxOpenPositions: 1 },
      ownerApprovalRef: ref,
    };
    const text = grantFileText(body);
    const logLine = JSON.stringify({ grantId: body.grantId, issuedAt: t, expiresAt: body.expiresAt, ownerApprovalRef: ref, buildSha: sha, closeOnly, ...(closeOnly ? { quantity: qty } : {}) });
    try {
      // Order: durable log first (a crash after it burns budget and the ref, never grants), nonce record, and the grant file LAST by atomic rename. All inside the stage: nothing is visible at the final path yet.
      atomicWrite(fsx, cfg.stateDir, grantLogFile, `${log.entries.map((e) => JSON.stringify(e)).join("\n")}${log.entries.length ? "\n" : ""}${logLine}\n`, 0o600);
      atomicWrite(fsx, stageDir, stageNonceFile, `${body.nonce}\n`, 0o444);
      atomicWrite(fsx, stageDir, stageGrantFilePath(body.grantId), text, 0o400);
    } catch (e) {
      return undo("GRANT_WRITE_FAILED", String(e && (e.code || e.message)).slice(0, 80)); // step 5 failed
    }
    // Step 6: the remount makes the per-mount AND the superblock options read-only. Step 7: the cloud's own rule, read back from the kernel's table, for the stage.
    if (mountRc(() => mountOps.remount(stageDir, "ro")) !== 0) return undo("GRANT_MOUNT_FAILED", "the remount read-only failed");
    const info2 = readMountInfo();
    if (info2 === null || !isMountPoint(stageDir, info2) || !mountIsReadOnly(stageDir, info2)) return undo("GRANT_NOT_SEALED", "the mount table does not show the stage read-only in both the mount and the superblock options"); // REFUSAL:NOT_SEALED
    // Step 8: ONE bind of the already read-only mount to the final directory. Never a bind followed by a remount: the service must see ro from the start.
    bindIssued = true;
    if (mountRc(() => mountOps.bind(stageDir, grantDir)) !== 0) return undo("GRANT_MOUNT_FAILED", "the bind to the grant directory failed");
    // Step 9: the FINAL path, read back from the kernel's table with the cloud's rule, then looked at: a safe directory that shows exactly this grant and nonce.
    const info3 = readMountInfo();
    if (info3 === null || !isMountPoint(grantDir, info3) || !mountIsReadOnly(grantDir, info3)) return undo("GRANT_NOT_SEALED", "the mount table does not show the grant directory read-only in both the mount and the superblock options"); // REFUSAL:FINAL_NOT_SEALED
    try { assertSafeDir(fsx, grantDir, cfg.expectedUid, { ancestors: cfg.checkAncestors }); } catch (e) { return undo("GRANT_NOT_SEALED", `the bound directory is not safe: ${e.message}`); }
    try {
      const visible = listGrantDir(grantDir);
      const gp = grantFilePath(body.grantId);
      const st = fsx.lstatSync(gp);
      if (!visible.ok || [...visible.names].sort().join() !== [path.basename(gp), GRANT_NONCE_NAME].sort().join()) throw new ControlError("GRANT_NOT_VISIBLE", "the bound directory does not show exactly the grant and the nonce record");
      if (!st.isFile() || st.uid !== cfg.expectedUid || (st.mode & 0o777) !== 0o400 || readNoFollow(fsx, gp) !== text || readNoFollow(fsx, nonceFile) !== `${body.nonce}\n`) throw new ControlError("GRANT_NOT_VISIBLE", "the grant file at the grant directory is not the file that was written");
    } catch (e) { return undo("GRANT_NOT_SEALED", `the grant is not visible at the grant directory: ${String(e && e.message).slice(0, 100)}`); }
    // CP4b D5, the SAME atomic step: the grant exists, so the order mode is written and the runtime restarted into it. Any failure puts the whole host back
    // to COLLECT_ONLY with no grant (the collect verb does that and verifies it); nothing is left half done.
    const entered = await enterOrderMode(body.grantId, cur);
    if (!entered.ok) {
      const back = await collect();
      return refuse("ORDER_MODE_NOT_ENTERED", `${entered.reason}; host ${back.ok ? "back in COLLECT_ONLY with no grant" : `NOT confirmed (${back.code})`}`);
    }
    return { ok: true, code: closeOnly ? "CLOSE_ONLY_GRANT_WRITTEN" : "GRANT_WRITTEN", grantId: body.grantId, expiresAt: body.expiresAt, caps: body.caps, ordersEnabledByController: true, mode: "PAPER_ORDERS" };
  };
  // Writes the order mode file and restarts the runtime into it, verified by the controller's own identified /health. The state record keeps saying
  // COLLECT_ONLY (PAPER_ORDERS is unrepresentable there); a collect-style intent lets the gate permit this verb's own restart.
  const enterOrderMode = async (grantId, cur) => {
    let intentState;
    try {
      const me = deps.selfIdentity();
      intentState = store.write(cur.version, { ...cur, version: cur.version + 1, intent: { verb: "collect", version: cur.version + 1, at: now(), owner: { pid: me.pid, ident: me.ident, bootId: deps.bootId(), atMono: monotonic() } } });
    } catch (e) { return { ok: false, reason: `STATE_WRITE_FAILED:${e.code || "ERROR"}` }; }
    try {
      writeCommissioningModeFile(fsx, cfg.modeFile, grantId, cfg.expectedUid, cfg.checkAncestors);
      if (sys(["restart", RUNTIME_UNIT]) !== 0) throw new ControlError("START_FAILED", RUNTIME_UNIT);
      const deadline = monotonic() + cfg.startCeilingMs;
      let last = null;
      while (monotonic() < deadline) {
        last = await verifyRuntime(deps, cfg, cur.active, "PAPER_ORDERS");
        if (last.ok) {
          store.write(intentState.version, { ...intentState, version: intentState.version + 1, intent: null });
          return { ok: true };
        }
        if (isWrongAnswer(last)) throw new ControlError(last.reason, JSON.stringify(last));
        await sleep(cfg.pollMs);
      }
      throw new ControlError("START_CEILING", "the runtime did not report the order mode in time");
    } catch (e) { return { ok: false, reason: String(e.code || e.message).slice(0, 120) }; }
  };
  // Read-only: never writes, never prints the nonce, the file hash or the approval reference.
  const grantStatus = async () => {
    const l = listGrantDir();
    const log = readGrantLog();
    const out = { ok: true, code: "GRANT_STATUS", grant: null, grantProblem: null, totalMsUsed: log.ok ? totalGrantedMs(log.entries) : null, totalDaysUsed: log.ok ? totalGrantedMs(log.entries) / 86_400_000 : null, budgetDays: 7, logProblem: log.ok ? null : "GRANT_LOG_UNREADABLE" };
    const mi = readMountInfo();
    const sealed = mi !== null && isMountPoint(grantDir, mi) && mountIsReadOnly(grantDir, mi);
    out.sealed = sealed; out.mountStuck = stuckPresent();
    if (!l.ok) return { ...out, grantProblem: "GRANT_DIR_UNREADABLE" };
    const names = l.names.filter((n) => /^grant-/.test(n));
    if (names.length === 0) return out;
    if (names.length > 1) return { ...out, grantProblem: "MORE_THAN_ONE_GRANT" };
    let g = null;
    try { g = parseGrantText(readNoFollow(fsx, path.join(grantDir, names[0]))); } catch { g = null; }
    if (!g) return { ...out, grantProblem: "GRANT_INTEGRITY" };
    let boot = null; try { boot = deps.bootId(); } catch { boot = null; }
    return { ...out, grant: { class: g.class, grantId: g.grantId, issuedAt: g.issuedAt, expiresAt: g.expiresAt, expired: now() > g.expiresAt, bootMatches: boot !== null && g.bootId === boot, remainingOrders: g.caps.maxOrdersPerGrant, remainingOrdersIsUpperBound: true, sealed }, ...(sealed ? {} : { grantProblem: "GRANT_NOT_SEALED" }) };
  };

  const refuse = async (verb) => ({ ok: false, code: "NOT_AVAILABLE", detail: `${verb} is not available in this version` });
  return { status, stop, collect, init, reconcile, reconcileSync, verify, release, maintenance, "grant-orders": grantOrders, "grant-status": grantStatus };
}

// ---- host implementations of the injected effects ---------------------------------------------------------------
// True when the process holds the lock on the controller lock file.
// The wrapper takes the lock with the external `flock` binary on fd 9 and then `exec`s the controller: /proc/locks names the pid of the
// (already exited) flock process, never the controller's pid, so the pid-based check below can NOT see it on the real host (first real
// release 2026-11-18: GATE_DENIED:RELEASE_OWNER_NOT_HOLDING_LOCK). What identifies the holder is the open file: /proc/<pid>/fdinfo/<fd> of the
// controller's own fd 9 lists the lock held through that open file ("lock: ... FLOCK ADVISORY WRITE <pid> <dev>:<ino> ..."). The pid-based
// /proc/locks line is kept as a second accepted proof (a process that locked with flock(2) itself).
const FDINFO_LOCK = /^lock:\s*\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\d+\s+[0-9a-f]+:[0-9a-f]+:(\d+)(?:\s|$)/;
function lockHeldBy(pid, lockFile, readLocks = () => fs.readFileSync("/proc/locks", "utf8"), statIno = (f) => fs.statSync(f).ino,
  listFds = (p) => fs.readdirSync(`/proc/${p}/fd`), readFdinfo = (p, fd) => fs.readFileSync(`/proc/${p}/fdinfo/${fd}`, "utf8")) {
  const ino = statIno(lockFile);
  try {
    for (const fd of listFds(pid)) {
      let text; try { text = readFdinfo(pid, fd); } catch { continue; }
      for (const line of String(text).split("\n")) { const m = FDINFO_LOCK.exec(line); if (m && m[1] === String(ino)) return true; }
    }
  } catch { /* fall through to the /proc/locks proof */ }
  return readLocks().split("\n").some((line) => { const f = line.trim().split(/\s+/); return f[1] === "FLOCK" && f[2] === "ADVISORY" && f[3] === "WRITE" && f[4] === String(pid) && /^[0-9a-f]+:[0-9a-f]+:\d+$/.test(f[5] || "") && f[5].split(":")[2] === String(ino); });
}
// Runs the reviewed host helper's `activate` as a child of the controller (which holds the controller lock). The helper must be a
// root-owned regular file nobody else can write; anything else is refused (status 127). The environment is minimal and fixed.
function runHelperActivate(helper, sha, timeoutMs) {
  if (!SHA.test(String(sha))) return { status: 127 };
  try {
    const st = fs.lstatSync(helper);
    if (!st.isFile() || st.isSymbolicLink() || st.uid !== 0 || (st.mode & 0o022) !== 0) return { status: 127 };
  } catch { return { status: 127 }; }
  const r = spawnSync(helper, ["activate", sha], { stdio: ["ignore", 2, 2], timeout: timeoutMs, env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C" } });
  return { status: r.status === null ? 99 : r.status };
}
// Port of install.sh orders_off_everywhere: fail closed, every query must succeed and make sense.
function ordersOffEverywhere({ root = "", read = (f) => fs.readFileSync(f, "utf8"), show = (a) => { const r = spawnSync("systemctl", ["show", "nusa.service", ...a], { encoding: "utf8", timeout: 10_000 }); if (r.status !== 0) throw new Error("systemctl show failed"); return String(r.stdout).trim(); }, lstat = (f) => fs.lstatSync(f), list = (d) => fs.readdirSync(d) } = {}) {
  try {
    const envFile = `${root}/etc/nusa/cloud-runtime.env`;
    const lines = read(envFile).split("\n");
    const mentions = lines.filter((l) => l.includes("NUSA_PAPER_ORDER_PATH"));
    if (mentions.length < 1 || !mentions.every((l) => l === "NUSA_PAPER_ORDER_PATH=OFF")) return false;
    if (show(["-p", "Id", "--value"]) !== "nusa.service") return false;
    if (show(["-p", "Environment", "--value"]).includes("NUSA_PAPER_ORDER_PATH")) return false;
    let sawRuntime = false;
    for (const part of show(["-p", "EnvironmentFiles", "--value"]).replace(/\s*\(ignore_errors=([a-z]*)\)\s*/g, " $1\n").split("\n")) {
      if (part.trim() === "") continue;
      const [f, flag, extra] = part.trim().split(/\s+/);
      if (extra !== undefined || !flag) return false;
      if (f === envFile) { if (flag !== "no") return false; sawRuntime = true; } else if (f === `${root}/etc/nusa/run-mode.env`) { if (flag !== "no") return false; } else return false;
    }
    if (!sawRuntime) return false;
    const unitDir = `${root}/etc/systemd/system`;
    const files = [`${unitDir}/nusa.service`];
    try { for (const n of list(`${unitDir}/nusa.service.d`)) files.push(`${unitDir}/nusa.service.d/${n}`); } catch (e) { if (e.code !== "ENOENT") return false; }
    for (const f of files) { if (!lstat(f).isFile()) return false; if (read(f).split("\n").some((l) => /^\s*Environment=.*NUSA_PAPER_ORDER_PATH/.test(l))) return false; }
    try { if (read(`${root}/etc/nusa/run-mode.env`).trim() !== "NUSA_RUN_MODE=COLLECT_ONLY") return false; } catch (e) { if (e.code !== "ENOENT") return false; }
    return true;
  } catch { return false; }
}

// Canonical text of an address as written in /proc/net/tcp (4 hex bytes, little-endian) and /proc/net/tcp6 (four 32-bit
// little-endian words). IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) are folded to plain IPv4 so both tables compare.
function procAddress(hex) {
  const bytes = [];
  if (hex.length === 8) { for (let i = 0; i < 8; i += 2) bytes.push(parseInt(hex.slice(i, i + 2), 16)); return bytes.reverse().join("."); }
  if (hex.length !== 32) return null;
  for (let w = 0; w < 32; w += 8) { const word = []; for (let i = 0; i < 8; i += 2) word.push(parseInt(hex.slice(w + i, w + i + 2), 16)); bytes.push(...word.reverse()); }
  if (bytes.slice(0, 10).every((x) => x === 0) && bytes[10] === 0xff && bytes[11] === 0xff) return bytes.slice(12).join(".");
  return bytes.map((x) => x.toString(16).padStart(2, "0")).join("");
}
function canonicalAddress(text) {
  const m = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(text);
  if (m) return m[1];
  if (/^::1$/.test(text)) return "00000000000000000000000000000001";
  return text;
}
// Socket inodes of ESTABLISHED connections that are exactly the SERVER side of the connection the controller opened: the
// local address and port equal the client's remote address and port, and the remote address and port equal the client's
// local ones. Ports alone are never enough.
function serverSideInodes(readFile, { serverAddress, serverPort, clientAddress, clientPort }) {
  const hexPort = (n) => n.toString(16).toUpperCase().padStart(4, "0");
  const wantServer = canonicalAddress(serverAddress);
  const wantClient = canonicalAddress(clientAddress);
  const inodes = [];
  for (const table of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    let text;
    try { text = readFile(table); } catch { continue; }
    for (const line of text.split("\n").slice(1)) {
      const f = line.trim().split(/\s+/);
      // inode 0 is a connection the kernel completed but the server has not accept()ed yet: it has no owner process to find.
      if (f.length < 10 || f[3] !== "01" || f[9] === "0") continue;
      const [la, lp] = f[1].split(":"); const [ra, rp] = f[2].split(":");
      if (!la || !ra || lp !== hexPort(serverPort) || rp !== hexPort(clientPort)) continue;
      if (procAddress(la) === wantServer && procAddress(ra) === wantClient) inodes.push(f[9]);
    }
  }
  return inodes;
}
function pidsHoldingInodes(inodes) {
  const want = new Set(inodes);
  const pids = [];
  for (const pid of fs.readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
    let fds;
    try { fds = fs.readdirSync(`/proc/${pid}/fd`); } catch { continue; }
    for (const fd of fds) {
      let target;
      try { target = fs.readlinkSync(`/proc/${pid}/fd/${fd}`); } catch { continue; }
      const m = /^socket:\[(\d+)\]$/.exec(target);
      if (m && want.has(m[1])) { pids.push(Number(pid)); break; }
    }
  }
  return pids;
}
// GET /health over one connection the controller owns; the sender is identified while that connection is open.
// A connection the kernel has completed but the server has not accept()ed yet shows inode 0 and has no owner process, so
// right after connect() the owner can legitimately be unknown (a busy runtime during start-up accepts late). The controller
// therefore waits, polling the kernel table, until exactly one accepted server-side socket exists (or the identification
// budget runs out), and only THEN sends the request. A first real-host run (2026-11-16) failed with SENDER_UNKNOWN here.
function hostIdentifiedHealth(port, { host = "127.0.0.1", timeoutMs = 5000, identifyBudgetMs = 3000, pollMs = 20, readTable = (f) => fs.readFileSync(f, "utf8") } = {}) {
  const net = require("node:net");
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const diag = { attempts: 0, waitedMs: 0, inodes: [], holders: 0, tableErrors: 0, tableError: null, requestSent: false, responseStatus: null, bodyParsed: false, responseBytes: 0 };
    const fail = (e) => { clearTimeout(timer); try { socket.destroy(); } catch { /* already closed */ } e.diag = diag; reject(e); };
    const timer = setTimeout(() => fail(new Error("health timeout")), timeoutMs);
    let ownerPids = null;
    const chunks = [];
    socket.once("connect", () => {
      const t0 = process.hrtime.bigint();                                  // monotonic: a wall-clock change cannot stretch the budget
      const elapsedMs = () => Number((process.hrtime.bigint() - t0) / 1_000_000n);
      // A /proc read failure is recorded (and still treated as "no match"), so it can be told apart from "no such socket".
      const tracked = (f) => { try { return readTable(f); } catch (e) { diag.tableErrors += 1; diag.tableError = String((e && e.code) || (e && e.message) || e).slice(0, 40); throw e; } };
      const identify = () => {
        let inodes = [];
        try { inodes = serverSideInodes(tracked, { serverAddress: socket.remoteAddress, serverPort: port, clientAddress: socket.localAddress, clientPort: socket.localPort }); } catch { inodes = []; }
        diag.attempts += 1; diag.waitedMs = elapsedMs(); diag.inodes = inodes.slice(0, 4);
        if (inodes.length > 1) return finish([]);                       // ambiguous: the sender is unknown
        if (inodes.length === 0 && diag.waitedMs < identifyBudgetMs) return void setTimeout(identify, pollMs);
        // Exactly one matching server-side socket, or the sender is unknown.
        const inode = inodes.length === 1 ? inodes[0] : null;
        let pids = [];
        try { pids = inode === null ? [] : pidsHoldingInodes([inode]); } catch { pids = []; }
        finish(pids);
      };
      const finish = (pids) => {
        ownerPids = pids; diag.holders = pids.length;
        // The request is ONLY sent to a sender that was identified (holders were read while the connection was open and BEFORE
        // the request). An unidentified peer never receives it: the connection is closed and the sender is unknown.
        if (pids.length === 0) { clearTimeout(timer); socket.destroy(); resolve({ body: null, ownerPids: [], diag }); return; }
        diag.requestSent = true;
        socket.write(`GET /health HTTP/1.0\r\nHost: ${host}:${port}\r\nConnection: close\r\n\r\n`);
      };
      identify();
    });
    socket.on("data", (c) => chunks.push(c));
    socket.on("error", (e) => fail(e));
    socket.on("end", () => {
      clearTimeout(timer);
      const raw = Buffer.concat(chunks);
      const text = raw.toString("utf8");
      const split = text.indexOf("\r\n\r\n");
      const head = split < 0 ? text : text.slice(0, split);
      let body = null;
      const status = /^HTTP\/1\.[01] (\d{3}) /.exec(head);
      diag.responseStatus = status ? Number(status[1]) : null; diag.responseBytes = raw.length;
      if (/^HTTP\/1\.[01] 200 /.test(head) && !/transfer-encoding:\s*chunked/i.test(head)) { try { body = JSON.parse(text.slice(split + 4)); } catch { body = null; } }
      diag.bodyParsed = body !== null;
      // Every process that holds the server-side socket is in the list; a foreign process could only answer by receiving the
      // descriptor from one of them.
      resolve({ body, ownerPids: ownerPids || [], diag });
    });
  });
}

async function main(argv) {
  const [verb, ...args] = argv;
  const sys = (a) => { const r = spawnSync("systemctl", a, { stdio: ["ignore", "ignore", "inherit"], timeout: 120_000 }); return r.status === null ? 99 : r.status; };
  // Age of the unit's current activation, from systemd's monotonic timestamp (microseconds, CLOCK_MONOTONIC).
  const unitActiveAgeMs = (unit) => {
    const r = spawnSync("systemctl", ["show", "-p", "ActiveEnterTimestampMonotonic", "--value", unit], { encoding: "utf8", timeout: 10_000 });
    const us = Number(String(r.stdout).trim());
    if (r.status !== 0 || !Number.isSafeInteger(us) || us <= 0) throw new Error("no activation timestamp");
    return Number(process.hrtime.bigint() / 1000n - BigInt(us)) / 1000;
  };
  const startTicks = (pid) => { const t = fs.readFileSync(`/proc/${pid}/stat`, "utf8"); const f = t.slice(t.lastIndexOf(")") + 2).split(" "); return f[19]; };
  const ctl = makeController({ systemctl: sys, identifiedHealth: hostIdentifiedHealth, unitActiveAgeMs,
    selfIdentity: () => ({ pid: process.pid, ident: startTicks(process.pid) }),
    processIdentity: (pid) => { try { return startTicks(pid); } catch { return null; } },
    bootId: () => fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(), cgroupOf: (pid) => fs.readFileSync(`/proc/${pid}/cgroup`, "utf8"),
    cmdlineIsRelease: (pid) => { const a = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0"); return a.some((x) => x.endsWith("nusa-control.js")) && a.includes("release"); },
    lockHeldBy: (pid) => lockHeldBy(pid, path.join(DEFAULTS.runDir, "lock")),
    ordersOff: () => ordersOffEverywhere(),
    callerUid: () => (process.getuid ? process.getuid() : null),
    runHelper: (sha) => runHelperActivate(DEFAULTS.helperPath, sha, DEFAULTS.activateTimeoutMs) });
  const known = ["status", "stop", "collect", "init", "reconcile", "verify", "release", "maintenance", "grant-orders", "grant-status"];
  if (!known.includes(verb)) { process.stdout.write(`${JSON.stringify({ ok: false, code: "UNKNOWN_VERB", known })}\n`); return 64; }
  const readonly = args.includes("--readonly");
  const out = await ctl[verb](...args.filter((a) => a !== "--readonly"), ...(readonly && ["reconcile", "verify"].includes(verb) ? [{ readonly: true }] : []));
  process.stdout.write(`${JSON.stringify(out)}\n`);
  return out.ok ? 0 : 1;
}

module.exports = { runHelperActivate, lockHeldBy, ordersOffEverywhere, RELEASE_PHASES, RELEASE_OUTCOMES, DEFAULTS, makeController, validateState, stateStore, writeModeFile, writeCommissioningModeFile, ORDER_MODE_RE, CLOSE_ONLY_ORDER_MODE_MS, assertSafeDir, hostIdentifiedHealth, serverSideInodes, procAddress, UNITS, BOOT_UNITS, SCHEMA_VERSION, ControlError, canonicalJson, grantHash, parseGrantText, GRANT_LIMITS, BASELINE_STRATEGY, mountIsReadOnly, isMountPoint, realMountOps, GRANT_MOUNT_STUCK_NAME };
if (require.main === module) main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { process.stdout.write(`${JSON.stringify({ ok: false, code: "INTERNAL", detail: String(e && e.message) })}\n`); process.exit(70); });
