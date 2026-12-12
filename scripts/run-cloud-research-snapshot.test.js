"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { buildResearchEnv, DEFAULT_COST_MODEL_VERSION, run } = require("./run-cloud-research-snapshot.js");

const SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);

test("maps exact deployed source SHA and durable snapshot path into canonical Research env", () => {
  const env = buildResearchEnv({
    NUSA_SOURCE_COMMIT: SHA,
    NUSA_CLOUD_STATE_DB_PATH: path.resolve("/var/lib/nusa/state.sqlite"),
  });
  assert.equal(env.NUSA_SOURCE_COMMIT_SHA, SHA);
  assert.equal(env.NUSA_RESEARCH_COST_MODEL_VERSION, DEFAULT_COST_MODEL_VERSION);
  assert.equal(env.NUSA_RESEARCH_REPLAY_SNAPSHOT_PATH, path.resolve("/var/lib/nusa/research-replay-snapshots.json"));
  assert.equal(env.NUSA_RESEARCH_LEARNING_LEDGER_PATH, path.resolve("/var/lib/nusa/research-investment-learning.jsonl"));
});
test("forward timeout/nonzero failures remain explicit while independent canonical Research proceeds", () => {
  for (const failure of [{ error: { code: "ETIMEDOUT" } }, { status: 1 }, { error: { code: "ENOENT" } }]) {
    let calls = 0;
    const result = run({ env: { NUSA_SOURCE_COMMIT: SHA, NUSA_CLOUD_STATE_DB_PATH: path.resolve("/var/lib/nusa/state.sqlite") },
      spawnSync: () => ++calls === 1 ? failure : { status: 0 } });
    assert.equal(calls, 13); assert.equal(result.forwardExecution, "FAILED"); assert.ok(result.forwardFailure);
  }
});

test("an order-book study failure is logged and never blocks canonical Research", () => {
  let calls = 0;
  const result = run({ env: { NUSA_SOURCE_COMMIT: SHA, NUSA_CLOUD_STATE_DB_PATH: path.resolve("/var/lib/nusa/state.sqlite") },
    spawnSync: () => ++calls === 2 ? { status: 1 } : { status: 0 } });
  assert.equal(calls, 13); assert.equal(result.status, "COMPLETED");
});

test("a trade-flow study failure is logged and never blocks canonical Research", () => {
  let calls = 0;
  const result = run({ env: { NUSA_SOURCE_COMMIT: SHA, NUSA_CLOUD_STATE_DB_PATH: path.resolve("/var/lib/nusa/state.sqlite") },
    spawnSync: (executable, args) => (args.includes("scripts/run-tradeflow-study.js") ? (calls += 1, { status: 1 }) : { status: 0 }) });
  assert.equal(calls, 2, "both pre-registered studies are attempted even if each fails"); assert.equal(result.status, "COMPLETED");
});

test("each trade-flow study failure is logged with its own version", () => {
  const messages = [];
  const original = console.error;
  console.error = (...args) => { messages.push(args.join(" ")); };
  try {
    run({ env: { NUSA_SOURCE_COMMIT: SHA, NUSA_CLOUD_STATE_DB_PATH: path.resolve("/var/lib/nusa/state.sqlite") },
      spawnSync: (executable, args, options) => (args.includes("scripts/run-tradeflow-study.js") && options.env.NUSA_TRADEFLOW_STUDY_ID === "ML_TRADEFLOW_60M_20261114" ? { status: 1 } : { status: 0 }) });
  } finally { console.error = original; }
  assert.deepEqual(messages.filter((m) => m.includes("TRADEFLOW_STUDY_FAILED_CLOSED")), ["[cloud-research-snapshot] TRADEFLOW_STUDY_FAILED_CLOSED:V2 exit=1 signal=none spawn=none"]);
});

test("a cross-market study failure is logged and never blocks canonical Research", () => {
  const messages = [];
  const original = console.error;
  console.error = (...args) => { messages.push(args.join(" ")); };
  let result;
  try {
    result = run({ env: { NUSA_SOURCE_COMMIT: SHA, NUSA_CLOUD_STATE_DB_PATH: path.resolve("/var/lib/nusa/state.sqlite") },
      spawnSync: (executable, args) => (args.includes("scripts/run-crossmarket-study.js") ? { status: 1 } : { status: 0 }) });
  } finally { console.error = original; }
  assert.equal(result.status, "COMPLETED");
  assert.deepEqual(messages.filter((m) => m.includes("CROSSMARKET_STUDY_FAILED_CLOSED")), ["[cloud-research-snapshot] CROSSMARKET_STUDY_FAILED_CLOSED"]);
});

test("a signal screen failure is logged and never blocks canonical Research", () => {
  const messages = [];
  const original = console.error;
  console.error = (...args) => { messages.push(args.join(" ")); };
  let result;
  try {
    result = run({ env: { NUSA_SOURCE_COMMIT: SHA, NUSA_CLOUD_STATE_DB_PATH: path.resolve("/var/lib/nusa/state.sqlite") },
      spawnSync: (executable, args) => (args.includes("scripts/run-signal-screen.js") ? { status: 1 } : { status: 0 }) });
  } finally { console.error = original; }
  assert.equal(result.status, "COMPLETED");
  assert.deepEqual(messages.filter((m) => m.includes("SIGNAL_SCREEN_STUDY_FAILED_CLOSED")), ["[cloud-research-snapshot] SIGNAL_SCREEN_STUDY_FAILED_CLOSED"]);
});

test("accepts matching deployed source commit identities", () => {
  const env = buildResearchEnv({
    NUSA_SOURCE_COMMIT: SHA.toUpperCase(),
    NUSA_SOURCE_COMMIT_SHA: ` ${SHA} `,
    NUSA_CLOUD_STATE_DB_PATH: path.resolve("/var/lib/nusa/state.sqlite"),
  });
  assert.equal(env.NUSA_SOURCE_COMMIT_SHA, SHA);
});

test("preserves an explicit cost-model identity and absolute snapshot path", () => {
  const env = buildResearchEnv({
    NUSA_SOURCE_COMMIT_SHA: SHA,
    NUSA_CLOUD_STATE_DB_PATH: path.resolve("/var/lib/nusa/state.sqlite"),
    NUSA_RESEARCH_COST_MODEL_VERSION: "declared-cost-v9",
    NUSA_RESEARCH_REPLAY_SNAPSHOT_PATH: path.resolve("/srv/nusa/research.json"),
    NUSA_RESEARCH_LEARNING_LEDGER_PATH: path.resolve("/srv/nusa/learning.jsonl"),
  });
  assert.equal(env.NUSA_RESEARCH_COST_MODEL_VERSION, "declared-cost-v9");
  assert.equal(env.NUSA_RESEARCH_REPLAY_SNAPSHOT_PATH, path.resolve("/srv/nusa/research.json"));
  assert.equal(env.NUSA_RESEARCH_LEARNING_LEDGER_PATH, path.resolve("/srv/nusa/learning.jsonl"));
});

test("fails closed when deployed source commit identities disagree", () => {
  assert.throws(() => buildResearchEnv({
    NUSA_SOURCE_COMMIT: SHA,
    NUSA_SOURCE_COMMIT_SHA: OTHER_SHA,
    NUSA_CLOUD_STATE_DB_PATH: path.resolve("/var/lib/nusa/state.sqlite"),
  }), /NUSA_SOURCE_COMMIT and NUSA_SOURCE_COMMIT_SHA disagree/);
});

test("fails closed on missing source identity or non-durable state", () => {
  assert.throws(() => buildResearchEnv({ NUSA_CLOUD_STATE_DB_PATH: path.resolve("/var/lib/nusa/state.sqlite") }), /exact NUSA_SOURCE_COMMIT/);
  assert.throws(() => buildResearchEnv({ NUSA_SOURCE_COMMIT: SHA, NUSA_CLOUD_STATE_DB_PATH: ":memory:" }), /durable Cloud state/);
  assert.throws(() => buildResearchEnv({ NUSA_SOURCE_COMMIT: SHA, NUSA_CLOUD_STATE_DB_PATH: path.resolve("/var/lib/nusa/state.sqlite"), NUSA_RESEARCH_REPLAY_SNAPSHOT_PATH: "relative.json" }), /absolute and durable/);
  assert.throws(() => buildResearchEnv({ NUSA_SOURCE_COMMIT: SHA, NUSA_CLOUD_STATE_DB_PATH: path.resolve("/var/lib/nusa/state.sqlite"), NUSA_RESEARCH_LEARNING_LEDGER_PATH: "relative.jsonl" }), /learning ledger path must be absolute and durable/);
});

test("runs bounded forward study then canonical preload + real public-market Research script", () => {
  let observed;
  const calls = [];
  const result = run({
    env: { NUSA_SOURCE_COMMIT: SHA, NUSA_CLOUD_STATE_DB_PATH: path.resolve("/var/lib/nusa/state.sqlite") },
    cwd: path.resolve("/opt/nusa/current"),
    executable: path.resolve("/usr/bin/node"),
    spawnSync: (executable, args, options) => {
      observed = { executable, args, options };
      calls.push(observed);
      return { status: 0, signal: null };
    },
  });
  assert.equal(result.status, "COMPLETED");
  assert.equal(calls.length, 13);
  assert.deepEqual(calls[0].args, ["--max-old-space-size=256", "scripts/run-regime-forward-study.js"]);
  assert.equal(calls[0].options.timeout, 120000);
  assert.deepEqual(calls[1].args, ["--max-old-space-size=256", "scripts/run-orderbook-study.js"]);
  assert.equal(calls[1].options.timeout, 600000);
  assert.deepEqual(calls[2].args, ["--max-old-space-size=256", "scripts/run-data-integrity-probe.js"]);
  assert.equal(calls[2].options.timeout, 120000);
  assert.deepEqual(calls[3].args, ["--max-old-space-size=256", "scripts/run-raim-study.js"]);
  assert.equal(calls[3].options.timeout, 600000);
  assert.deepEqual(calls[4].args, ["--max-old-space-size=256", "scripts/run-tradeflow-study.js"]);
  assert.equal(calls[4].options.timeout, 600000);
  assert.equal(calls[4].options.env.NUSA_TRADEFLOW_STUDY_ID, "ML_TRADEFLOW_60M_20261113");
  assert.deepEqual(calls[5].args, ["--max-old-space-size=256", "scripts/run-tradeflow-study.js"]);
  assert.equal(calls[5].options.timeout, 600000);
  assert.equal(calls[5].options.env.NUSA_TRADEFLOW_STUDY_ID, "ML_TRADEFLOW_60M_20261114");
  assert.deepEqual(calls[6].args, ["--max-old-space-size=256", "scripts/run-crossmarket-study.js"]);
  assert.equal(calls[6].options.timeout, 600000);
  assert.deepEqual(calls[7].args, ["--max-old-space-size=256", "scripts/run-signal-screen.js"]);
  assert.equal(calls[7].options.timeout, 600000);
  assert.deepEqual(calls[8].args, ["--max-old-space-size=256", "scripts/run-candle-extent-probe.js"]);
  assert.equal(calls[8].options.timeout, 120000);
  assert.deepEqual(calls[9].args, ["--max-old-space-size=256", "scripts/run-orderbook-gap-probe.js"]);
  assert.equal(calls[9].options.timeout, 120000);
  assert.deepEqual(calls[10].args, ["--max-old-space-size=256", "scripts/run-history-mining-discover.js"]);
  assert.equal(calls[10].options.timeout, 300000);
  assert.deepEqual(calls[11].args, ["--max-old-space-size=256", "scripts/run-forward-ret48-phase.js"]);
  assert.equal(calls[11].options.timeout, 900000);
  assert.equal(result.learningLedgerPath, path.resolve("/var/lib/nusa/research-investment-learning.jsonl"));
  assert.equal(observed.executable, path.resolve("/usr/bin/node"));
  assert.deepEqual(observed.args, ["--max-old-space-size=256", "-r", "./scripts/research-replay-snapshot-capture.js", "scripts/research-real-market-run.js"]);
  assert.ok(calls.every(call => call.args[0] === "--max-old-space-size=256"), "each spawned Research Node process must carry the bounded heap directly");
  assert.equal(observed.options.shell, false);
});

test("a forward RET48 phase failure is logged and never blocks canonical Research", () => {
  const messages = [];
  const original = console.error;
  console.error = (...args) => { messages.push(args.join(" ")); };
  let result;
  try {
    result = run({ env: { NUSA_SOURCE_COMMIT: SHA, NUSA_CLOUD_STATE_DB_PATH: path.resolve("/var/lib/nusa/state.sqlite") },
      spawnSync: (executable, args) => (args.includes("scripts/run-forward-ret48-phase.js") ? { status: 1 } : { status: 0 }) });
  } finally { console.error = original; }
  assert.equal(result.status, "COMPLETED");
  assert.deepEqual(messages.filter((m) => m.includes("FORWARD_RET48_FAILED_CLOSED")), ["[cloud-research-snapshot] FORWARD_RET48_FAILED_CLOSED"]);
});

test("a history mining failure is logged and never blocks canonical Research; the runner never invokes the look phase", () => {
  const messages = [];
  const original = console.error;
  console.error = (...args) => { messages.push(args.join(" ")); };
  let result;
  try {
    result = run({ env: { NUSA_SOURCE_COMMIT: SHA, NUSA_CLOUD_STATE_DB_PATH: path.resolve("/var/lib/nusa/state.sqlite") },
      spawnSync: (executable, args) => (args.includes("scripts/run-history-mining-discover.js") ? { status: 1 } : { status: 0 }) });
  } finally { console.error = original; }
  assert.equal(result.status, "COMPLETED");
  assert.deepEqual(messages.filter((m) => m.includes("HISTORY_MINING_FAILED_CLOSED")), ["[cloud-research-snapshot] HISTORY_MINING_FAILED_CLOSED"]);
  const source = require("node:fs").readFileSync(path.join(__dirname, "run-cloud-research-snapshot.js"), "utf8");
  assert.doesNotMatch(source, /run-history-mining\.js/, "the runner only names the discover wrapper");
  assert.doesNotMatch(source, /["']look["']/, "the look phase is never invoked by the runner");
});

test("the child outcome line holds only fixed fields: exit status, signal name and spawn error code, never a message", () => {
  const { spawnOutcome } = require("./run-cloud-research-snapshot.js");
  assert.equal(spawnOutcome({ status: 1 }), "exit=1 signal=none spawn=none");
  assert.equal(spawnOutcome({ status: null, signal: "SIGTERM", error: { code: "ETIMEDOUT", message: "spawnSync node ETIMEDOUT /secret/path" } }), "exit=none signal=SIGTERM spawn=ETIMEDOUT");
  assert.equal(spawnOutcome({ status: null, signal: "SIGABRT" }), "exit=none signal=SIGABRT spawn=none");
  assert.equal(spawnOutcome({ status: 9.5, signal: "bad signal!", error: { code: "has space" } }), "exit=none signal=none spawn=none");
  assert.equal(spawnOutcome(undefined), "exit=none signal=none spawn=none");
});
