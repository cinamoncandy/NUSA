"use strict";
// Shared fake host for the commissioning dry run (CP4): the CP1 controller on real temp directories, with a fake systemd, clock, boot id and
// health, plus the cloud's grant reader over the real bytes the controller wrote. No network, no secret, no real host, no exchange client.
const crypto = require("node:crypto");
const { BASELINE_ID, BASELINE_HASH } = require("./baseline-pin.js");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { makeFakeMountHost } = require("./fake-mount-host.js");
const mod = require("../../deploy/control/nusa-control.js");
const { makeController, stateStore, UNITS } = mod;

const A = "a".repeat(40);
const B = "b".repeat(40);
const HASH = BASELINE_HASH;
const UID = process.getuid ? process.getuid() : 0;
const NOW = Date.UTC(2026, 11, 2, 3, 0, 0);
const MARKET = "KRW-BTC";
const STRATEGY_ID = BASELINE_ID;

// CP11: the unseal removes the grant directory together with its mount, so "no grant" is an absent directory as well as an empty one.
const lsGrantDir = (d) => { try { return fs.readdirSync(d); } catch (e) { if (e && e.code === "ENOENT") return []; throw e; } };

// ---- the fake host: the CP1 controller on real temp directories, with a fake systemd, clock, boot id and health -------------------------
function hostWorld() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "nusa-cp4-"));
  const mk = (d, mode) => { fs.mkdirSync(d, { recursive: true }); fs.chmodSync(d, mode); return d; };
  const stateDir = mk(path.join(base, "state"), 0o700);
  const runDir = mk(path.join(base, "run"), 0o700);
  const grantDir = mk(path.join(base, "grants"), 0o755); // stands for the root-owned volatile /run/nusa-commissioning
  const etc = mk(path.join(base, "etc"), 0o755);
  mk(path.join(base, "releases", A), 0o755); mk(path.join(base, "releases", B), 0o755);
  const currentLink = path.join(base, "current");
  fs.symlinkSync(path.join(base, "releases", A), currentLink);
  const modeFile = path.join(etc, "run-mode.env");
  fs.writeFileSync(modeFile, "NUSA_RUN_MODE=COLLECT_ONLY\n");
  const units = Object.fromEntries(UNITS.map((u) => [u, { active: true, enabled: true }]));
  const w = { base, stateDir, runDir, grantDir, modeFile, currentLink, units, now: NOW, boot: "boot-A", orders: true, uid: 0, healthy: true, runMode: "COLLECT_ONLY", position: { market: MARKET, quantity: 0.002 }, calls: [] };
  const host = makeFakeMountHost(grantDir);
  const systemctl = (args) => {
    const [verb, ...rest] = args; const unit = rest.filter((a) => a !== "--quiet")[0]; const u = units[unit];
    if (["stop", "disable", "enable", "start", "restart"].includes(verb)) w.calls.push(args.join(" "));
    if (!u) return 4;
    if (verb === "restart" && unit === "nusa.service" && w.failRestartTimes > 0) { w.failRestartTimes -= 1; return 1; } // test hook: the restart itself fails
    switch (verb) {
      case "stop": u.active = false; return 0;
      case "disable": u.enabled = false; return 0;
      case "enable": u.enabled = true; return 0;
      case "start": case "restart": u.active = true; if (unit === "nusa.service" && !(w.ignoreOrderModeTimes > 0 && w.ignoreOrderModeTimes-- > 0)) w.runMode = /^NUSA_RUN_MODE=PAPER_ORDERS\nNUSA_COMMISSIONING_GRANT_ID=[0-9a-f]{32}\n$/.test(fs.readFileSync(modeFile, "utf8").replace(/\r\n/g, "\n")) ? "PAPER_ORDERS" : "COLLECT_ONLY"; return 0;
      case "is-active": return u.active ? 0 : 3;
      case "is-enabled": return u.enabled ? 0 : 1;
      default: return 1;
    }
  };
  let counter = 0;
  w.ctl = makeController({
    fs, systemctl, mountOps: host,
    identifiedHealth: async () => {
      if (!w.healthy || !units["nusa.service"].active) return { body: null, ownerPids: [] };
      return { body: { runtime: { runMode: w.runMode, sourceCommitSha: path.basename(fs.readlinkSync(currentLink)) } }, ownerPids: [4242] };
    },
    cgroupOf: () => "0::/system.slice/nusa.service",
    selfIdentity: () => ({ pid: 4001, ident: "t1" }), processIdentity: (pid) => (pid === 4001 ? "t1" : null),
    bootId: () => { if (w.boot === null) throw new Error("no boot id"); return w.boot; },
    ordersOff: async () => w.orders, callerUid: () => w.uid,
    openCommissioningPosition: async () => w.position,
    randomId: () => { counter += 1; return crypto.createHash("sha256").update(`cp4-id${counter}`).digest("hex").slice(0, 32); },
    now: () => w.now, monotonic: () => w.now, sleep: async (ms) => { w.now += ms; },
    config: { stateDir, runDir, grantDir, releasesDir: path.join(base, "releases"), modeFile, currentLink, startCeilingMs: 60_000, pollMs: 5_000, expectedUid: UID, checkAncestors: false },
  });
  w.host = host;
  w.store = stateStore(fs, stateDir, UID);
  w.store.create({ schemaVersion: 1, version: 1, desired: "COLLECT_ONLY", active: A, adopted: true, proven: [], attempt: null, grant: null, intent: null });
  w.lsGrant = () => lsGrantDir(grantDir);
  w.grantFiles = () => lsGrantDir(grantDir).filter((n) => /^grant-.*\.json$/.test(n));
  w.cleanup = () => fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  /**
   * A reboot: the volatile directory is empty, the boot id changes, the runtime process is gone and the start gate (the real controller reconcile)
   * decides at boot whether and how it starts; the state directory and the mode file survive on disk. Returns the gate's answer.
   */
  w.reboot = (bootId = "boot-B") => {
    for (const n of lsGrantDir(grantDir)) fs.rmSync(path.join(grantDir, n), { force: true });
    host.powerLoss();
    w.boot = bootId;
    units["nusa.service"].active = false;
    const gate = w.ctl.reconcileSync();
    if (gate.ok) { units["nusa.service"].active = true; w.runMode = /^NUSA_RUN_MODE=PAPER_ORDERS\n/.test(fs.readFileSync(modeFile, "utf8").replace(/\r\n/g, "\n")) ? "PAPER_ORDERS" : "COLLECT_ONLY"; }
    return gate;
  };
  return w;
}
let refN = 0;
const freshRef = () => { refN += 1; return `OWNER-20261202-dry${String(refN).padStart(4, "0")}`; };
const grantArgs = (o = {}) => ["--class", "commissioning", "--ttl", String(o.ttl ?? 24), "--sha", o.sha ?? A, "--strategy-id", o.sid ?? STRATEGY_ID, "--strategy-hash", HASH, "--market", o.market ?? MARKET, "--scaled-max-order-notional", String(o.scaled ?? 20000), "--approval-ref", freshRef()];

// ---- the cloud side: the REAL production wiring over the real grant directory, fake owner/mount facts and a fake clock ---------------------
/** Reads the real bytes and real mode of the files the controller wrote. Owner and mount are the host's facts a temp directory cannot have. */
const hostGrantFs = () => ({
  listDir: (dir) => fs.readdirSync(dir),
  readFile: (file) => {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try { const st = fs.fstatSync(fd); return { bytes: new Uint8Array(fs.readFileSync(fd)), facts: { isFile: st.isFile(), uid: 0, mode: st.mode & 0o7777, readOnlyMount: true } }; } finally { fs.closeSync(fd); }
  },
});
const memoryMarks = () => { let m = null; return { read: () => m, write: (x) => { m = x; return true; } }; };


module.exports = { A, B, HASH, UID, NOW, MARKET, STRATEGY_ID, hostWorld, freshRef, grantArgs, hostGrantFs, memoryMarks };
