"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const read = (f) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");

test("source pin: the market structure panel reads only the authenticated client once a minute, draws unknown as a gap, and invents nothing", () => {
  const panel = read("apps/mobile/src/marketStructurePanel.tsx");
  assert.match(panel, /loadMarketStructure\(\{ baseUrl, credentialProvider: credentialProvider \?\? NO_CREDENTIAL \}\)/);
  assert.match(panel, /const REFRESH_MS = 60_000;/);
  assert.doesNotMatch(panel, /fetch\(|Math\.random\(|setInterval/, "the client is the only network path; the refresh is a cleaned-up timeout chain");
  assert.match(panel, /clearTimeout\(timer\)/);
  assert.match(panel, /result\.status === "NOT_CONFIGURED"\) return null/, "not connected: the panel stays out of the way");
  assert.match(panel, /state\.kind === "UNKNOWN"/);
  assert.match(panel, /추정/, "an estimate is labelled as one");
  assert.match(panel, /pointerEvents="none"/, "the chart never captures a scroll");
  assert.doesNotMatch(panel, /#[0-9A-Fa-f]{6}\b/, "design tokens only");
});

test("source pin: 지금 shows the panel only with a server address and not while blocked, and App passes the same address and session as Alpha Lab", () => {
  const now = read("apps/mobile/src/nowView.tsx");
  assert.match(now, /blocked \|\| marketStructureBaseUrl == null \|\| marketStructureBaseUrl === "" \? null : <MarketStructurePanel/);
  const app = read("apps/mobile/App.tsx");
  assert.match(app, /marketStructureBaseUrl=\{getConfiguredPaperEndpoint\(\) \?\? ""\} marketStructureCredentialProvider=\{credentialSession\.credentialProvider\}/);
});

test("source pin: the panel shows the signal line from the model only, with the testID, and never the word 기회", () => {
  const panel = read("apps/mobile/src/marketStructurePanel.tsx");
  assert.match(panel, /signalCandidatesLine\(state\.signals\)/);
  assert.match(panel, /testID="market-structure-signals"/);
  assert.doesNotMatch(panel, /기회|비용을 넘/);
});
