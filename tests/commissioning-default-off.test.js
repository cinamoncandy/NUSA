"use strict";
// CP4 T2 (WO-RISK-20261202-COMMISSIONING-CP4-DRY-RUN): the SHIPPED default is COLLECT_ONLY with no grant, and a default that would enable
// PAPER_ORDERS fails a test. Reads the files that ship (deploy/, the runtime switch) and drives the real controller on a fake host. No network,
// no secret, no real host. Nothing here selects PAPER_ORDERS, writes a grant or installs anything.
const test = require("node:test");
const assert = require("node:assert/strict");
const { BASELINE_ID, BASELINE_HASH } = require("./helpers/baseline-pin.js");
const fs = require("node:fs");
const path = require("node:path");
const { isPaperOrderPathEnabled, effectiveRunMode } = require("../dist/apps/cloud/src/runtime.js");
const { CommissioningAuthority, CommissioningOrderPort, InMemoryCommissioningReservationStore, COMMISSIONING_GRANT_DIR } = require("../dist/apps/cloud/src/commissioningAuthority.js");
const mod = require("../deploy/control/nusa-control.js");
const { hostWorld, memoryMarks, A } = require("./helpers/commissioning-fake-host.js");

const posixOnly = process.platform === "win32" ? { skip: "the controller runs only on the Linux host" } : {};
const norm = (text) => text.replace(/\r\n/g, "\n");
const read = (rel) => norm(fs.readFileSync(path.join(__dirname, "..", rel), "utf8"));
const uncommented = (text) => norm(text).split("\n").filter((l) => !/^\s*#/.test(l));
const parseEnv = (text) => Object.fromEntries(uncommented(text).map((l) => /^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2].replace(/^["']|["']$/g, "")]));
/** Every file that ships under deploy/ (text only). */
function deployFiles(dir = path.join(__dirname, "..", "deploy")) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? deployFiles(path.join(dir, e.name)) : /\.(png|jpg|ico|zip|gz)$/.test(e.name) ? [] : [path.join(dir, e.name)]));
}

test("T2 the runtime switch: orders exist only when the legacy switch is exactly ON AND the host mode does not forbid it (a grid of every default)", () => {
  const values = [undefined, "", "OFF", "off", "ON", "on", "true", "1"];
  const modes = [undefined, "", "STOPPED", "COLLECT_ONLY", "PAPER_ORDERS", "paper_orders", "typo"];
  for (const path of values) for (const mode of modes) for (const require of [undefined, "1"]) {
    const env = { ...(path === undefined ? {} : { NUSA_PAPER_ORDER_PATH: path }), ...(mode === undefined ? {} : { NUSA_RUN_MODE: mode }), ...(require === undefined ? {} : { NUSA_REQUIRE_RUN_MODE: require }) };
    const on = path === "ON" && (mode === "PAPER_ORDERS" || (mode === undefined && require === undefined));
    assert.equal(isPaperOrderPathEnabled(env), on, JSON.stringify(env));
    assert.equal(effectiveRunMode(env), on ? "PAPER_ORDERS" : "COLLECT_ONLY", JSON.stringify(env));
  }
  assert.equal(isPaperOrderPathEnabled({}), false, "an empty environment: no order path");
  assert.equal(effectiveRunMode({}), "COLLECT_ONLY");
});

test("T2 the shipped files: every default is orders OFF, COLLECT_ONLY, and no file under deploy/ turns orders on or writes a grant", () => {
  // the shipped runtime environment example, combined with what the controller installs (the mode file and the drop-in)
  const example = parseEnv(read("deploy/cloud-paper/cloud-paper.env.example"));
  assert.equal(example.NUSA_PAPER_ORDER_PATH, "OFF");
  const dropin = read("deploy/control/dropins/nusa.service.d/20-run-mode.conf");
  assert.match(dropin, /^Environment=NUSA_REQUIRE_RUN_MODE=1$/m);
  assert.match(dropin, /^UnsetEnvironment=NUSA_PAPER_ORDER_PATH$/m);
  const install = read("deploy/control/install.sh");
  assert.match(install, /printf 'NUSA_RUN_MODE=COLLECT_ONLY\\n'|<<<"NUSA_RUN_MODE=COLLECT_ONLY"/);
  const modeFileDefault = parseEnv("NUSA_RUN_MODE=COLLECT_ONLY");
  for (const env of [example, { ...example, ...modeFileDefault }, { ...example, ...modeFileDefault, NUSA_REQUIRE_RUN_MODE: "1" }, { NUSA_REQUIRE_RUN_MODE: "1" }]) {
    assert.equal(isPaperOrderPathEnabled(env), false, JSON.stringify(env));
    assert.equal(effectiveRunMode(env), "COLLECT_ONLY");
  }
  // no shipped file under deploy/ sets the legacy switch to ON, names PAPER_ORDERS as a mode value, or ships a grant file
  for (const file of deployFiles()) {
    const rel = path.relative(path.join(__dirname, ".."), file);
    const lines = uncommented(norm(fs.readFileSync(file, "utf8")));
    if (!/nusa-control\.js$/.test(file)) {
      assert.ok(!lines.some((l) => /NUSA_PAPER_ORDER_PATH\s*=\s*["']?(ON|on|1|true)\b/.test(l)), `${rel}: the legacy switch is never ON by default`);
      assert.ok(!lines.some((l) => /NUSA_RUN_MODE\s*=\s*["']?PAPER_ORDERS/.test(l)), `${rel}: PAPER_ORDERS is never a default mode`);
    }
    assert.ok(!/(^|\/)grant-[^/]*\.json$|(^|\/)commissioning-nonce$/.test(rel), `${rel}: no grant file ships`);
  }
  // the installer neither creates the grant directory content nor invokes the grant verb
  assert.ok(!/grant-orders|grant-[0-9a-f]|commissioning-nonce/.test(uncommented(install).join("\n")), "install.sh never writes or requests a grant");
});

test("T2 the controller cannot represent or write PAPER_ORDERS, and a fresh install is STOPPED then COLLECT_ONLY with an empty grant directory", posixOnly, async () => {
  assert.throws(() => mod.validateState({ schemaVersion: mod.SCHEMA_VERSION, version: 1, desired: "PAPER_ORDERS", active: A, adopted: true, proven: [], attempt: null, grant: null, intent: null }), /PAPER_ORDERS is not available/);
  const w = hostWorld();
  try {
    assert.throws(() => mod.writeModeFile(require("node:fs"), w.modeFile, "PAPER_ORDERS", process.getuid ? process.getuid() : 0), /MODE_REFUSED|cannot be written/);
    assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n");
    // a fresh install: init records STOPPED, collect makes it COLLECT_ONLY; neither creates a grant
    fs.rmSync(path.join(w.stateDir, "state.json"));
    const init = await w.ctl.init(A);
    assert.equal(init.ok, true, JSON.stringify(init));
    assert.equal(w.store.read().state.desired, "STOPPED");
    assert.deepEqual(fs.readdirSync(w.grantDir), [], "init creates no grant");
    const collect = await w.ctl.collect();
    assert.equal(collect.ok, true, JSON.stringify(collect));
    const state = w.store.read().state;
    assert.equal(state.desired, "COLLECT_ONLY");
    assert.equal(state.grant, null);
    assert.equal(fs.readFileSync(w.modeFile, "utf8"), "NUSA_RUN_MODE=COLLECT_ONLY\n");
    assert.deepEqual(fs.readdirSync(w.grantDir), [], "collect creates no grant");
    const status = await w.ctl["grant-status"]();
    assert.equal(status.ok, true); assert.equal(status.grant, null); assert.equal(status.grantProblem, null);
    assert.equal(status.totalMsUsed, 0, "no grant was ever logged");
    assert.equal(fs.existsSync(path.join(w.stateDir, "grant-log.jsonl")), false);
  } finally { w.cleanup(); }
});

test("T2 the cloud with its shipped defaults has no commissioning authority: no grant directory means NO_GRANT and no order", () => {
  assert.equal(COMMISSIONING_GRANT_DIR, "/run/nusa-commissioning");
  assert.equal(fs.existsSync(COMMISSIONING_GRANT_DIR), false, "the sandbox has no grant directory");
  const authority = new CommissioningAuthority({ fs: require("../dist/apps/cloud/src/commissioningAuthority.js").nodeGrantFs, now: () => Date.UTC(2026, 11, 2), runningBuildSha: A, readBootId: () => "boot", marks: memoryMarks() });
  const state = authority.current();
  assert.equal(state.ok, false); assert.equal(state.code, "NO_GRANT");
  const port = new CommissioningOrderPort({ authority, reservations: new InMemoryCommissioningReservationStore(), readAccount: () => ({ heldQuantity: 0, openPositions: 0 }) });
  const answer = port.authorize({ decisionId: "d1", strategyId: BASELINE_ID, market: "KRW-BTC", side: "BUY", quantity: 0.00018, price: 50_000_000, now: Date.UTC(2026, 11, 2), killSwitchActive: false });
  assert.equal(answer.ok, false);
  assert.equal(answer.code, "NO_GRANT");
});

test("T2 source pins: the runtime enables commissioning only inside the PAPER_ORDERS start and the legacy switch rule is unchanged", () => {
  const runtime = read("apps/cloud/src/runtime.ts");
  assert.match(runtime, /if \(env\.NUSA_RUN_MODE !== undefined && env\.NUSA_RUN_MODE !== "PAPER_ORDERS"\) return false;/);
  assert.match(runtime, /if \(env\.NUSA_REQUIRE_RUN_MODE === "1" && env\.NUSA_RUN_MODE === undefined\) return false;/);
  assert.match(runtime, /return env\.NUSA_PAPER_ORDER_PATH === "ON";/);
  const start = runtime.indexOf("const startPaperRuntime");
  assert.ok(start > 0 && runtime.indexOf("if (!paperOrderPathEnabled)", start) > 0 && runtime.indexOf("if (!paperOrderPathEnabled)", start) < runtime.indexOf("enableCommissioning(", start), "the OFF return comes before enableCommissioning");
});
