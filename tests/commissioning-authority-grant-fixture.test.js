"use strict";
// CP2: the verifier fixture. The grant files are written by the REAL CP1 controller verb (deploy/control/nusa-control.js, merged from the CP1 branch)
// into a temp directory and read back through the CP2 reader, so the writer and the verifier cannot drift apart. Nothing here installs or runs
// the controller on a host; the file system, clock, boot id and systemd are fakes. Orders stay OFF.
const test = require("node:test");
const assert = require("node:assert/strict");
const { BASELINE_ID, BASELINE_HASH } = require("./helpers/baseline-pin.js");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { makeFakeMountHost } = require("./helpers/fake-mount-host.js");
const mod = require("../deploy/control/nusa-control.js");
const { makeController, stateStore, UNITS } = mod;
const { CommissioningAuthority, verifyGrant, decideCommissioningOrder } = require("../dist/apps/cloud/src/commissioningAuthority.js");

const A = "a".repeat(40);
const B = "b".repeat(40);
const UID = process.getuid ? process.getuid() : 0;
const posixOnly = process.platform === "win32" ? { skip: "the controller runs only on the Linux host" } : {};
const NOW = Date.UTC(2026, 11, 2, 3, 0, 0);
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
    selfIdentity: () => ({ pid: 4001, ident: "t1" }), processIdentity: (pid) => (pid === 4001 ? "t1" : null),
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


// The cloud's view of that directory: the real bytes, with the facts a root-owned read-only mount would report.
function readerFor(w, now) {
  const GOOD = { isFile: true, uid: 0, mode: 0o400, readOnlyMount: true };
  const fsx = {
    listDir: (d) => fs.readdirSync(d),
    readFile: (p) => ({ bytes: new Uint8Array(fs.readFileSync(p)), facts: w.facts?.(p) ?? GOOD }),
  };
  let mark = null;
  return new CommissioningAuthority({ fs: fsx, now: () => now, runningBuildSha: A, readBootId: () => w.boot, marks: { read: () => mark, write: (m) => { mark = m; return true; } }, grantDir: w.grantDir });
}

test("a grant written by the CP1 verb is accepted by the CP2 reader with exactly the caps the owner asked for", posixOnly, async () => {
  const w = world();
  const r = await w.ctl["grant-orders"](...open({ ttl: 6, scaled: 30000 }));
  assert.equal(r.ok, true, JSON.stringify(r));
  const s = readerFor(w, NOW + 60_000).current();
  assert.equal(s.ok, true, JSON.stringify(s));
  assert.equal(s.phase, "ACTIVE");
  assert.equal(s.grant.grantId, r.grantId);
  assert.equal(s.grant.caps.maxOrderNotionalKrw, 10_000);
  assert.equal(s.grant.caps.strategyId, BASELINE_ID);
  assert.equal(s.grant.caps.maxOrdersPerGrant, 4);
  const decide = (req, held = { heldQuantity: 0, openPositions: 0 }) => decideCommissioningOrder(s.grant, "ACTIVE", { decisionId: "d", strategyId: BASELINE_ID, strategyParameterHash: BASELINE_HASH, market: "KRW-BTC", side: "BUY", quantity: 0.0001, price: 50_000_000, now: NOW, killSwitchActive: false, ...req }, held, { inGrant: 0, inKstDay: 0 }, "ALLOW");
  assert.deepEqual(decide({}), { ok: true, reserve: true });
  assert.equal(decide({ quantity: 0.0003 }).code, "CAP_NOTIONAL");
});

test("every way the controller can issue a grant is read back; every byte flipped in the written file is refused", posixOnly, async () => {
  const w = world();
  const r = await w.ctl["grant-orders"](...open({ ttl: 1, scaled: 12000 }));
  assert.equal(r.ok, true);
  const file = path.join(w.grantDir, w.grantFiles()[0]);
  const good = fs.readFileSync(file);
  for (let i = 0; i < good.length; i += 1) {
    const flipped = Buffer.from(good); flipped[i] ^= 0x01;
    const v = verifyGrant(new Uint8Array(flipped), { isFile: true, uid: 0, mode: 0o400, readOnlyMount: true }, NOW + 60_000, A, "boot-A", fs.readFileSync(path.join(w.grantDir, "commissioning-nonce"), "utf8"));
    assert.equal(v.ok, false, `byte ${i} flipped`);
  }
  assert.equal(readerFor(w, NOW + 60_000).current().ok, true, "the untouched file is fine");
});

test("the reader refuses what the controller's own files say is wrong: another build, another boot, a missing or different nonce, a writable file or mount", posixOnly, async () => {
  const w = world();
  assert.equal((await w.ctl["grant-orders"](...open())).ok, true);
  const at = NOW + 60_000;
  const code = (a) => { const s = a.current(); return s.ok ? "OK" : s.code; };
  assert.equal(code(readerFor(w, at)), "OK");
  assert.equal(code(readerFor({ ...w, boot: "boot-B" }, at)), "GRANT_INTEGRITY", "a reboot erases authority");
  const other = new CommissioningAuthority({ fs: { listDir: (d) => fs.readdirSync(d), readFile: (p) => ({ bytes: new Uint8Array(fs.readFileSync(p)), facts: { isFile: true, uid: 0, mode: 0o400, readOnlyMount: true } }) }, now: () => at, runningBuildSha: B, readBootId: () => w.boot, marks: { read: () => null, write: () => true }, grantDir: w.grantDir });
  assert.equal(code(other), "BUILD_MISMATCH");
  assert.equal(code(readerFor({ ...w, facts: () => ({ isFile: true, uid: 0, mode: 0o666, readOnlyMount: true }) }, at)), "GRANT_INTEGRITY", "writable");
  assert.equal(code(readerFor({ ...w, facts: () => ({ isFile: true, uid: 0, mode: 0o400, readOnlyMount: false }) }, at)), "GRANT_INTEGRITY", "writable mount");
  const nonceFile = path.join(w.grantDir, "commissioning-nonce");
  // The controller creates this fixture as read-only. Make the test-owned temp file writable
  // before tampering with its bytes; the reader still receives the root-owned/read-only facts.
  fs.chmodSync(nonceFile, 0o600);
  fs.writeFileSync(nonceFile, "not-the-nonce\n");
  assert.equal(code(readerFor(w, at)), "GRANT_INTEGRITY", "the nonce record differs");
  fs.unlinkSync(path.join(w.grantDir, "commissioning-nonce"));
  assert.equal(code(readerFor(w, at)), "GRANT_INTEGRITY", "no nonce record");
});

test("a CP1 close-only grant: the reader sees it as CLOSE_ONLY (issued expired, cap 0); a SELL up to the held quantity is allowed, a BUY never, and 0 is not uncapped", posixOnly, async () => {
  const w = world();
  const r = await w.ctl["grant-orders"](...closeArgs({ quantity: 0.002 }));
  assert.equal(r.ok, true, JSON.stringify(r));
  const s = readerFor(w, NOW + 60_000).current();
  assert.equal(s.ok, true, JSON.stringify(s));
  assert.equal(s.phase, "CLOSE_ONLY");
  assert.equal(s.grant.expiresAt, s.grant.issuedAt);
  assert.equal(s.grant.caps.maxOrderNotionalKrw, 0);
  const req = (side, quantity) => ({ decisionId: "d", strategyId: BASELINE_ID, strategyParameterHash: BASELINE_HASH, market: "KRW-BTC", side, quantity, price: 50_000_000, now: NOW, killSwitchActive: false });
  const held = { heldQuantity: 0.002, openPositions: 1 };
  const z = { inGrant: 0, inKstDay: 0 };
  assert.deepEqual(decideCommissioningOrder(s.grant, s.phase, req("SELL", 0.002), held, z, "ALLOW"), { ok: true, reserve: false });
  assert.equal(decideCommissioningOrder(s.grant, s.phase, req("SELL", 0.003), held, z, "ALLOW").code, "CAP_OPEN_POSITION");
  assert.equal(decideCommissioningOrder(s.grant, s.phase, req("BUY", 0.0001), { heldQuantity: 0, openPositions: 0 }, z, "ALLOW").code, "EXPIRED");
  const later = readerFor(w, NOW + 24 * 3_600_000 + 60_000).current();
  assert.equal(later.ok, false, "after 24 h the close-only grant is over");
});

test("the reader never changes the grant directory (it is read-only by contract): a snapshot before and after is identical", posixOnly, async () => {
  const w = world();
  assert.equal((await w.ctl["grant-orders"](...open())).ok, true);
  const snap = () => JSON.stringify(fs.readdirSync(w.grantDir).sort().map((n) => [n, fs.readFileSync(path.join(w.grantDir, n), "utf8"), fs.statSync(path.join(w.grantDir, n)).mode]));
  const before = snap();
  for (let i = 0; i < 3; i += 1) readerFor(w, NOW + 60_000 + i).current();
  assert.equal(snap(), before);
});
