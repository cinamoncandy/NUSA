const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { upbitPanelCopy, upbitErrorCopy } = require("../dist/apps/mobile/src/upbitPanelModel.js");

const snapshot = { fetchedAt: 1, cash: { available: 0, locked: 0 }, assets: [{}, {}] };
const state = (status, monitorStatus, extra = {}) => ({ status, monitorStatus, snapshot: null, lastSuccessAt: null, error: null, ...extra });

test("every connection state reads in Korean, without its internal code as the title", () => {
  const seen = [state("DISCONNECTED", "OFFLINE"), state("LOADING", "OFFLINE"), state("READY", "CONNECTED", { snapshot }), state("STALE", "STALE", { snapshot }), state("ERROR", "AUTH_ERROR"), state("ERROR", "RELAY_ERROR"), state("ERROR", "OFFLINE")].map(upbitPanelCopy);
  for (const copy of seen) { assert.match(copy.label, /[가-힣]/); assert.doesNotMatch(copy.label + copy.detail, /[A-Za-z]{3,}/); }
  assert.equal(new Set(seen.map((copy) => copy.label)).size, 7);
  assert.equal(seen[2].detail, "읽기 전용 · 원화와 코인 2종 · 30초마다 자동 갱신");
});

test("after a refusal the panel does not promise the refresh that was stopped, also with an old account on screen", () => {
  const copy = upbitPanelCopy(state("STALE", "AUTH_ERROR", { snapshot, error: "HTTP_401" }));
  assert.equal(copy.label, "인증 실패");
  assert.match(copy.detail, /자동 갱신을 멈췄습니다/);
  assert.doesNotMatch(copy.detail, /30초/);
  assert.match(copy.detail, /\n기술 정보: HTTP_401$/);
  assert.equal(upbitErrorCopy("AUTH_ERROR", "PAPER 보안 세션이 유효할 때 자동 연결됩니다."), "PAPER 보안 세션이 유효할 때 자동 연결됩니다.");
});

function account(load) {
  const clock = { now: 1_000_000 }; const exports = {}; let tick = null;
  class FakeDate extends Date { static now() { return clock.now; } }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../dist/apps/mobile/src/upbitReadOnlyAccount.js"), "utf8"), {
    exports, Date: FakeDate, Error, setInterval: (fn) => { tick = fn; return 1; }, clearInterval: () => { tick = null; },
    require: (name) => name === "./mobileApprovedSessionBoundary" ? { mobileApprovedSession: () => ({ credentialProvider: async () => "x" }) }
      : name === "./upbitReadOnlyAccountModel" ? { normalizeUpbitReadOnlySnapshot: (value) => value }
        : name === "./upbitLiveClient" ? { UPBIT_LIVE_BASE_URL: "https://example.com", loadUpbitLiveAccounts: () => load(clock) } : {},
  });
  return { clock, exports, tick: () => tick() };
}

test("a routine refresh does not flash as stale; a hanging one turns stale once the value is older than 90 seconds", async () => {
  let hang = false;
  const { clock, exports, tick } = account(async (c) => (hang ? new Promise(() => {}) : { fetchedAt: c.now }));
  await exports.connectUpbitReadOnlyAccount("x");
  const seen = []; exports.subscribeUpbitReadOnlyState(() => seen.push(exports.getUpbitReadOnlyState().monitorStatus));
  clock.now += 30_000;
  await exports.refreshUpbitReadOnlyAccount();
  assert.ok(seen.length >= 2);
  assert.ok(seen.every((status) => status === "CONNECTED"), seen.join());
  hang = true;
  for (const [step, expected] of [[30_000, "READY"], [30_000, "READY"], [30_000, "READY"], [1, "STALE"]]) { clock.now += step; tick(); assert.equal(exports.getUpbitReadOnlyState().status, expected, `${clock.now}`); }
  assert.equal(exports.getUpbitReadOnlyState().monitorStatus, "STALE");
});

test("a failed refresh keeps the last account and says so", async () => {
  let fail = false;
  const { clock, exports } = account(async (c) => { if (fail) throw new Error("HTTP_503"); return { fetchedAt: c.now }; });
  await exports.connectUpbitReadOnlyAccount("x");
  fail = true; clock.now += 30_000;
  const failed = await exports.refreshUpbitReadOnlyAccount();
  assert.equal(failed.status, "STALE");
  assert.equal(upbitPanelCopy(failed).label, "마지막 값 표시 중");
});

test("states that do not fit together never read as connected (automatic independent review)", () => {
  for (const [status, held] of [["STALE", snapshot], ["ERROR", snapshot], ["ERROR", null], ["STALE", null], ["READY", null]]) {
    const copy = upbitPanelCopy(state(status, "CONNECTED", { snapshot: held, error: "HTTP_500" }));
    assert.equal(copy.label, held ? "마지막 값 표시 중" : "연결 안 됨", `${status} ${held ? "with" : "without"} a value`);
    assert.equal(copy.tone, "warning"); assert.match(copy.detail, held ? /새 값을 받지 못했습니다/ : /서버에 연결하지 못했습니다/);
  }
  assert.equal(upbitPanelCopy(state("READY", "STALE", { snapshot })).label, "마지막 값 표시 중");
});

test("자산 names the real cause of a failed account reading (automatic independent review)", () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, "../apps/mobile", file), "utf8");
  assert.match(read("App.tsx"), /upbitMonitorStatus=\{upbitState\.monitorStatus\}/);
  assert.match(read("src/portfolioView.tsx"), /upbitErrorCopy\(upbitMonitorStatus, upbitError\)/);
  assert.match(upbitErrorCopy("AUTH_ERROR", "HTTP_401"), /받아들이지 않아.*설정에서/, "it is shown on 자산 too, where nothing to connect stands above it");
});
