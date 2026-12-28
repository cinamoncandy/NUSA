"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "apps", "mobile", "src", "portfolioView.tsx"), "utf8");

test("Portfolio is framed as NUSA operating supervision, not a personal trading wallet", () => {
  assert.match(source, /testID="portfolio-authority-rail"/);
  assert.match(source, /detail="PAPER 서버 관측 · 읽기 전용 · LIVE 없음"/);
  assert.match(source, /eyebrow="포트폴리오"/);
  assert.match(source, /title="모의투자 자산과 결과"/);
  assert.match(source, /badge="모의투자"/);
  assert.match(source, /testID="portfolio-supervisor-summary"/);
  assert.doesNotMatch(source, /eyebrow="MY ISLAND"/);
});

test("Portfolio keeps server PAPER projections and REAL_READ_ONLY reference separate", () => {
  assert.match(source, /testID="portfolio-account-breakdown"/);
  assert.match(source, /서버 제공 실현 손익/);
  assert.match(source, /portfolio-server-positions/);
  assert.match(source, /portfolio-server-risk-summary/);
  assert.match(source, /testID="portfolio-upbit-read-only"/);
  assert.match(source, /실계좌 · 읽기 전용/);
  assert.match(source, /실계좌 잔고는 감독용 기준선이며 PAPER 성과와 절대 합산하지 않습니다/);
});

test("Portfolio surfaces supervision facts and learning evidence without inventing authority", () => {
  assert.match(source, /label: "실현 손익"/);
  assert.match(source, /label="노출 · 현재 낙폭 · 최대 낙폭 · 당일 손실" value="알 수 없음"/);
  assert.match(source, /알 수 없음/);
  assert.match(source, /label="미체결 주문"/);
  assert.match(source, /학습 \/ 평가 근거 보기/);
  assert.match(source, /PAPER ONLY · LIVE NONE · AI ZERO AUTHORITY/);
  assert.doesNotMatch(source, /LIVE ENABLED|LIVE ACTIVE|실거래 주문 실행/);
});
