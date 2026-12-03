"use strict";
// CP1 (WO-RISK-20261202-COMMISSIONING-CP1-GRANT-VERB): the commissioning grant verbs of the host controller. Real temp directories with
// a fake systemd, health, clock and boot id. No network, no secret, no real host. Orders stay OFF: the verb writes a grant file and never
// changes the mode. Each refusal has its own case, and every case was mutation-checked (the check removed makes a case fail).
const test = require("node:test");
const assert = require("node:assert/strict");
const { BASELINE_ID, BASELINE_HASH } = require("./helpers/baseline-pin.js");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
// NUSA_CONTROL_UNDER_TEST lets the mutation check point the same tests at a copy of the controller with one check removed.
const { makeFakeMountHost } = require("./helpers/fake-mount-host.js");
const mod = require(process.env.NUSA_CONTROL_UNDER_TEST || "../deploy/control/nusa-control.js");
const { makeController, stateStore, validateState, writeModeFile, UNITS } = mod;

// CP11: the unseal removes the grant directory and the stage with it, so "nothing there" is an absent directory as well as an empty one.
const lsDir = (d) => { try { return fs.readdirSync(d); } catch (e) { if (e && e.code === "ENOENT") return []; throw e; } };
const lsGrant = (w) => lsDir(w.grantDir);
const A = "a".repeat(40);
const B = "b".repeat(40);
const UID = process.getuid ? process.getuid() : 0;
const posixOnly = process.platform === "win32" ? { skip: "the controller runs only on the Linux host" } : {};
const NOW = Date.UTC(2026, 11, 2, 3, 0, 0);
const HOUR = 3_600_000;
const HASH = BASELINE_HASH;
class Crash extends Error {}

function world(opts = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-grant-"));
  const mk = (d, mode) => { fs.mkdirSync(d, { recursive: true }); fs.chmodSync(d, mode); return d; };
  const stateDir = mk(path.join(base, "state"), 0o700);
  const runDir = mk(path.join(base, "run"), 0o700);
  const grantDir = mk(path.join(base, "grants"), 0o755);
  const etc = mk(path.join(base, "etc"), 0o755);
  mk(path.join(base, "releases", A), 0o755); mk(path.join(base, "releases", B), 0o755);
  const currentLink = path.join(base, "current");
  fs.symlinkSync(path.join(base, "releases", A), currentLink);
  const modeFile = path.join(etc, "run-mode.env");
  fs.writeFileSync(modeFile, "NUSA_RUN_MODE=COLLECT_ONLY\n");
  const units = Object.fromEntries(UNITS.map((u) => [u, { active: true, enabled: true }]));
  const w = { base, stateDir, runDir, grantDir, modeFile, currentLink, units, now: NOW, boot: "boot-A", orders: true, uid: 0, healthy: true, runMode: "COLLECT_ONLY", position: { market: "KRW-BTC", quantity: 0.002 }, ops: 0, crashAt: null, dead: false, mutating: [], opened: [], failUnlink: false, calls: [] };
  const tick = (what, record = true) => { if (w.dead) throw new Crash("dead"); w.ops += 1; if (record) w.mutating.push(what); if (w.crashAt !== null && w.ops === w.crashAt) { w.dead = true; throw new Crash("crash"); } };
  const host = makeFakeMountHost(grantDir, { onOp: (n) => tick(n, false) });
  const fsx = host.guard({
    ...fs,
    openSync: (f, flags, mode) => { if (typeof flags === "number" && (flags & (fs.constants.O_CREAT | fs.constants.O_WRONLY))) { tick("open"); w.opened.push(String(f)); } return fs.openSync(f, flags, mode); },
    writeSync: (...a) => { tick("write"); return fs.writeSync(...a); },
    fsyncSync: (fd) => { tick("fsync"); return fs.fsyncSync(fd); },
    renameSync: (a, b) => { tick("rename"); return fs.renameSync(a, b); },
    unlinkSync: (f) => { tick("unlink"); if (w.failUnlink && /grant-/.test(String(f))) throw Object.assign(new Error("EPERM"), { code: "EPERM" }); return fs.unlinkSync(f); },
    writeFileSync: (...a) => { tick("writeFile"); return fs.writeFileSync(...a); },
  });
  const systemctl = (args) => {
    const [verb, ...rest] = args; const unit = rest.filter((a) => a !== "--quiet")[0]; const u = units[unit];
    if (["stop", "disable", "enable", "start", "restart"].includes(verb)) w.calls.push(args.join(" "));
    if (!u) return 4;
    switch (verb) {
      case "stop": u.active = false; return 0;
      case "disable": u.enabled = false; return 0;
      case "enable": u.enabled = true; return 0;
      case "start": case "restart": u.active = true; if (unit === "nusa.service") w.runMode = /^NUSA_RUN_MODE=PAPER_ORDERS\nNUSA_COMMISSIONING_GRANT_ID=[0-9a-f]{32}\n$/.test(fs.readFileSync(modeFile, "utf8").replace(/\r\n/g, "\n")) ? "PAPER_ORDERS" : "COLLECT_ONLY"; return 0;
      case "is-active": return u.active ? 0 : 3;
      case "is-enabled": return u.enabled ? 0 : 1;
      default: return 1;
    }
  };
  let counter = 0;
  w.ctl = makeController({
    fs: fsx, systemctl, mountOps: host,
    identifiedHealth: async () => {
      if (!w.healthy || !units["nusa.service"].active) return { body: null, ownerPids: [] };
      return { body: { runtime: { runMode: w.runMode, sourceCommitSha: path.basename(fs.readlinkSync(currentLink)) } }, ownerPids: [4242] };
    },
    cgroupOf: () => "0::/system.slice/nusa.service",
    selfIdentity: () => ({ pid: 4001, ident: "t1" }), processIdentity: (pid) => (pid === 4001 && w.processAlive !== false ? "t1" : null),
    bootId: () => { if (w.boot === null) throw new Error("no boot id"); return w.boot; },
    ordersOff: async () => w.orders,
    callerUid: () => w.uid,
    openCommissioningPosition: async () => w.position,
    randomId: () => { counter += 1; return crypto.createHash("sha256").update(`id${counter}`).digest("hex").slice(0, 32); },
    now: () => w.now, monotonic: () => w.now, sleep: async (ms) => { w.now += ms; },
    config: { stateDir, runDir, grantDir, releasesDir: path.join(base, "releases"), modeFile, currentLink, startCeilingMs: 60_000, pollMs: 5_000, expectedUid: UID, checkAncestors: false },
  });
  w.host = host; w.stageDir = `${grantDir}-stage`;
  w.store = stateStore(fs, stateDir, UID);
  w.store.create({ schemaVersion: 1, version: 1, desired: "COLLECT_ONLY", active: A, adopted: true, proven: [], attempt: null, grant: null, intent: null });
  w.state = () => w.store.read().state;
  w.grantFiles = () => lsDir(grantDir).filter((n) => /^grant-.*\.json$/.test(n));
  w.logFile = path.join(stateDir, "grant-log.jsonl");
  w.log = () => (fs.existsSync(w.logFile) ? fs.readFileSync(w.logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  w.snapshot = () => JSON.stringify({ state: fs.readFileSync(path.join(stateDir, "state.json"), "utf8"), mode: fs.readFileSync(modeFile, "utf8"), grants: lsDir(grantDir).sort(), log: fs.existsSync(w.logFile) ? fs.readFileSync(w.logFile, "utf8") : null, link: fs.readlinkSync(currentLink) });
  return w;
}

let refN = 0;
const freshRef = (day = "20261202") => { refN += 1; return `OWNER-${day}-ref${String(refN).padStart(4, "0")}`; };
const open = (o = {}) => {
  const a = ["--class", o.cls ?? "commissioning", "--ttl", String(o.ttl ?? 24), "--sha", o.sha ?? A, "--strategy-id", o.sid ?? BASELINE_ID, "--strategy-hash", o.hash ?? HASH, ...(o.market === null ? [] : ["--market", o.market ?? "KRW-BTC"]), "--scaled-max-order-notional", String(o.scaled ?? 20000)];
  if (o.ref !== null) a.push("--approval-ref", o.ref ?? freshRef());
  return a;
};
const closeArgs = (o = {}) => ["--class", "commissioning", "--close-only", "--sha", o.sha ?? A, "--strategy-id", BASELINE_ID, "--strategy-hash", HASH, "--approval-ref", o.ref ?? freshRef(), "--side", o.side ?? "SELL", "--market", o.market ?? "KRW-BTC", "--quantity", String(o.quantity ?? 0.001)];
const seedLog = (w, entries) => fs.writeFileSync(w.logFile, entries.map((e) => `${JSON.stringify(e)}\n`).join(""), { mode: 0o600 });

// An independent reading of the CP2 grant_file_contract (not the controller's own parser): canonical JSON, the field list, the hash, the validity rules.
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v !== null && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}` : JSON.stringify(v));
function contractVerify(text, { buildSha, bootId, nonce, now }) {
  let o; try { o = JSON.parse(text); } catch { return "GRANT_INTEGRITY"; }
  const fields = ["class", "grantId", "buildSha", "bootId", "nonce", "issuedAt", "expiresAt", "caps", "ownerApprovalRef", "fileSha256"];
  if (!o || typeof o !== "object" || Object.keys(o).sort().join() !== [...fields].sort().join()) return "GRANT_INTEGRITY";
  if (text !== `${canon(o)}\n`) return "GRANT_INTEGRITY";
  const { fileSha256, ...rest } = o;
  if (crypto.createHash("sha256").update(canon(rest)).digest("hex") !== fileSha256) return "GRANT_INTEGRITY";
  if (o.class !== "COMMISSIONING") return "GRANT_INTEGRITY";
  if (o.buildSha !== buildSha) return "BUILD_MISMATCH";
  if (o.bootId !== bootId || o.nonce !== nonce) return "GRANT_INTEGRITY";
  if (!(o.expiresAt - o.issuedAt <= 24 * HOUR)) return "GRANT_INTEGRITY";
  if (now < o.issuedAt) return "CLOCK";
  if (now > o.expiresAt) return "EXPIRED";
  return "OK";
}

test("B1: a valid request writes one 0400 canonical grant, a nonce record and a log record, then the commissioning order mode (CP4b D5) and nothing else", posixOnly, async () => {
  const w = world();
  const before = JSON.parse(w.snapshot());
  const r = await w.ctl["grant-orders"](...open());
  assert.equal(r.code, "GRANT_WRITTEN"); assert.equal(r.ok, true); assert.equal(r.ordersEnabledByController, true); assert.equal(r.mode, "PAPER_ORDERS");
  const files = w.grantFiles(); assert.equal(files.length, 1);
  const file = path.join(w.grantDir, files[0]);
  assert.equal(fs.statSync(file).mode & 0o777, 0o400);
  const text = fs.readFileSync(file, "utf8"); const g = JSON.parse(text);
  assert.equal(g.class, "COMMISSIONING"); assert.equal(g.buildSha, A); assert.equal(g.bootId, "boot-A");
  assert.equal(g.issuedAt, NOW); assert.equal(g.expiresAt, NOW + 24 * HOUR); assert.equal(g.ownerApprovalRef.startsWith("OWNER-"), true);
  assert.deepEqual(g.caps, { market: "KRW-BTC", strategyId: BASELINE_ID, strategyParameterHash: HASH, maxOrderNotionalKrw: 10000, maxOrdersPerKstDay: 4, maxOrdersPerGrant: 4, maxOpenPositions: 1 });
  const nonceText = fs.readFileSync(path.join(w.grantDir, "commissioning-nonce"), "utf8");
  assert.equal(nonceText, `${g.nonce}\n`);
  assert.equal(contractVerify(text, { buildSha: A, bootId: "boot-A", nonce: g.nonce, now: NOW + HOUR }), "OK");
  assert.equal(w.log().length, 1); assert.equal(w.log()[0].grantId, g.grantId);
  const after = JSON.parse(w.snapshot());
  const st = JSON.parse(after.state);
  assert.equal(st.desired, "COLLECT_ONLY", "the state record still says COLLECT_ONLY: PAPER_ORDERS is not representable there"); assert.equal(st.intent, null); assert.equal(st.active, A); assert.equal(st.grant, null);
  assert.equal(after.mode, `NUSA_RUN_MODE=PAPER_ORDERS\nNUSA_COMMISSIONING_GRANT_ID=${g.grantId}\n`, "the order mode names this very grant"); assert.equal(after.link, before.link);
  assert.deepEqual(w.calls, ["restart nusa.service"], "only the runtime was restarted (into the order mode); nothing was stopped, disabled or enabled");
  assert.equal(lsGrant(w).some((n) => n.endsWith(".tmp")), false);
});

test("T1: every refusal is its own case, refuses with its code and changes nothing", posixOnly, async () => {
  const cases = [
    ["WRONG_CLASS", "NOT_AVAILABLE", () => {}, () => open({ cls: "paper" })],
    ["BAD_ARGS_UNKNOWN_FLAG", "BAD_ARGS", () => {}, () => [...open(), "--force", "yes"]],
    ["BAD_ARGS_DUPLICATE", "BAD_ARGS", () => {}, () => [...open(), "--ttl", "1"]],
    ["NOT_ROOT", "NOT_ROOT", (w) => { w.uid = 1000; }],
    ["APPROVAL_REF_MISSING", "APPROVAL_REF_MISSING", () => {}, () => open({ ref: null })],
    ["APPROVAL_REF_FORMAT", "APPROVAL_REF_FORMAT", () => {}, () => open({ ref: "owner said yes" })],
    ["APPROVAL_REF_STALE", "APPROVAL_REF_STALE", () => {}, () => open({ ref: freshRef("20261120") })],
    ["APPROVAL_REF_FUTURE", "APPROVAL_REF_FUTURE", () => {}, () => open({ ref: freshRef("20261210") })],
    ["APPROVAL_REF_REUSED", "APPROVAL_REF_REUSED", (w) => seedLog(w, [{ grantId: "x", issuedAt: NOW - 1000, expiresAt: NOW - 500, ownerApprovalRef: "OWNER-20261202-reused1" }]), () => open({ ref: "OWNER-20261202-reused1" })],
    ["CLOCK_UNREADABLE", "CLOCK_UNREADABLE", (w) => { w.now = Number.NaN; }],
    ["BAD_SHA", "BAD_SHA", () => {}, () => open({ sha: "nothex" })],
    ["BUILD_MISMATCH", "BUILD_MISMATCH", () => {}, () => open({ sha: B })],
    ["TTL_INVALID", "TTL_INVALID", () => {}, () => open({ ttl: "soon" })],
    ["TTL_MIN", "TTL_INVALID", () => {}, () => open({ ttl: 1e-9 })],
    ["TTL_TOO_LONG", "TTL_TOO_LONG", () => {}, () => open({ ttl: 24.5 })],
    ["STRATEGY_PIN", "STRATEGY_PIN_INVALID", () => {}, () => open({ hash: "nothash" })],
    ["NOT_BASELINE_ID", "NOT_BASELINE_STRATEGY", () => {}, () => open({ sid: "baseline-v1" })],
    ["NOT_BASELINE_HASH", "NOT_BASELINE_STRATEGY", () => {}, () => open({ hash: "c".repeat(64) })],
    ["MINIMUM_ORDER", "MINIMUM_ORDER_CANNOT_FIT", () => {}, () => open({ scaled: 10000 })],
    ["LIVE_GRANT", "LIVE_GRANT_PRESENT", (w) => fs.writeFileSync(path.join(w.grantDir, `grant-${"0".repeat(32)}.json`), "x")],
    ["STATE_MODE", "NOT_COLLECT_ONLY", (w) => { const s = w.state(); w.store.write(s.version, { ...s, version: s.version + 1, desired: "STOPPED" }); }],
    ["MODE_FILE", "MODE_FILE_NOT_COLLECT_ONLY", (w) => fs.writeFileSync(w.modeFile, "NUSA_RUN_MODE=STOPPED\n")],
    ["ORDERS_NOT_OFF", "ORDERS_NOT_OFF", (w) => { w.orders = false; }],
    ["UNHEALTHY", "COLLECTOR_UNHEALTHY", (w) => { w.healthy = false; }],
    ["STOP_REQUESTED", "STOP_REQUESTED", (w) => fs.writeFileSync(path.join(w.runDir, "stop-requested"), "{}", { mode: 0o600 })],
    ["LOG_UNREADABLE", "GRANT_LOG_UNREADABLE", (w) => fs.writeFileSync(w.logFile, "not json\n", { mode: 0o600 })],
    ["CLOCK_BACKWARDS", "CLOCK_BACKWARDS", (w) => seedLog(w, [{ grantId: "x", issuedAt: NOW + HOUR, expiresAt: NOW + 2 * HOUR, ownerApprovalRef: "OWNER-20261202-future1" }])],
    ["TOTAL", "TOTAL_DAYS_EXCEEDED", (w) => seedLog(w, Array.from({ length: 6 }, (_, i) => ({ grantId: `g${i}`, issuedAt: NOW - (i + 2) * 24 * HOUR, expiresAt: NOW - (i + 1) * 24 * HOUR, ownerApprovalRef: `OWNER-20261120-old${i}xx` })).concat([{ grantId: "g9", issuedAt: NOW - 30 * HOUR, expiresAt: NOW - 29 * HOUR, ownerApprovalRef: "OWNER-20261120-old9xx" }]))],
  ];
  for (const [name, code, setup, mkArgs] of cases) {
    const w = world(); setup(w);
    const before = w.snapshot();
    const r = await w.ctl["grant-orders"](...(mkArgs ? mkArgs(w) : open()));
    assert.equal(r.ok, false, `${name}: ${JSON.stringify(r)}`); assert.equal(r.code, code, `${name}: ${JSON.stringify(r)}`);
    assert.equal(w.grantFiles().length, name === "LIVE_GRANT" ? 1 : 0, `${name}: no grant may be written`);
    assert.equal(w.snapshot(), before, `${name}: nothing may change`);
    assert.equal(fs.existsSync(path.join(w.grantDir, "commissioning-nonce")), false, `${name}: no nonce record`);
  }
});

test("T1: boundaries that must pass: 24 h exactly, the minimum order exactly, the 7th day exactly", posixOnly, async () => {
  let w = world();
  assert.equal((await w.ctl["grant-orders"](...open({ ttl: 24 }))).code, "GRANT_WRITTEN");
  w = world(); assert.equal((await w.ctl["grant-orders"](...open({ scaled: 10100 }))).code, "GRANT_WRITTEN"); // 0.5 x 10100 = 5050
  assert.equal(JSON.parse(fs.readFileSync(path.join(w.grantDir, w.grantFiles()[0]), "utf8")).caps.maxOrderNotionalKrw, 5050);
  w = world(); w.now = NOW; seedLog(w, Array.from({ length: 6 }, (_, i) => ({ grantId: `g${i}`, issuedAt: NOW - (i + 3) * 24 * HOUR, expiresAt: NOW - (i + 2) * 24 * HOUR, ownerApprovalRef: `OWNER-20261120-old${i}xx` })));
  assert.equal((await w.ctl["grant-orders"](...open())).code, "GRANT_WRITTEN"); // 6 x 24 h + 24 h = 7 days exactly
  const second = await w.ctl["grant-orders"](...open());
  assert.equal(second.code, "LIVE_GRANT_PRESENT", "a second grant while one is live is refused");
});

test("T2: a crash at every step leaves 'nothing granted' or a complete, consistent grant, never a half-written file", posixOnly, async () => {
  let crashedWithoutGrant = 0; let n = 1;
  for (; n < 60; n += 1) {
    const w = world(); w.crashAt = null; const base = w.ops; w.crashAt = base + n;
    let r;
    try { r = await w.ctl["grant-orders"](...open()); } catch (e) { if (!(e instanceof Crash)) throw e; }
    const files = w.grantFiles();
    assert.equal(lsGrant(w).filter((x) => /^grant-/.test(x) && x.endsWith(".tmp")).length, 0);
    // CP4b D5: whatever step the crash hit, the next periodic verify (or the boot gate) brings the host back: COLLECT_ONLY mode file, no grant, no orders.
    const crashedMode = fs.readFileSync(w.modeFile, "utf8");
    assert.match(crashedMode, /^NUSA_RUN_MODE=COLLECT_ONLY\n$|^NUSA_RUN_MODE=PAPER_ORDERS\nNUSA_COMMISSIONING_GRANT_ID=[0-9a-f]{32}\n$/, `step ${n}: the mode file is a whole file`);
    if (files.length === 0) { crashedWithoutGrant += 1; assert.notEqual(r && r.code, "GRANT_WRITTEN", `step ${n}`); } else {
      const text = fs.readFileSync(path.join(w.grantDir, files[0]), "utf8"); const g = JSON.parse(text);
      assert.equal(fs.readFileSync(path.join(w.grantDir, "commissioning-nonce"), "utf8"), `${g.nonce}\n`, `step ${n}: nonce record`);
      assert.equal(w.log().some((e) => e.grantId === g.grantId), true, `step ${n}: log record`);
      assert.equal(contractVerify(text, { buildSha: A, bootId: "boot-A", nonce: g.nonce, now: NOW }), "OK", `step ${n}: grant must be whole`);
    }
    const wasDead = w.dead;
    if (wasDead) {
      w.dead = false; w.crashAt = null; w.processAlive = false; // the crashed controller process is gone
      const v = await w.ctl.verify();
      assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n", `step ${n}: after the recovery verify the mode is COLLECT_ONLY (${JSON.stringify(v)})`);
      assert.deepEqual(lsGrant(w).filter((x) => /grant-|nonce/.test(x)), [], `step ${n}: no grant is left`);
      assert.equal(w.runMode === "PAPER_ORDERS" && w.units["nusa.service"].active, false, `step ${n}: no runtime keeps running in the order mode`);
    }
    if (!wasDead) break;
  }
  assert.ok(crashedWithoutGrant >= 8, `expected many crash points without a grant, saw ${crashedWithoutGrant}`);
  assert.ok(n < 60, "the verb finished once the crash point passed its last step");
});

test("T2: the grant is written to a temp name, fsynced, then renamed (never opened under its final name)", posixOnly, async () => {
  const w = world(); await w.ctl["grant-orders"](...open());
  const seq = w.mutating.join(",");
  assert.match(seq, /(open,write,fsync,rename,fsync,){2}open,write,fsync,rename,fsync/);
  assert.match(seq, /^(open,write,fsync,rename,fsync,){3}/, "log, nonce record, then the grant file LAST; the order mode comes after the grant exists");
  assert.equal(w.opened.some((f) => /grant-[0-9a-f]{32}\.json$/.test(f)), false, "the final name is only ever the target of a rename");
  assert.equal(w.opened.filter((f) => /\.grant-[0-9a-f]{32}\.json.*\.tmp$/.test(f)).length, 1);
});

test("T3: the file is accepted by an independent contract verifier and any one-byte change is refused", posixOnly, async () => {
  const w = world(); await w.ctl["grant-orders"](...open());
  const text = fs.readFileSync(path.join(w.grantDir, w.grantFiles()[0]), "utf8"); const g = JSON.parse(text);
  const ctx = { buildSha: A, bootId: "boot-A", nonce: g.nonce, now: NOW + HOUR };
  assert.equal(contractVerify(text, ctx), "OK");
  assert.equal(text.endsWith("}\n") && !text.endsWith("}\n\n"), true);
  assert.deepEqual(Object.keys(g), Object.keys(g).slice().sort(), "keys are sorted");
  let refused = 0;
  for (let i = 0; i < text.length; i += 1) {
    const flipped = `${text.slice(0, i)}${String.fromCharCode(text.charCodeAt(i) ^ 1)}${text.slice(i + 1)}`;
    assert.notEqual(contractVerify(flipped, ctx), "OK", `byte ${i} changed and still accepted`); refused += 1;
  }
  assert.equal(refused, text.length);
  assert.equal(contractVerify(text, { ...ctx, buildSha: B }), "BUILD_MISMATCH");
  assert.equal(contractVerify(text, { ...ctx, now: NOW + 25 * HOUR }), "EXPIRED");
});

test("T4: stop removes the grant first and ends orders; collect removes it; a reboot (volatile dir) leaves none; PAPER_ORDERS stays unselectable", posixOnly, async () => {
  let w = world(); await w.ctl["grant-orders"](...open());
  assert.equal(w.grantFiles().length, 1);
  const s = await w.ctl.stop();
  assert.equal(s.ok, true);
  assert.deepEqual(lsGrant(w), [], "stop removes the grant file and the nonce record");
  assert.equal(Object.values(w.units).every((u) => !u.active && !u.enabled), true);
  assert.equal(w.state().desired, "STOPPED");
  assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n", "stop puts the mode file back to COLLECT_ONLY");

  w = world(); await w.ctl["grant-orders"](...open());
  const c = await w.ctl.collect();
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.deepEqual(lsGrant(w), [], "collect removes the grant");
  assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n"); assert.equal(w.runMode, "COLLECT_ONLY", "the runtime was restarted back into COLLECT_ONLY");

  w = world(); await w.ctl["grant-orders"](...open());
  for (const n of lsGrant(w)) fs.unlinkSync(path.join(w.grantDir, n)); // tmpfs is erased by a reboot
  w.boot = "boot-B"; w.units["nusa.service"].active = false; // the process is gone; the boot start gate decides how it starts
  const gate = w.ctl.reconcileSync(); assert.equal(gate.ok, true, JSON.stringify(gate)); w.units["nusa.service"].active = true; w.runMode = "COLLECT_ONLY";
  assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n", "the boot gate always starts the runtime in COLLECT_ONLY");
  const st = await w.ctl["grant-status"]();
  assert.equal(st.grant, null);
  assert.equal((await w.ctl["grant-orders"](...open())).code, "GRANT_WRITTEN", "a new boot starts with no grant; a new ref grants again");
  assert.equal((await w.ctl["grant-status"]()).grant.bootMatches, true);

  // without a grant, and with one, desired PAPER_ORDERS is refused as today
  const base = { schemaVersion: 1, version: 2, desired: "PAPER_ORDERS", active: A, adopted: true, proven: [], attempt: null, grant: null, intent: null };
  assert.throws(() => validateState(base), /PAPER_ORDERS is not available/);
  assert.throws(() => validateState({ ...base, grant: { grantId: "x" } }), /grant/);
  const modeBefore = fs.readFileSync(w.modeFile, "utf8"); // the live commissioning order mode written by the verb above
  assert.match(modeBefore, /^NUSA_RUN_MODE=PAPER_ORDERS\nNUSA_COMMISSIONING_GRANT_ID=[0-9a-f]{32}\n$/);
  assert.throws(() => writeModeFile(fs, w.modeFile, "PAPER_ORDERS", UID), /MODE_REFUSED|cannot be written/, "the general mode writer still refuses PAPER_ORDERS");
  assert.equal(fs.readFileSync(w.modeFile, "utf8"), modeBefore, "and it changed nothing");
});

test("T4: if the grant cannot be removed, stop still stops every unit and says it is not confirmed; collect stops instead of starting", posixOnly, async () => {
  let w = world(); await w.ctl["grant-orders"](...open()); w.failUnlink = true; w.host.fail.umount = true; // CP11: a tmpfs that is unmounted takes its files with it, so "cannot be removed" needs the unmount to fail too
  const s = await w.ctl.stop();
  assert.equal(s.ok, false); assert.equal(s.code, "STOP_NOT_CONFIRMED"); assert.equal(s.problems.some((p) => p.startsWith("grant-not-removed")), true);
  assert.equal(Object.values(w.units).every((u) => !u.active), true);
  w = world(); await w.ctl["grant-orders"](...open()); w.failUnlink = true; w.host.fail.umount = true; // CP11: a tmpfs that is unmounted takes its files with it, so "cannot be removed" needs the unmount to fail too
  const c = await w.ctl.collect();
  assert.equal(c.ok, false); assert.equal(c.code, "GRANT_NOT_REMOVED"); assert.equal(Object.values(w.units).every((u) => !u.active), true);
});

test("B3: grant-status is read-only, prints class, id, expiry, remaining orders and days used, and no secret", posixOnly, async () => {
  const w = world();
  assert.equal((await w.ctl["grant-status"]()).grant, null);
  await w.ctl["grant-orders"](...open({ ttl: 12 }));
  w.mutating.length = 0; const before = w.snapshot();
  const st = await w.ctl["grant-status"]();
  assert.deepEqual(w.mutating, [], "no write, no unlink, no fsync");
  assert.equal(w.snapshot(), before);
  const g = JSON.parse(fs.readFileSync(path.join(w.grantDir, w.grantFiles()[0]), "utf8"));
  assert.equal(st.grant.class, "COMMISSIONING"); assert.equal(st.grant.grantId, g.grantId); assert.equal(st.grant.expiresAt, NOW + 12 * HOUR);
  assert.equal(st.grant.remainingOrders, 4); assert.equal(st.grant.expired, false); assert.equal(st.totalDaysUsed, 0.5); assert.equal(st.budgetDays, 7);
  const dump = JSON.stringify(st);
  for (const secret of [g.nonce, g.fileSha256, g.ownerApprovalRef]) assert.equal(dump.includes(secret), false, "no nonce, hash or approval reference");
  fs.chmodSync(path.join(w.grantDir, w.grantFiles()[0]), 0o600);
  fs.writeFileSync(path.join(w.grantDir, w.grantFiles()[0]), "{}\n");
  assert.equal((await w.ctl["grant-status"]()).grantProblem, "GRANT_INTEGRITY");
});

test("B4/T6: close-only grants only a SELL of KRW-BTC up to the open position; BUY, another market and a larger quantity are refused", posixOnly, async () => {
  const cases = [
    ["BUY", "CLOSE_ONLY_SIDE", () => closeArgs({ side: "BUY" })],
    ["MARKET", "CLOSE_ONLY_MARKET", () => closeArgs({ market: "KRW-ETH" })],
    ["QUANTITY", "CLOSE_ONLY_QUANTITY", () => closeArgs({ quantity: 0.003 })],
    ["ZERO", "CLOSE_ONLY_QUANTITY", () => closeArgs({ quantity: 0 })],
    ["NO_POSITION", "NO_OPEN_POSITION", () => closeArgs(), (w) => { w.position = null; }],
    ["OTHER_POSITION", "NO_OPEN_POSITION", () => closeArgs(), (w) => { w.position = { market: "KRW-ETH", quantity: 1 }; }],
    ["REF", "APPROVAL_REF_MISSING", () => closeArgs().slice(0, 8).concat(closeArgs().slice(10))],
  ];
  for (const [name, code, mkArgs, setup] of cases) {
    const w = world(); if (setup) setup(w);
    const before = w.snapshot();
    const r = await w.ctl["grant-orders"](...mkArgs());
    assert.equal(r.code, code, `${name}: ${JSON.stringify(r)}`); assert.equal(w.snapshot(), before, name); assert.equal(w.grantFiles().length, 0, name);
  }
  const w = world();
  seedLog(w, Array.from({ length: 7 }, (_, i) => ({ grantId: `g${i}`, issuedAt: NOW - (i + 9) * 24 * HOUR, expiresAt: NOW - (i + 8) * 24 * HOUR, ownerApprovalRef: `OWNER-20261120-old${i}xx` })));
  const r = await w.ctl["grant-orders"](...closeArgs({ quantity: 0.002 }));
  assert.equal(r.code, "CLOSE_ONLY_GRANT_WRITTEN", "closing stays possible when the 7 days are used up");
  const g = JSON.parse(fs.readFileSync(path.join(w.grantDir, w.grantFiles()[0]), "utf8"));
  assert.equal(g.expiresAt, g.issuedAt, "issued already expired: after expiry only closing SELLs are possible");
  assert.equal(g.caps.maxOrdersPerGrant, 1); assert.equal(g.caps.market, "KRW-BTC");
  assert.equal((await w.ctl["grant-orders"](...closeArgs({ quantity: 0.001 }))).code, "LIVE_GRANT_PRESENT");
});

// CP8 B2: the controller's value table equals the cloud constants (loaded from the compiled module); only the pair is accepted; nothing is written otherwise.
test("CP8 B2: the controller's baseline table equals the cloud constants, and the real values are the documented ones", () => {
  assert.equal(mod.BASELINE_STRATEGY.id, BASELINE_ID); assert.equal(mod.BASELINE_STRATEGY.specificationHash, BASELINE_HASH);
  assert.equal(BASELINE_ID, "owner-baseline-sma-5-20"); assert.equal(BASELINE_HASH, "0e16f87408502b0031a4a959ce4529cf1d66f8533addf54693558a103581313d");
});
test("CP8 B2: only the baseline pair is accepted, each half alone is enough to refuse, close-only too, and a refusal writes nothing", posixOnly, async () => {
  for (const args of [open({ sid: "baseline-v1" }), open({ hash: "c".repeat(64) }), open({ sid: "OWNER-BASELINE-SMA-5-20" }), open({ hash: BASELINE_HASH.toUpperCase() }), closeArgs().map((a) => (a === BASELINE_ID ? "sma-5-20" : a)), closeArgs().map((a) => (a === HASH ? "d".repeat(64) : a))]) {
    const w = world(); const before = w.snapshot();
    const r = await w.ctl["grant-orders"](...args);
    assert.equal(r.ok, false); assert.ok(r.code === "NOT_BASELINE_STRATEGY" || r.code === "STRATEGY_PIN_INVALID", r.code);
    assert.equal(w.snapshot(), before); assert.deepEqual(w.calls, []);
  }
});

// ======================================================================================================================================
// CP10 (WO-RISK-20261203-COMMISSIONING-CP10-GRANT-MOUNT): the controller creates, fills and seals the grant directory as a read-only tmpfs, and unseals it.
// The mount, remount, umount and /proc/self/mountinfo are the injected fake host of tests/helpers/fake-mount-host.js (real kernel-format lines).
// ======================================================================================================================================
const stuckFile = (w) => path.join(w.stateDir, "grant-mount-stuck");
const gone = (w, why) => { // CP11: the stage directory is the one the tmpfs is made on; "no grant file" means none at the grant directory and none in the stage
  assert.equal(w.host.mounted, false, `${why}: no mount`);
  assert.deepEqual([...lsGrant(w), ...lsDir(`${w.grantDir}-stage`)].filter((n) => /grant|nonce/.test(n)), [], `${why}: no grant file`);
  assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n", `${why}: COLLECT_ONLY`);
};
const callsOf = (w) => w.host.calls.filter((c) => c !== "mountinfo");

// ======================================================================================================================================
// CP11 (WO-RISK-20261203-COMMISSIONING-CP11-GRANT-STAGE-BIND) replaces the CP10 direct-mount order: the tmpfs is mounted, filled, sealed read-only and verified
// on a private STAGE path, then bound in ONE step to the grant directory. The tests below that assert an order are the CP10 tests with the order changed.
// ======================================================================================================================================
const svcRule = (w, d) => mod.mountIsReadOnly(d, w.host.mountinfoService());
const hostRule = (w, d) => mod.mountIsReadOnly(d, w.host.mountinfo());

test("CP11 seal: the order is mount(stage), write, remount ro, ONE bind, read the table; the grant directory is ro/ro in BOTH views and shows the grant", posixOnly, async () => {
  const w = world();
  const r = await w.ctl["grant-orders"](...open());
  assert.equal(r.code, "GRANT_WRITTEN", JSON.stringify(r));
  assert.deepEqual(callsOf(w), ["mount", "remount-ro", "bind"], "one mount of the stage, one remount read-only, one bind, nothing else");
  assert.deepEqual(w.host.events.map((e) => [e.op, e.at ?? e.to]), [["mount", "stage"], ["remount-ro", "stage"], ["bind", "final"]]);
  const bind = w.host.events.find((e) => e.op === "bind");
  assert.equal(bind.srcRo, true, "the bind saw a stage that was already ro (mount)"); assert.equal(bind.srcSbRo, true, "and ro (superblock)");
  assert.equal(bind.filesVisible, 2, "the grant and the nonce were written BEFORE the bind"); assert.equal(bind.dstFilesBefore, 0, "nothing was readable at the final path before the bind");
  assert.equal(w.host.mountsRaw.final.boundFrom, "stage", "the final path is a bind of the stage, never a mount of its own");
  assert.equal(hostRule(w, w.grantDir), true); assert.equal(svcRule(w, w.grantDir), true, "the service view of the final path passes the shared rule (H1b)");
  assert.deepEqual(w.calls, ["restart nusa.service"]);
  const st = await w.ctl["grant-status"]();
  assert.equal(st.sealed, true); assert.equal(st.grant.sealed, true); assert.equal(st.mountStuck, false); assert.equal(st.grantProblem, null);
  assert.equal(fs.readdirSync(w.grantDir).filter((n) => /^grant-/.test(n)).length, 1);
  assert.equal(fs.statSync(w.grantDir).mode & 0o777, 0o755);
});

test("CP11 model: the fake host reproduces H1 (a mount made rw and remounted ro is rw in the service view) and H1b (a bind of a ro mount is ro/ro in both views)", posixOnly, () => {
  // H1: the CP10 order, done by hand on the fake host.
  let w = world(); const h = w.host;
  assert.equal(h.mountTmpfs(w.grantDir), 0); assert.equal(h.remount(w.grantDir, "ro"), 0);
  assert.equal(hostRule(w, w.grantDir), true, "H1 host view: ro/ro");
  assert.equal(svcRule(w, w.grantDir), false, "H1 service view: mount option rw, superblock ro: the cloud refuses");
  assert.match(h.mountinfoService(), /rw,nosuid,nodev,noexec,relatime shared:\d+ - tmpfs nusa-commissioning ro,/);
  // H1b: the CP11 order.
  w = world(); const g = w.host;
  const stage = `${w.grantDir}-stage`; fs.mkdirSync(stage, { mode: 0o700 });
  assert.equal(g.mountTmpfs(stage), 0);
  assert.equal(g.remount(stage, "ro"), 0); assert.equal(g.bind(stage, w.grantDir), 0);
  assert.equal(mod.mountIsReadOnly(w.grantDir, g.mountinfo()), true); assert.equal(mod.mountIsReadOnly(w.grantDir, g.mountinfoService()), true);
  assert.equal(mod.mountIsReadOnly(stage, g.mountinfoService()), false, "the staging mount itself is rw in the service view: harmless, the cloud never reads that path");
  // a bind of a stage that is NOT yet ro is rw/rw, and a remount ro after the bind does not reach the service view
  w = world(); const k = w.host; const st2 = `${w.grantDir}-stage`; fs.mkdirSync(st2, { mode: 0o700 });
  assert.equal(k.mountTmpfs(st2), 0); assert.equal(k.bind(st2, w.grantDir), 0);
  assert.equal(svcRule(w, w.grantDir), false, "bind before the remount: rw in both views");
  assert.equal(k.remount(w.grantDir, "ro"), 0);
  assert.equal(hostRule(w, w.grantDir), true, "bind then remount: the host view is ro/ro");
  assert.equal(svcRule(w, w.grantDir), false, "bind then remount: the service view stays rw (the same trap as H1)");
});

test("CP11 seal: the grant is never readable at the final path before the stage is ro/ro (the bind is the first and only thing that creates the final mount)", posixOnly, async () => {
  const w = world();
  const seenAtBind = [];
  const realBind = w.host.bind;
  w.host.bind = (a, b) => { seenAtBind.push({ final: fs.readdirSync(w.grantDir).length, stageRo: hostRule(w, a), mounts: Object.keys(w.host.mountsRaw).filter((k) => w.host.mountsRaw[k]) }); return realBind(a, b); };
  assert.equal((await w.ctl["grant-orders"](...open())).code, "GRANT_WRITTEN");
  assert.deepEqual(seenAtBind, [{ final: 0, stageRo: true, mounts: ["stage"] }], "at the bind: the final path held nothing, the stage was ro/ro, no final mount existed");
});

test("CP11 seal: a missing stage and grant directory are created (0700, 0755); empty real ones are accepted; a failure removes what this verb made", posixOnly, async () => {
  const w = world(); fs.rmdirSync(w.grantDir);
  const modes = [];
  const realMount = w.host.mountTmpfs;
  w.host.mountTmpfs = (d) => { modes.push([fs.statSync(d).mode & 0o777, fs.statSync(w.grantDir).mode & 0o777]); return realMount(d); };
  const r = await w.ctl["grant-orders"](...open());
  assert.equal(r.code, "GRANT_WRITTEN", JSON.stringify(r)); assert.deepEqual(modes, [[0o700, 0o755]], "stage 0700 and final 0755, both made before the mount");
  const w2 = world(); fs.rmdirSync(w2.grantDir); fs.mkdirSync(`${w2.grantDir}-stage`, { mode: 0o700 });
  assert.equal((await w2.ctl["grant-orders"](...open())).code, "GRANT_WRITTEN", "an empty real stage is accepted");
  // the stage is made, the final cannot be: the stage this verb made is removed again and nothing is mounted
  const w3 = world(); fs.rmdirSync(w3.grantDir); fs.symlinkSync(w3.stateDir, w3.grantDir); fs.rmdirSync = fs.rmdirSync;
  const r3 = await w3.ctl["grant-orders"](...open());
  assert.equal(r3.code, "GRANT_DIR_UNSAFE"); assert.equal(fs.existsSync(`${w3.grantDir}-stage`), false, "the stage this verb created is removed"); assert.deepEqual(callsOf(w3), []);
});

test("CP11 seal step 1: every directory problem, for the grant directory and for the stage, refuses with the old code and mounts nothing", posixOnly, async () => {
  const stageOf = (w) => `${w.grantDir}-stage`;
  const cases = [
    ["NOT_EMPTY", "GRANT_DIR_UNSAFE", (w) => fs.writeFileSync(path.join(w.grantDir, "stray"), "x")],
    ["NONCE_LEFTOVER", "GRANT_DIR_UNSAFE", (w) => fs.writeFileSync(path.join(w.grantDir, "commissioning-nonce"), "x")],
    ["GROUP_WRITABLE", "GRANT_DIR_UNSAFE", (w) => fs.chmodSync(w.grantDir, 0o775)],
    ["IS_A_FILE", "GRANT_DIR_UNSAFE", (w) => { fs.rmdirSync(w.grantDir); fs.writeFileSync(w.grantDir, "x"); }],
    ["SYMLINK", "GRANT_DIR_UNSAFE", (w) => { fs.rmdirSync(w.grantDir); fs.symlinkSync(w.stateDir, w.grantDir); }],
    ["ALREADY_MOUNTED", "GRANT_DIR_UNSAFE", (w) => { w.host.mounted = true; }],
    ["STAGE_ALREADY_MOUNTED", "GRANT_DIR_UNSAFE", (w) => { fs.mkdirSync(stageOf(w), { mode: 0o700 }); w.host.mountTmpfs(stageOf(w)); w.host.calls.length = 0; }],
    ["STAGE_NOT_EMPTY", "GRANT_DIR_UNSAFE", (w) => { fs.mkdirSync(stageOf(w), { mode: 0o700 }); fs.writeFileSync(path.join(stageOf(w), "grant-old.json"), "x"); }],
    ["STAGE_GROUP_WRITABLE", "GRANT_DIR_UNSAFE", (w) => { fs.mkdirSync(stageOf(w), { mode: 0o700 }); fs.chmodSync(stageOf(w), 0o770); }],
    ["STAGE_IS_A_FILE", "GRANT_DIR_UNSAFE", (w) => fs.writeFileSync(stageOf(w), "x")],
    ["STAGE_SYMLINK", "GRANT_DIR_UNSAFE", (w) => fs.symlinkSync(w.stateDir, stageOf(w))],
    ["TABLE_UNREADABLE", "GRANT_MOUNT_FAILED", (w) => { w.host.tableThrows = true; }],
    ["STUCK_MARKER", "GRANT_MOUNT_STUCK", (w) => fs.writeFileSync(stuckFile(w), "{}\n", { mode: 0o600 })],
  ];
  for (const [name, code, setup] of cases) {
    const w = world(); setup(w);
    const mounted = w.host.mounted;
    const r = await w.ctl["grant-orders"](...open());
    assert.equal(r.ok, false, name); assert.equal(r.code, code, `${name}: ${JSON.stringify(r)}`);
    assert.equal(w.host.mounted, mounted, `${name}: the mount state is untouched`);
    assert.deepEqual(callsOf(w), [], `${name}: no mount command ran`);
    assert.deepEqual(w.calls, [], `${name}: no unit was touched`); assert.equal(w.log().length, 0, `${name}: no log record`);
    assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n");
  }
});

test("CP11 seal steps 3 to 9: each failing ends in no grant file, no mount, COLLECT_ONLY (and the log keeps its record from step 5 on)", posixOnly, async () => {
  const mutateFinal = (h, f) => { const p = path.join(h.dir, fs.readdirSync(h.dir).find((n) => /^grant-/.test(n))); f(p); };
  const steps = [
    ["3 mount returns an error", "GRANT_MOUNT_FAILED", (h) => { h.fail.mount = true; }, 0],
    ["3 mount throws", "GRANT_MOUNT_FAILED", (h) => { h.throws.mount = true; }, 0],
    ["3 mount reports success but the table shows no mount", "GRANT_MOUNT_FAILED", (h) => { h.hideMount = true; }, 0],
    ["4 the table becomes unreadable right after the mount", "GRANT_MOUNT_STUCK", (h) => { h.after.mount = (x) => { x.tableThrows = true; }; }, 0, "stuck"],
    ["4 the mounted stage is writable by others", "GRANT_MOUNT_FAILED", (h) => { h.after.mount = () => fs.chmodSync(h.stageDir, 0o777); }, 0],
    ["4 the mounted stage is not empty", "GRANT_MOUNT_FAILED", (h) => { h.after.mount = () => fs.writeFileSync(path.join(h.stageDir, "stray"), "x"); }, 0, "keepStray"],
    ["5 the grant cannot be written (the mount came up read-only)", "GRANT_WRITE_FAILED", (h) => { h.mountsReadOnly = true; }, 1],
    ["6 the remount read-only fails", "GRANT_MOUNT_FAILED", (h) => { h.fail["remount-ro"] = true; }, 1],
    ["6 the remount read-only throws", "GRANT_MOUNT_FAILED", (h) => { h.throws["remount-ro"] = true; }, 1],
    ["7 only the mount options become read-only (the superblock stays rw)", "GRANT_NOT_SEALED", (h) => { h.sbStaysRw = true; }, 1],
    ["7 the table cannot be read after the remount", "GRANT_MOUNT_STUCK", (h) => { h.after["remount-ro"] = (x) => { x.tableThrows = true; }; }, 1, "stuck"],
    ["7 only a read-only PARENT mount is shown, not the stage itself", "GRANT_NOT_SEALED", (h) => { h.after["remount-ro"] = (x) => { x.hideMount = true; x.extraLines.push(`23 22 0:21 / ${path.dirname(x.stageDir)} ro,nosuid shared:2 - tmpfs tmpfs ro,size=1k`); }; }, 1],
    ["7 the table does not show the stage after the remount", "GRANT_NOT_SEALED", (h) => { h.after["remount-ro"] = (x) => { x.hideMount = true; }; }, 1],
    ["8 the bind returns an error", "GRANT_MOUNT_FAILED", (h) => { h.fail.bind = true; }, 1],
    ["8 the bind throws", "GRANT_MOUNT_FAILED", (h) => { h.throws.bind = true; }, 1],
    ["9 the table cannot be read after the bind", "GRANT_MOUNT_STUCK", (h) => { h.after.bind = (x) => { x.tableThrows = true; }; }, 1, "stuck"],
    ["9 the table does not show the bind", "GRANT_NOT_SEALED", (h) => { h.after.bind = (x) => { x.hideMount = true; }; }, 1],
    ["9 the bound path is rw in the mount options", "GRANT_NOT_SEALED", (h) => { h.after.bind = (x) => { x.mountsRaw.final.ro = false; }; }, 1],
    ["9 the bound path is rw in the superblock options", "GRANT_NOT_SEALED", (h) => { h.after.bind = (x) => { x.mountsRaw.final.sb = { ro: false }; }; }, 1],
    ["9 the bound directory is writable by others", "GRANT_NOT_SEALED", (h) => { h.after.bind = () => fs.chmodSync(h.dir, 0o777); }, 1],
    ["9 the grant file is not visible at the grant directory", "GRANT_NOT_SEALED", (h) => { h.after.bind = () => mutateFinal(h, (p) => fs.rmSync(p)); }, 1],
    ["9 the grant file at the grant directory differs by one byte", "GRANT_NOT_SEALED", (h) => { h.after.bind = () => mutateFinal(h, (p) => { const t = fs.readFileSync(p, "utf8"); fs.chmodSync(p, 0o600); fs.writeFileSync(p, t.replace("PAPER", "PAPEX").replace(/"maxOrdersPerGrant":4/, '"maxOrdersPerGrant":5')); fs.chmodSync(p, 0o400); }); }, 1],
    ["9 the grant file at the grant directory has the wrong mode", "GRANT_NOT_SEALED", (h) => { h.after.bind = () => mutateFinal(h, (p) => fs.chmodSync(p, 0o444)); }, 1],
    ["9 an extra file is visible at the grant directory", "GRANT_NOT_SEALED", (h) => { h.after.bind = () => fs.writeFileSync(path.join(h.dir, "grant-extra.json"), "x"); }, 1],
  ];
  for (const [name, code, setup, logged, stuck] of steps) {
    const w = world(); setup(w.host);
    const r = await w.ctl["grant-orders"](...open());
    assert.equal(r.ok, false, name); assert.equal(r.code, code, `${name}: ${JSON.stringify(r)}`);
    // the table may be unreadable at the end of the failing step: lift the knob the way a recovered host would and look at what is really there
    w.host.tableThrows = false; w.host.hideMount = false;
    if (stuck !== "keepStray") gone(w, name); else { assert.equal(w.host.mounted, false); assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n"); }
    assert.equal(fs.existsSync(stuckFile(w)), stuck === "stuck", `${name}: the stuck marker exists exactly when the undo could not be proven`);
    assert.equal(w.log().length, logged, name); assert.deepEqual(w.calls, [], `${name}: the runtime was never restarted`);
    assert.equal(w.state().desired, "COLLECT_ONLY");
    if (/^[3-7] /.test(name)) assert.equal(callsOf(w).includes("bind"), false, `${name}: nothing is bound unless the stage was proven ro/ro`);
    if (stuck !== "stuck") { assert.equal(fs.existsSync(`${w.grantDir}-stage`), false, `${name}: the stage directory is gone`); assert.equal(fs.existsSync(w.grantDir), false, `${name}: the grant directory is gone`); }
  }
});

test("CP11: a grant written but a remount that fails is never left readable (the undo remounts the stage rw, deletes, unmounts the stage)", posixOnly, async () => {
  const w = world(); w.host.fail["remount-ro"] = true;
  const r = await w.ctl["grant-orders"](...open());
  assert.equal(r.code, "GRANT_MOUNT_FAILED"); gone(w, "remount failed");
  assert.deepEqual(callsOf(w), ["mount", "remount-ro", "remount-rw", "umount"], "only the stage was mounted, so only the stage is unmounted");
  // worst case: the undo cannot remount rw either; the unmount still destroys the whole tmpfs, so nothing stays readable and nothing is stuck
  const w2 = world(); w2.host.fail["remount-ro"] = true; w2.host.fail["remount-rw"] = true;
  const r2 = await w2.ctl["grant-orders"](...open());
  assert.equal(r2.code, "GRANT_MOUNT_FAILED");
  assert.equal(w2.host.mounted, false); assert.equal(fs.existsSync(stuckFile(w2)), false);
});

test("CP11: a failing bind is undone in reverse (umount final if it appeared, remount stage rw, delete, umount stage, remove both directories)", posixOnly, async () => {
  const w = world(); w.host.fail.bind = true;
  assert.equal((await w.ctl["grant-orders"](...open())).code, "GRANT_MOUNT_FAILED"); gone(w, "bind failed");
  assert.deepEqual(callsOf(w), ["mount", "remount-ro", "bind", "umount", "remount-rw", "umount"]);
  const w2 = world(); w2.host.after.bind = (x) => { x.mountsRaw.final.ro = false; };
  assert.equal((await w2.ctl["grant-orders"](...open())).code, "GRANT_NOT_SEALED"); gone(w2, "bound rw");
  assert.deepEqual(callsOf(w2), ["mount", "remount-ro", "bind", "umount", "remount-rw", "umount"], "the bind is taken away FIRST, the stage afterwards");
});

test("CP11: if an unmount cannot be done, the unsealed-state marker is written and every later grant is refused until the owner clears it", posixOnly, async () => {
  const w = world(); w.host.fail["remount-ro"] = true; w.host.fail.umount = true;
  const r = await w.ctl["grant-orders"](...open());
  assert.equal(r.ok, false); assert.equal(r.code, "GRANT_MOUNT_STUCK", JSON.stringify(r)); assert.match(r.detail, /grant-unmount-failed/);
  assert.equal(fs.existsSync(stuckFile(w)), true); assert.equal(fs.readdirSync(`${w.grantDir}-stage`).filter((n) => /grant|nonce/.test(n)).length, 0, "the grant was deleted after the remount rw");
  assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n"); assert.deepEqual(w.calls, []);
  // the host recovers, but the marker alone still refuses
  w.host.fail = {}; w.host.mounted = false;
  const r2 = await w.ctl["grant-orders"](...open());
  assert.equal(r2.code, "GRANT_MOUNT_STUCK"); assert.equal((await w.ctl["grant-status"]()).mountStuck, true);
  fs.unlinkSync(stuckFile(w)); // the owner clears it
  assert.equal((await w.ctl["grant-orders"](...open())).code, "GRANT_WRITTEN");
  // and a mount still present after the marker is cleared is refused as a mount point, never reused
  const w3 = world(); w3.host.mounted = true;
  assert.equal((await w3.ctl["grant-orders"](...open())).code, "GRANT_DIR_UNSAFE");
  // a final bind that cannot be removed is stuck too, and the stage is still taken apart as far as possible
  const w4 = world(); assert.equal((await w4.ctl["grant-orders"](...open())).code, "GRANT_WRITTEN");
  const realUmount = w4.host.umount; w4.host.umount = (d) => (d === w4.grantDir ? (w4.host.calls.push("umount"), 32) : realUmount(d)); w4.host.calls.length = 0;
  const s4 = await w4.ctl.stop();
  assert.equal(s4.ok, false); assert.equal(s4.problems.includes("grant-unmount-failed"), true); assert.equal(fs.existsSync(stuckFile(w4)), true);
  assert.deepEqual(callsOf(w4), ["umount", "remount-rw", "umount"], "the failed final unmount does not stop the rest of the unseal");
  assert.equal(Object.values(w4.units).every((u) => !u.active), true, "stop still stops every unit");
});

test("CP11 unseal: stop, collect, expiry, gate denial, the boot start gate and a crash restart each umount the bind first, remount the stage rw, delete, umount the stage, remove both directories", posixOnly, async () => {
  const triggers = {
    stop: async (w) => { const s = await w.ctl.stop(); assert.equal(s.ok, true, JSON.stringify(s)); },
    collect: async (w) => { const c = await w.ctl.collect(); assert.equal(c.ok, true, JSON.stringify(c)); },
    expiry: async (w) => { w.now += 25 * HOUR; const v = await w.ctl.verify(); assert.match(v.code, /ORDER_MODE_ENDED:EXPIRED|ORDER_MODE_ENDED/, JSON.stringify(v)); },
    "gate denial": async (w) => { fs.writeFileSync(path.join(w.runDir, "stop-requested"), JSON.stringify({ pid: 1, ident: "x", createdAt: 1 }), { mode: 0o600 }); const g = w.ctl.reconcileSync(); assert.equal(g.ok, false); },
    "boot start gate": async (w) => { w.host.powerLoss(); w.boot = "boot-B"; w.units["nusa.service"].active = false; const g = w.ctl.reconcileSync(); assert.equal(g.ok, true, JSON.stringify(g)); },
    "crash restart": async (w) => { w.units["nusa.service"].active = false; const g = w.ctl.reconcileSync(); assert.equal(g.ok, true, JSON.stringify(g)); },
    "verify with a leftover grant in COLLECT_ONLY": async (w) => { fs.writeFileSync(w.modeFile, "NUSA_RUN_MODE=COLLECT_ONLY\n"); w.runMode = "COLLECT_ONLY"; const v = await w.ctl.verify(); assert.equal(v.ok, true, JSON.stringify(v)); },
  };
  for (const [name, run] of Object.entries(triggers)) {
    const w = world(); assert.equal((await w.ctl["grant-orders"](...open())).code, "GRANT_WRITTEN");
    w.host.calls.length = 0; w.host.events.length = 0;
    await run(w);
    assert.equal(w.host.mounted, false, `${name}: unmounted`); assert.equal(fs.existsSync(stuckFile(w)), false, name);
    assert.deepEqual(lsGrant(w).filter((n) => /grant|nonce/.test(n)), [], `${name}: no grant file`);
    assert.equal(fs.existsSync(w.grantDir) || fs.existsSync(`${w.grantDir}-stage`), name === "boot start gate", `${name}: both directories are removed (after a reboot nothing is mounted, so the empty directories are left as they are)`);
    if (name !== "boot start gate") {
      const c = callsOf(w); assert.deepEqual(c.slice(0, 3), ["umount", "remount-rw", "umount"], `${name}: bind first, then the stage rw, then the stage (${c.join(",")})`);
      const ev = w.host.events.filter((e) => e.op === "umount").map((e) => e.at); assert.deepEqual(ev, ["final", "stage"], `${name}: the final path is unmounted before the stage`);
    }
    assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n", name);
  }
});

test("CP11 unseal failing: stop still stops everything and reports it; the marker is written; collect stops instead of starting; a clean unseal after a failed remount alone is not stuck", posixOnly, async () => {
  let w = world(); await w.ctl["grant-orders"](...open()); w.host.fail.umount = true;
  const s = await w.ctl.stop();
  assert.equal(s.ok, false); assert.equal(s.code, "STOP_NOT_CONFIRMED"); assert.equal(s.problems.includes("grant-unmount-failed"), true);
  assert.equal(Object.values(w.units).every((u) => !u.active), true); assert.equal(fs.existsSync(stuckFile(w)), true);
  assert.equal(fs.readdirSync(`${w.grantDir}-stage`).filter((n) => /grant|nonce/.test(n)).length, 0, "the files were deleted from the stage after the remount rw even though the unmount failed");
  w = world(); await w.ctl["grant-orders"](...open()); w.host.fail.umount = true;
  const c = await w.ctl.collect();
  assert.equal(c.ok, false); assert.equal(c.code, "GRANT_NOT_REMOVED"); assert.equal(Object.values(w.units).every((u) => !u.active), true);
  w = world(); await w.ctl["grant-orders"](...open()); w.host.fail["remount-rw"] = true;
  assert.equal((await w.ctl.stop()).ok, true, "the unmount removes the whole tmpfs: nothing is left, so nothing is stuck"); assert.equal(fs.existsSync(stuckFile(w)), false);
  w = world(); await w.ctl["grant-orders"](...open()); w.host.tableThrows = true;
  const u = await w.ctl.stop();
  assert.equal(u.ok, false); assert.equal(u.problems.includes("grant-mount-unreadable"), true, "an unreadable table is never taken as 'no mount'");
});

test("CP11: a crash injected at every step (including each mount command) ends, after the next verify, collect, boot gate or stop, in no grant, no mount, COLLECT_ONLY", posixOnly, async () => {
  const recoveries = {
    verify: async (w) => { await w.ctl.verify(); },
    collect: async (w) => { await w.ctl.collect(); },
    gate: async (w) => { w.units["nusa.service"].active = false; w.ctl.reconcileSync(); },
    stop: async (w) => { await w.ctl.stop(); },
  };
  for (const [rname, recover] of Object.entries(recoveries)) {
    let crashes = 0; let n = 1; let sawStageCrash = false; let sawBindCrash = false;
    for (; n < 120; n += 1) {
      const w = world(); w.crashAt = w.ops + n;
      try { await w.ctl["grant-orders"](...open()); } catch (e) { if (!(e instanceof Crash)) throw e; }
      if (!w.dead) break; // the verb finished before the crash point
      crashes += 1; if (w.host.stageMounted) sawStageCrash = true; if (w.host.finalMounted) sawBindCrash = true;
      w.dead = false; w.crashAt = null; w.processAlive = false;
      await recover(w);
      assert.equal(w.host.mounted, false, `${rname} step ${n}: no mount`);
      assert.deepEqual([...lsGrant(w), ...lsDir(`${w.grantDir}-stage`)].filter((x) => /grant|nonce|tmp/.test(x)), [], `${rname} step ${n}: no grant file`);
      assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n", `${rname} step ${n}`);
      assert.equal(fs.existsSync(stuckFile(w)), false, `${rname} step ${n}: a crash is recovered, not stuck`);
    }
    assert.ok(crashes >= 20 && sawStageCrash && sawBindCrash, `${rname}: expected many crash points including some with the stage and the bind mounted, saw ${crashes}`);
  }
});

test("CP11 grant-status: sealed or unsealed (the grant directory as the cloud reads it), and a grant that is not sealed is reported", posixOnly, async () => {
  const w = world();
  assert.equal((await w.ctl["grant-status"]()).sealed, false);
  await w.ctl["grant-orders"](...open());
  assert.equal((await w.ctl["grant-status"]()).sealed, true);
  w.host.sbRo = false; // the superblock is writable again: the cloud would refuse this grant
  const st = await w.ctl["grant-status"]();
  assert.equal(st.sealed, false); assert.equal(st.grant.sealed, false); assert.equal(st.grantProblem, "GRANT_NOT_SEALED");
  w.host.tableThrows = true; assert.equal((await w.ctl["grant-status"]()).sealed, false, "an unreadable table is never 'sealed'");
});

test("CP11: the real mount host uses fixed absolute tools, no shell, and the documented options; ONE plain bind; the stop fallback of the shell entry point unseals in the CP11 order", () => {
  const calls = [];
  const ops = mod.realMountOps((cmd, args, o) => { calls.push([cmd, ...args]); assert.equal(o.shell, undefined); assert.deepEqual(o.stdio, ["ignore", "ignore", "ignore"]); return { status: 0 }; });
  const S = "/run/nusa-commissioning-stage"; const F = "/run/nusa-commissioning";
  ops.mountTmpfs(S); ops.remount(S, "ro"); ops.bind(S, F); ops.remount(S, "rw"); ops.umount(F); ops.umount(S);
  assert.deepEqual(calls, [
    ["/usr/bin/mount", "-t", "tmpfs", "-o", "nosuid,nodev,noexec,size=1m,mode=0755", "nusa-commissioning", S],
    ["/usr/bin/mount", "-o", "remount,ro", S],
    ["/usr/bin/mount", "--bind", S, F],
    ["/usr/bin/mount", "-o", "remount,rw", S],
    ["/usr/bin/umount", F],
    ["/usr/bin/umount", S],
  ]);
  assert.equal(calls.some((c) => c.some((a) => /bind,|,bind|rbind|--lazy|-l$|-R/.test(a) && a !== "--bind")), false, "no `-o bind,ro`, no recursive bind, no lazy unmount");
  const sh = fs.readFileSync(path.join(__dirname, "..", "deploy", "control", "nusa-control.sh"), "utf8");
  const at = (t) => sh.indexOf(t);
  assert.ok(at("/usr/bin/umount /run/nusa-commissioning >") < at("remount,rw /run/nusa-commissioning-stage") && at("remount,rw /run/nusa-commissioning-stage") < at("rm -f /run/nusa-commissioning-stage/grant-") && at("rm -f /run/nusa-commissioning-stage/grant-") < at("/usr/bin/umount /run/nusa-commissioning-stage"), "order: umount the bind, remount the stage rw, delete, umount the stage");
  assert.match(sh, /grant-mount-stuck/); assert.doesNotMatch(sh, /umount (-l|--lazy)/);
  const js = fs.readFileSync(path.join(__dirname, "..", "deploy", "control", "nusa-control.js"), "utf8");
  assert.equal((js.match(/"--bind"/g) || []).length, 1, "one bind argv in the controller, never combined with other options"); assert.doesNotMatch(js, /"[^"\n]*bind,[^"\n]*"|"[^"\n]*,bind[^"\n]*"/, "no bind option string");
});

// CP11 review P2-b: the stop fallback of nusa-control.sh (lock not free after 90 s) run for real in a sandbox: the fallback block is cut out of the script,
// its fixed /run, /var/lib and /usr/bin paths are rewritten to a temp directory, and stub mount, umount and mountpoint programs stand in for the host.
const { spawnSync } = require("node:child_process");
function runStopFallback(mutate, { finalBusy }) {
  const sh = fs.readFileSync(path.join(__dirname, "..", "deploy", "control", "nusa-control.sh"), "utf8").replace(/\r\n/g, "\n");
  const a = sh.indexOf("      # CP11: the grant is on a private stage"); const b = sh.indexOf("      printf '{\"ok\":false,\"code\":\"STOP_UNLOCKED\"}");
  assert.ok(a > 0 && b > a, "the fallback block was found");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-stopfb-"));
  const bin = path.join(root, "bin"); fs.mkdirSync(bin);
  const F = path.join(root, "final"); const S = path.join(root, "stage"); const ST = path.join(root, "state");
  for (const d of [F, S, ST]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(S, "grant-x.json"), "g"); fs.writeFileSync(path.join(S, "commissioning-nonce"), "n");
  fs.writeFileSync(path.join(root, "m-final"), ""); fs.writeFileSync(path.join(root, "m-stage"), "");
  const log = path.join(root, "calls.log");
  const stub = (n, body) => { fs.writeFileSync(path.join(bin, n), `#!/bin/bash\n${body}\n`, { mode: 0o755 }); };
  stub("mountpoint", `[ "$1" = -q ] && shift; k=$(case "$1" in ${F}) echo final;; ${S}) echo stage;; esac); [ -e ${root}/m-$k ]`);
  stub("umount", `k=$(case "$1" in ${F}) echo final;; ${S}) echo stage;; esac); echo "umount $k" >> ${log}; ${finalBusy ? `[ "$k" = final ] && exit 32;` : ""} rm -f ${root}/m-$k; exit 0`);
  stub("mount", `echo "mount $*" >> ${log}; exit 0`);
  let block = sh.slice(a, b).replace(/\/usr\/bin\/umount/g, path.join(bin, "umount")).replace(/\/usr\/bin\/mount/g, path.join(bin, "mount"))
    .replace(/\/run\/nusa-commissioning-stage/g, S).replace(/\/run\/nusa-commissioning/g, F).replace(/\/var\/lib\/nusa-control/g, ST);
  block = mutate(block);
  const r = spawnSync("/bin/bash", ["-c", `${block}\nexit 75`], { env: { PATH: `${bin}:/usr/bin:/bin` }, encoding: "utf8" });
  const out = { status: r.status, marker: fs.existsSync(path.join(ST, "grant-mount-stuck")), finalDir: fs.existsSync(F), stageDir: fs.existsSync(S), stageFiles: lsDir(S).filter((n) => /grant|nonce/.test(n)), calls: fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "" };
  fs.rmSync(root, { recursive: true, force: true }); return out;
}
test("CP11 stop fallback (nusa-control.sh): a busy final path leaves the marker and the directories, the grant files are still deleted, and it still fails safe; a clean unseal removes the directories", { skip: process.platform === "win32" }, () => {
  const busy = runStopFallback((b) => b, { finalBusy: true });
  assert.equal(busy.status, 75); assert.equal(busy.marker, true); assert.equal(busy.finalDir, true); assert.equal(busy.stageDir, true); assert.deepEqual(busy.stageFiles, []);
  assert.match(busy.calls, /^umount final\nmount -o remount,rw .*\numount stage\n/, "final first, then stage rw, then the stage");
  const clean = runStopFallback((b) => b, { finalBusy: false });
  assert.equal(clean.marker, false); assert.equal(clean.finalDir, false); assert.equal(clean.stageDir, false); assert.deepEqual(clean.stageFiles, []);
  // mutation checks of this test: each broken fallback must be seen
  assert.equal(runStopFallback((b) => b.replace(/grant-mount-stuck/g, "x-not-the-marker"), { finalBusy: true }).marker, false, "mutant: wrong marker name is visible");
  assert.deepEqual(runStopFallback((b) => b.replace(/rm -f [^\n]*stage\/grant-[^\n]*/, "true"), { finalBusy: true }).stageFiles.length > 0, true, "mutant: no delete is visible");
  assert.match(runStopFallback((b) => b.replace(/^(.*umount .*\/final.*)$/m, ""), { finalBusy: false }).calls, /^mount -o remount,rw/, "mutant: skipping the final unmount changes the order");
});
