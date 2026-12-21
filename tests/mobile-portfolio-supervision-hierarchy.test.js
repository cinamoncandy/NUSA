const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(process.cwd(), "apps/mobile/src/portfolioView.tsx"), "utf8");

test("SUPERVISE keeps the account summary, server positions and Risk summary ahead of accounting and REAL_READ_ONLY", () => {
  const summary = source.indexOf('testID="portfolio-supervisor-summary"');
  const allocation = source.indexOf('testID="portfolio-allocation-rail"', summary);
  const position = source.indexOf('testID="portfolio-server-positions"', summary);
  const risk = source.indexOf('testID="portfolio-server-risk-summary"', summary);
  const accounting = source.indexOf('testID="portfolio-account-breakdown"', summary);
  const readOnly = source.indexOf('testID="portfolio-upbit-read-only"', summary);

  assert.ok(summary >= 0, "PAPER operating summary must remain present");
  assert.ok(allocation > summary, "device-only legacy allocation remains after the operating summary");
  assert.ok(position > allocation, "source-backed PAPER positions follow the device-only allocation section");
  assert.ok(risk > position, "server Risk observation follows positions");
  assert.ok(accounting > risk, "PAPER accounting follows server observations");
  assert.ok(readOnly > accounting, "REAL_READ_ONLY must stay a separate reference after PAPER operating truth");
});

test("SUPERVISE uses server-owned account and Risk values and keeps REAL_READ_ONLY separate", () => {
  assert.equal(source.includes('testID="portfolio-summary"'), false, "redundant legacy PAPER hero must stay removed");
  assert.equal(source.includes("MetricTile"), false, "duplicated legacy metric tiles must stay removed");
  assert.match(source, /testID="portfolio-supervisor-summary"/);
  assert.match(source, /label: "PAPER 자산"/);
  assert.match(source, /label: "현금"/);
  assert.match(source, /label: "실현 손익"/);
  assert.match(source, /label: "미실현 손익"/);
  assert.match(source, /portfolio-server-positions/);
  assert.match(source, /portfolio-server-risk-summary/);
  assert.match(source, /title="PAPER 회계"/);
  assert.match(source, /kicker="회계"/);
  assert.match(source, /기기 PAPER 자본 배분/);
  assert.match(source, /const localAllocation = localModel == null \? null/);
  assert.match(source, /실계좌 잔고는 감독용 기준선이며 PAPER 성과와 절대 합산하지 않습니다\./);
  assert.match(source, /testID="portfolio-upbit-read-only"/);
  assert.match(source, /PAPER ONLY · LIVE NONE · AI ZERO AUTHORITY/);
});
