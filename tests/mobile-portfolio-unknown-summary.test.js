const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const portfolio = fs.readFileSync("apps/mobile/src/portfolioView.tsx", "utf8");
const os = fs.readFileSync("apps/mobile/src/intelligenceOs.tsx", "utf8");

test("an unknown PAPER summary is one notice, not four repeated unknown tiles", () => {
  assert.match(portfolio, /const summaryUnknown = account == null && localModel === null;/);
  assert.match(portfolio, /summaryUnknown \? <StateNotice title=\{serverFailure\?\.title \?\? "자산과 손익 알 수 없음"\}/, "one notice; it says why when the server snapshot could not be read");
  assert.match(portfolio, /: <MetricStrip testID="portfolio-supervisor-summary"/);
});

test("the authority rail and state notices let the glass backdrop show through", () => {
  const rail = os.match(/styles\.authorityRail, \{[^}]*\}/)[0];
  const notice = os.match(/styles\.notice, \{[^}]*\}/)[0];
  assert.match(rail, /backgroundColor: "transparent"/);
  assert.match(notice, /backgroundColor: "transparent"/);
});
