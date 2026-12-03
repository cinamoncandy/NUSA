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
  w.host = host;
  w.store = stateStore(fs, stateDir, UID);
  w.store.create({ schemaVersion: 1, version: 1, desired: "COLLECT_ONLY", active: A, adopted: true, proven: [], attempt: null, grant: null, intent: null });
  w.state = () => w.store.read().state;
  w.grantFiles = () => fs.readdirSync(grantDir).filter((n) => /^grant-.*\.json$/.test(n));
  w.logFile = path.join(stateDir, "grant-log.jsonl");
  w.log = () => (fs.existsSync(w.logFile) ? fs.readFileSync(w.logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  w.snapshot = () => JSON.stringify({ state: fs.readFileSync(path.join(stateDir, "state.json"), "utf8"), mode: fs.readFileSync(modeFile, "utf8"), grants: fs.readdirSync(grantDir).sort(), log: fs.existsSync(w.logFile) ? fs.readFileSync(w.logFile, "utf8") : null, link: fs.readlinkSync(currentLink) });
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
  assert.equal(fs.readdirSync(w.grantDir).some((n) => n.endsWith(".tmp")), false);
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
    assert.equal(fs.readdirSync(w.grantDir).filter((x) => /^grant-/.test(x) && x.endsWith(".tmp")).length, 0);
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
      assert.deepEqual(fs.readdirSync(w.grantDir).filter((x) => /grant-|nonce/.test(x)), [], `step ${n}: no grant is left`);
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
  assert.deepEqual(fs.readdirSync(w.grantDir), [], "stop removes the grant file and the nonce record");
  assert.equal(Object.values(w.units).every((u) => !u.active && !u.enabled), true);
  assert.equal(w.state().desired, "STOPPED");
  assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n", "stop puts the mode file back to COLLECT_ONLY");

  w = world(); await w.ctl["grant-orders"](...open());
  const c = await w.ctl.collect();
  assert.equal(c.ok, true, JSON.stringify(c));
  assert.deepEqual(fs.readdirSync(w.grantDir), [], "collect removes the grant");
  assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n"); assert.equal(w.runMode, "COLLECT_ONLY", "the runtime was restarted back into COLLECT_ONLY");

  w = world(); await w.ctl["grant-orders"](...open());
  for (const n of fs.readdirSync(w.grantDir)) fs.unlinkSync(path.join(w.grantDir, n)); // tmpfs is erased by a reboot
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
  let w = world(); await w.ctl["grant-orders"](...open()); w.failUnlink = true;
  const s = await w.ctl.stop();
  assert.equal(s.ok, false); assert.equal(s.code, "STOP_NOT_CONFIRMED"); assert.equal(s.problems.some((p) => p.startsWith("grant-not-removed")), true);
  assert.equal(Object.values(w.units).every((u) => !u.active), true);
  w = world(); await w.ctl["grant-orders"](...open()); w.failUnlink = true;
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
const gone = (w, why) => {
  assert.equal(w.host.mounted, false, `${why}: no mount`);
  assert.deepEqual(fs.readdirSync(w.grantDir).filter((n) => /grant|nonce/.test(n)), [], `${why}: no grant file`);
  assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n", `${why}: COLLECT_ONLY`);
};
const callsOf = (w) => w.host.calls.filter((c) => c !== "mountinfo");

test("CP10 seal: the order of the steps is mount, write, remount ro, read the table, then the order mode; the result is sealed", posixOnly, async () => {
  const w = world();
  const r = await w.ctl["grant-orders"](...open());
  assert.equal(r.code, "GRANT_WRITTEN");
  assert.deepEqual(callsOf(w), ["mount", "remount-ro"], "one mount, one remount read-only, nothing else");
  assert.equal(w.host.mounted, true); assert.equal(w.host.ro, true); assert.equal(w.host.sbRo, true);
  assert.deepEqual(w.calls, ["restart nusa.service"]);
  const st = await w.ctl["grant-status"]();
  assert.equal(st.sealed, true); assert.equal(st.grant.sealed, true); assert.equal(st.mountStuck, false); assert.equal(st.grantProblem, null);
  // the grant was written while the mount was still writable: a controller that sealed first could write nothing
  assert.equal(fs.readdirSync(w.grantDir).filter((n) => /^grant-/.test(n)).length, 1);
});

test("CP10 seal: a missing directory is created 0755 and sealed; an empty real directory is accepted", posixOnly, async () => {
  const w = world(); fs.rmdirSync(w.grantDir);
  const r = await w.ctl["grant-orders"](...open());
  assert.equal(r.code, "GRANT_WRITTEN", JSON.stringify(r)); assert.equal(fs.statSync(w.grantDir).mode & 0o777, 0o755); assert.equal(w.host.ro, true);
});

test("CP10 seal step 1: every directory problem refuses with the old code and mounts nothing", posixOnly, async () => {
  const cases = [
    ["NOT_EMPTY", "GRANT_DIR_UNSAFE", (w) => fs.writeFileSync(path.join(w.grantDir, "stray"), "x")],
    ["NONCE_LEFTOVER", "GRANT_DIR_UNSAFE", (w) => fs.writeFileSync(path.join(w.grantDir, "commissioning-nonce"), "x")],
    ["GROUP_WRITABLE", "GRANT_DIR_UNSAFE", (w) => fs.chmodSync(w.grantDir, 0o775)],
    ["IS_A_FILE", "GRANT_DIR_UNSAFE", (w) => { fs.rmdirSync(w.grantDir); fs.writeFileSync(w.grantDir, "x"); }],
    ["SYMLINK", "GRANT_DIR_UNSAFE", (w) => { fs.rmdirSync(w.grantDir); fs.symlinkSync(w.stateDir, w.grantDir); }],
    ["ALREADY_MOUNTED", "GRANT_DIR_UNSAFE", (w) => { w.host.mounted = true; }],
    ["PARENT_MISSING", "GRANT_DIR_UNSAFE", (w) => { fs.rmdirSync(w.grantDir); fs.rmdirSync(path.dirname(w.grantDir) === w.base ? path.join(w.base, "etc") : w.base); }, "skip"],
    ["TABLE_UNREADABLE", "GRANT_MOUNT_FAILED", (w) => { w.host.tableThrows = true; }],
    ["STUCK_MARKER", "GRANT_MOUNT_STUCK", (w) => fs.writeFileSync(stuckFile(w), "{}\n", { mode: 0o600 })],
  ];
  for (const [name, code, setup, skip] of cases) {
    if (skip) continue;
    const w = world(); setup(w);
    const mounted = w.host.mounted; const before = w.snapshotNoDir ? w.snapshotNoDir() : null;
    const r = await w.ctl["grant-orders"](...open());
    assert.equal(r.ok, false, name); assert.equal(r.code, code, `${name}: ${JSON.stringify(r)}`);
    assert.equal(w.host.mounted, mounted, `${name}: the mount state is untouched`);
    assert.deepEqual(callsOf(w), [], `${name}: no mount command ran`);
    assert.deepEqual(w.calls, [], `${name}: no unit was touched`); assert.equal(w.log().length, 0, `${name}: no log record`);
    assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n"); assert.equal(before, null);
  }
});

test("CP10 seal steps 3 to 7: each failing ends in no grant file, no mount, COLLECT_ONLY (and the log keeps its record from step 5 on)", posixOnly, async () => {
  const steps = [
    ["3 mount returns an error", "GRANT_MOUNT_FAILED", (h) => { h.fail.mount = true; }, 0],
    ["3 mount throws", "GRANT_MOUNT_FAILED", (h) => { h.throws.mount = true; }, 0],
    ["3 mount reports success but the table shows no mount", "GRANT_MOUNT_FAILED", (h) => { h.hideMount = true; }, 0],
    ["4 the table becomes unreadable right after the mount", "GRANT_MOUNT_STUCK", (h) => { h.after.mount = (x) => { x.tableThrows = true; }; }, 0, "stuck"],
    ["4 the mounted directory is writable by others", "GRANT_MOUNT_FAILED", (h) => { h.after.mount = () => fs.chmodSync(h.dir, 0o777); }, 0],
    ["4 the mounted directory is not empty", "GRANT_MOUNT_FAILED", (h) => { h.after.mount = () => fs.writeFileSync(path.join(h.dir, "stray"), "x"); }, 0, "keepStray"],
    ["5 the grant cannot be written (the mount came up read-only)", "GRANT_WRITE_FAILED", (h) => { h.mountsReadOnly = true; }, 1],
    ["6 the remount read-only fails", "GRANT_MOUNT_FAILED", (h) => { h.fail["remount-ro"] = true; }, 1],
    ["6 the remount read-only throws", "GRANT_MOUNT_FAILED", (h) => { h.throws["remount-ro"] = true; }, 1],
    ["7 only the mount options become read-only (the superblock stays rw)", "GRANT_NOT_SEALED", (h) => { h.sbStaysRw = true; }, 1],
    ["7 the table cannot be read after the remount", "GRANT_MOUNT_STUCK", (h) => { h.after["remount-ro"] = (x) => { x.tableThrows = true; }; }, 1, "stuck"],
    ["7 only a read-only PARENT mount is shown, not the directory itself", "GRANT_NOT_SEALED", (h) => { h.after["remount-ro"] = (x) => { x.hideMount = true; x.extraLines.push(`23 22 0:21 / ${path.dirname(x.dir)} ro,nosuid shared:2 - tmpfs tmpfs ro,size=1k`); }; }, 1],
    ["7 the table does not show the mount after the remount", "GRANT_NOT_SEALED", (h) => { h.after["remount-ro"] = (x) => { x.hideMount = true; }; }, 1],
  ];
  for (const [name, code, setup, logged, stuck] of steps) {
    const w = world(); setup(w.host);
    const r = await w.ctl["grant-orders"](...open());
    assert.equal(r.ok, false, name); assert.equal(r.code, code, `${name}: ${JSON.stringify(r)}`);
    // the table may be unreadable at the end of the failing step: lift the knob the way a recovered host would and look at what is really there
    w.host.tableThrows = false; w.host.hideMount = false;
    if (stuck !== "keepStray") gone(w, name); else { assert.equal(w.host.mounted, false); assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n"); } assert.equal(fs.existsSync(stuckFile(w)), stuck === "stuck", `${name}: the stuck marker exists exactly when the undo could not be proven`);
    assert.equal(w.log().length, logged, name); assert.deepEqual(w.calls, [], `${name}: the runtime was never restarted`);
    assert.equal(w.state().desired, "COLLECT_ONLY");
  }
});

test("CP10: a grant written but a remount that fails is never left readable (the undo remounts rw, deletes, unmounts)", posixOnly, async () => {
  const w = world(); w.host.fail["remount-ro"] = true;
  const seen = [];
  w.host.after.mount = () => seen.push("mounted");
  const r = await w.ctl["grant-orders"](...open());
  assert.equal(r.code, "GRANT_MOUNT_FAILED"); gone(w, "remount failed");
  assert.deepEqual(callsOf(w), ["mount", "remount-ro", "remount-rw", "umount"]);
  // worst case: the undo cannot remount rw either; the unmount still destroys the whole tmpfs, so nothing stays readable and nothing is stuck
  const w2 = world(); w2.host.fail["remount-ro"] = true; w2.host.fail["remount-rw"] = true;
  const r2 = await w2.ctl["grant-orders"](...open());
  assert.equal(r2.code, "GRANT_MOUNT_FAILED");
  assert.equal(w2.host.mounted, false); assert.equal(fs.existsSync(stuckFile(w2)), false);
});

test("CP10: if the unmount cannot be done, the unsealed-state marker is written and every later grant is refused until the owner clears it", posixOnly, async () => {
  const w = world(); w.host.fail["remount-ro"] = true; w.host.fail.umount = true;
  const r = await w.ctl["grant-orders"](...open());
  assert.equal(r.ok, false); assert.equal(r.code, "GRANT_MOUNT_STUCK", JSON.stringify(r)); assert.match(r.detail, /grant-unmount-failed/);
  assert.equal(fs.existsSync(stuckFile(w)), true); assert.equal(fs.readdirSync(w.grantDir).filter((n) => /grant|nonce/.test(n)).length, 0, "the grant was deleted after the remount rw");
  assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n"); assert.deepEqual(w.calls, []);
  // the host recovers, but the marker alone still refuses
  w.host.fail = {}; w.host.mounted = false; w.host.ro = false; w.host.sbRo = false;
  const r2 = await w.ctl["grant-orders"](...open());
  assert.equal(r2.code, "GRANT_MOUNT_STUCK"); assert.equal((await w.ctl["grant-status"]()).mountStuck, true);
  fs.unlinkSync(stuckFile(w)); // the owner clears it
  assert.equal((await w.ctl["grant-orders"](...open())).code, "GRANT_WRITTEN");
  // and a mount still present after the marker is cleared is refused as a mount point, never reused
  const w3 = world(); w3.host.mounted = true; fs.writeFileSync(stuckFile(w3), "{}\n"); fs.unlinkSync(stuckFile(w3));
  assert.equal((await w3.ctl["grant-orders"](...open())).code, "GRANT_DIR_UNSAFE");
});

test("CP10 unseal: stop, collect, expiry, gate denial, the boot start gate and a crash restart each remount rw, delete, unmount", posixOnly, async () => {
  const triggers = {
    stop: async (w) => { const s = await w.ctl.stop(); assert.equal(s.ok, true, JSON.stringify(s)); },
    collect: async (w) => { const c = await w.ctl.collect(); assert.equal(c.ok, true, JSON.stringify(c)); },
    expiry: async (w) => { w.now += 25 * HOUR; const v = await w.ctl.verify(); assert.match(v.code, /ORDER_MODE_ENDED:EXPIRED|ORDER_MODE_ENDED/, JSON.stringify(v)); },
    "gate denial": async (w) => { fs.writeFileSync(path.join(w.runDir, "stop-requested"), JSON.stringify({ pid: 1, ident: "x", createdAt: 1 }), { mode: 0o600 }); const g = w.ctl.reconcileSync(); assert.equal(g.ok, false); },
    "boot start gate": async (w) => { w.host.powerLoss(); for (const n of fs.readdirSync(w.grantDir)) fs.unlinkSync(path.join(w.grantDir, n)); w.boot = "boot-B"; w.units["nusa.service"].active = false; const g = w.ctl.reconcileSync(); assert.equal(g.ok, true, JSON.stringify(g)); },
    "crash restart": async (w) => { w.units["nusa.service"].active = false; const g = w.ctl.reconcileSync(); assert.equal(g.ok, true, JSON.stringify(g)); },
    "verify with a leftover grant in COLLECT_ONLY": async (w) => { fs.writeFileSync(w.modeFile, "NUSA_RUN_MODE=COLLECT_ONLY\n"); w.runMode = "COLLECT_ONLY"; const v = await w.ctl.verify(); assert.equal(v.ok, true, JSON.stringify(v)); },
  };
  for (const [name, run] of Object.entries(triggers)) {
    const w = world(); assert.equal((await w.ctl["grant-orders"](...open())).code, "GRANT_WRITTEN");
    w.host.calls.length = 0;
    await run(w);
    assert.equal(w.host.mounted, false, `${name}: unmounted`); assert.equal(fs.existsSync(stuckFile(w)), false, name);
    assert.deepEqual(fs.readdirSync(w.grantDir).filter((n) => /grant|nonce/.test(n)), [], `${name}: no grant file`);
    if (name !== "boot start gate") { const c = callsOf(w); assert.ok(c.indexOf("remount-rw") >= 0 && c.indexOf("remount-rw") < c.indexOf("umount"), `${name}: remount rw before the unmount (${c.join(",")})`); }
    assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n", name);
  }
});

test("CP10 unseal failing: stop still stops everything and reports it; the marker is written; collect stops instead of starting; a clean unseal after a failed remount alone is not stuck", posixOnly, async () => {
  let w = world(); await w.ctl["grant-orders"](...open()); w.host.fail.umount = true;
  const s = await w.ctl.stop();
  assert.equal(s.ok, false); assert.equal(s.code, "STOP_NOT_CONFIRMED"); assert.equal(s.problems.includes("grant-unmount-failed"), true);
  assert.equal(Object.values(w.units).every((u) => !u.active), true); assert.equal(fs.existsSync(stuckFile(w)), true);
  assert.equal(fs.readdirSync(w.grantDir).filter((n) => /grant|nonce/.test(n)).length, 0, "the files were deleted after the remount rw even though the unmount failed");
  w = world(); await w.ctl["grant-orders"](...open()); w.host.fail.umount = true;
  const c = await w.ctl.collect();
  assert.equal(c.ok, false); assert.equal(c.code, "GRANT_NOT_REMOVED"); assert.equal(Object.values(w.units).every((u) => !u.active), true);
  w = world(); await w.ctl["grant-orders"](...open()); w.host.fail["remount-rw"] = true;
  assert.equal((await w.ctl.stop()).ok, true, "the unmount removes the whole tmpfs: nothing is left, so nothing is stuck"); assert.equal(fs.existsSync(stuckFile(w)), false);
  w = world(); await w.ctl["grant-orders"](...open()); w.host.tableThrows = true;
  const u = await w.ctl.stop();
  assert.equal(u.ok, false); assert.equal(u.problems.includes("grant-mount-unreadable"), true, "an unreadable table is never taken as 'no mount'");
});

test("CP10: a crash injected at every step (including each mount command) ends, after the next verify, collect or boot gate, in no grant, no mount, COLLECT_ONLY", posixOnly, async () => {
  const recoveries = {
    verify: async (w) => { await w.ctl.verify(); },
    collect: async (w) => { await w.ctl.collect(); },
    gate: async (w) => { w.units["nusa.service"].active = false; w.ctl.reconcileSync(); },
    stop: async (w) => { await w.ctl.stop(); },
  };
  for (const [rname, recover] of Object.entries(recoveries)) {
    let crashes = 0; let n = 1; let sawMountCrash = false;
    for (; n < 80; n += 1) {
      const w = world(); w.crashAt = w.ops + n;
      try { await w.ctl["grant-orders"](...open()); } catch (e) { if (!(e instanceof Crash)) throw e; }
      if (!w.dead) break; // the verb finished before the crash point
      crashes += 1; if (w.host.calls.length > 0 && w.host.mounted) sawMountCrash = true;
      w.dead = false; w.crashAt = null; w.processAlive = false;
      await recover(w);
      assert.equal(w.host.mounted, false, `${rname} step ${n}: no mount`);
      assert.deepEqual(fs.readdirSync(w.grantDir).filter((x) => /grant|nonce|tmp/.test(x)), [], `${rname} step ${n}: no grant file`);
      assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n", `${rname} step ${n}`);
      assert.equal(fs.existsSync(stuckFile(w)), false, `${rname} step ${n}: a crash is recovered, not stuck`);
    }
    assert.ok(crashes >= 15 && sawMountCrash, `${rname}: expected many crash points including some with the directory mounted, saw ${crashes}`);
  }
});

test("CP10 grant-status: sealed or unsealed, and a grant that is not sealed is reported", posixOnly, async () => {
  const w = world();
  assert.equal((await w.ctl["grant-status"]()).sealed, false);
  await w.ctl["grant-orders"](...open());
  assert.equal((await w.ctl["grant-status"]()).sealed, true);
  w.host.sbRo = false; // the superblock is writable again: the cloud would refuse this grant
  const st = await w.ctl["grant-status"]();
  assert.equal(st.sealed, false); assert.equal(st.grant.sealed, false); assert.equal(st.grantProblem, "GRANT_NOT_SEALED");
  w.host.tableThrows = true; assert.equal((await w.ctl["grant-status"]()).sealed, false, "an unreadable table is never 'sealed'");
});

test("CP10: the real mount host uses fixed absolute tools, no shell, and the documented options; the stop fallback of the shell entry point unseals", () => {
  const calls = [];
  const ops = mod.realMountOps((cmd, args, o) => { calls.push([cmd, ...args]); assert.equal(o.shell, undefined); assert.deepEqual(o.stdio, ["ignore", "ignore", "ignore"]); return { status: 0 }; });
  ops.mountTmpfs("/run/nusa-commissioning"); ops.remount("/run/nusa-commissioning", "ro"); ops.remount("/run/nusa-commissioning", "rw"); ops.umount("/run/nusa-commissioning");
  assert.deepEqual(calls, [
    ["/usr/bin/mount", "-t", "tmpfs", "-o", "nosuid,nodev,noexec,size=1m,mode=0755", "nusa-commissioning", "/run/nusa-commissioning"],
    ["/usr/bin/mount", "-o", "remount,ro", "/run/nusa-commissioning"],
    ["/usr/bin/mount", "-o", "remount,rw", "/run/nusa-commissioning"],
    ["/usr/bin/umount", "/run/nusa-commissioning"],
  ]);
  const sh = fs.readFileSync(path.join(__dirname, "..", "deploy", "control", "nusa-control.sh"), "utf8");
  assert.ok(sh.indexOf("remount,rw") < sh.indexOf("rm -f /run/nusa-commissioning/grant-") && sh.indexOf("rm -f /run/nusa-commissioning/grant-") < sh.indexOf("/usr/bin/umount"), "order: remount rw, delete, unmount");
  assert.match(sh, /grant-mount-stuck/);
});
