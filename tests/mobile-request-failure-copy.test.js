"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const load = (name) => require(path.join(__dirname, "..", "dist/apps/mobile/src", `${name}.js`));
const session = load("paperConnectionSession"), copy = load("serverErrorCopy");
const BASE = "https://nusa.example.test";
const clients = [["marketStructureClient", "loadMarketStructure"], ["alphaLabStatusClient", "loadAlphaLabStatus"], ["evolutionLearningSupervisorClient", "loadEvolutionLearningSupervisor"]];

test("시장 구조, Lab and system learning say every failure in Korean, without English from the phone or the code", async () => {
  session.setConfiguredPaperEndpoint(BASE);
  for (const [file, name] of clients) {
    const run = async (request, extra = {}) => {
      session.setConfiguredPaperEndpoint(BASE); session.markPaperConnectionVerified(BASE);
      const r = await load(file)[name]({ baseUrl: BASE, credentialProvider: async () => "token", request, ...extra });
      assert.notEqual(r.status, "READY"); assert.match(r.reason, /[가-힣]/, `${name}: ${r.reason}`); assert.doesNotMatch(r.reason, /[A-Za-z]{5,}/, `${name}: ${r.reason}`);
      return r.reason;
    };
    assert.match(await run(async () => { throw new TypeError("Network request failed"); }), /서버에 연결하지 못했습니다/);
    assert.match(await run(() => new Promise(() => {}), { timeoutMs: 5 }), /제시간에 답하지 않았습니다/);
    assert.match(await run(async () => ({ ok: true, status: 200, redirected: true, url: "", json: async () => ({}) })), /다른 주소로 답해서/);
    await run(async () => ({ ok: true, status: 200, url: "", json: async () => { throw new SyntaxError("JSON Parse error: Unexpected token"); } }));
    await run(async () => ({ ok: true, status: 200, url: "", json: async () => ({}) }));
    for (const status of [404, 500, 503]) await run(async () => ({ ok: false, status, url: "", json: async () => ({}) }));
    await run(async () => ({}), { credentialProvider: async () => null });
    await run(async () => ({}), { timeoutMs: 0 });
    await run(async () => ({}), { baseUrl: "https://other.example.test" });
  }
});

test("an answer that arrives after the session or the server changed is thrown away", async () => {
  for (const [file, name] of clients) for (const change of ["token", "endpoint"]) {
    session.setConfiguredPaperEndpoint(BASE); session.markPaperConnectionVerified(BASE);
    let token = "first";
    const r = await load(file)[name]({ baseUrl: BASE, credentialProvider: async () => token, request: async () => ({ ok: true, status: 200, url: "", json: async () => { if (change === "token") token = "second"; else session.clearConfiguredPaperEndpoint(); return {}; } }) });
    assert.equal(r.status, "UNAVAILABLE"); assert.equal(r.reason, "요청 중 서버 연결이나 보안 세션이 바뀌었습니다.", `${name} ${change}`);
  }
});

test("settings errors are Korean; an unknown technical text stays on its own line", () => {
  const { normalizeInvestmentPercent } = load("settings");
  assert.throws(() => normalizeInvestmentPercent(140), (e) => copy.settingsErrorCopy(e.message) === "투자 비율은 0부터 100 사이의 숫자로 넣어 주세요.");
  assert.match(copy.settingsErrorCopy("paperEndpoint must use HTTPS unless loopback-only"), /https:\/\/로 시작/);
  assert.equal(copy.settingsErrorCopy("이미 한국어"), "이미 한국어");
  assert.match(copy.settingsErrorCopy("keystore locked"), /^설정을 처리하지 못했습니다[^\n]*\n기술 정보: keystore locked$/);
  const view = fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src/settingsView.tsx"), "utf8");
  assert.doesNotMatch(view, /detail=\{error\}/);
});
