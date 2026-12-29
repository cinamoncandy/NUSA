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

test("source pin: the panel takes no touch of its own (a scroll that starts on it passes through), and its caveats come from the shared model", () => {
  const panel = read("apps/mobile/src/marketStructurePanel.tsx");
  assert.doesNotMatch(panel, /Pressable|TouchableOpacity|TouchableWithoutFeedback|PanResponder|onPress|onTouch|onResponder|GestureDetector|onStartShouldSetResponder/, "no touch handler on the panel");
  assert.doesNotMatch(panel, /ScrollView|FlatList/, "the panel does not nest a scroller; the screen's own ScrollView owns the scroll");
  assert.match(panel, /<Canvas [^>]*pointerEvents="none"/);
  const glass = read("apps/mobile/src/aiKit.tsx");
  const glassPanel = glass.slice(glass.indexOf("export function GlassPanel"), glass.indexOf("export function GlassPanel") + 600);
  assert.doesNotMatch(glassPanel, /Pressable|onPress|onTouch|Responder/, "the card the panel sits in is a plain View");
  assert.match(panel, /marketStructureNotes\(state\)/);
  assert.match(panel, /marketStructureAccessibilityLabel\(state, chart\)/);
  assert.match(panel, /marketStructureAxisText\(chart, state\)/);
  assert.match(panel, /marketStructureEmptyTopText\(state\)/);
  assert.doesNotMatch(panel, /아직 거래가 기록된 종목이 없어요/, "the empty-list sentence lives in the model, where partial and real zero are told apart");
  assert.doesNotMatch(panel, /오른쪽 끝이 지금/, "the axis sentence lives in the model");
});

test("source pin: the now marker needs both coordinates and never falls back to the baseline or an older minute", () => {
  const panel = read("apps/mobile/src/marketStructurePanel.tsx");
  assert.match(panel, /chart\.nowX == null \|\| chart\.nowY == null \? null : <Circle/);
  assert.match(panel, /cy=\{chart\.nowY\}/);
  assert.doesNotMatch(panel, /\?\? chart\.baselineY/);
});

test("source pin: top list digits are never cut off by an ellipsis at a large font scale", () => {
  const panel = read("apps/mobile/src/marketStructurePanel.tsx");
  assert.match(panel, /value: \{[^}]*flexShrink: 0/);
  assert.match(panel, /barTrack: \{ flex: 1/);
});

test("source pin: the panel shows the four overview cells only through marketStructureOverviewCells and reads them into the screen reader label", () => {
  const src = require("node:fs").readFileSync("apps/mobile/src/marketStructurePanel.tsx", "utf8").replace(/\r\n/g, "\n");
  assert.match(src, /const cells = marketStructureOverviewCells\(state\)/);
  assert.match(src, /cells == null \? null : <View style=\{styles\.cells\} testID="market-structure-cells">/);
  assert.match(src, /cells\.map\(\(c\) => `\$\{c\.label\} \$\{c\.value\}`\)/);
});
