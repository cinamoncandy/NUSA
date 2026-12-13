const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (file) => fs.readFileSync(path.resolve(__dirname, "../apps/mobile", file), "utf8");
const withoutComments = (source) => source
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "");

test("visual redesign has a distinct NUSA surface and financial hierarchy", () => {
  const design = read("src/designSystem.ts");
  const primitives = read("src/uxPrimitives.tsx");
  assert.match(design, /background: calmPalette\.ground/);
  assert.doesNotMatch(design, /classic:|master:/);
  assert.match(design, /background: palette\.background/);
  assert.match(design, /navSurface: palette\.navSurface/);
  assert.match(design, /chartUp: calmPalette\.text/);
  assert.match(primitives, /metricAccent: \{ position: "absolute", left: 14, right: 14/);
  assert.match(primitives, /borderRadius: 999, borderWidth: 1, gap: 3/);
});

test("Home uses the content-first command center hierarchy without weakening authority", () => {
  const home = read("src/homeView.tsx");
  const decisionSurface = read("src/homeDecisionSurface.ts");

  assert.match(home, /testID="home-master-rail"/);
  assert.match(home, /connectionLabel\(\{ recovering, stale, disconnected, readOnlyError: Boolean\(readOnlyError\)/);
  assert.match(require("fs").readFileSync(require("path").resolve(__dirname, "../apps/mobile/src/connectionLabelModel.ts"), "utf8"), /"ACTIVE" : "OBSERVING"/);
  assert.match(home, /PAPER EQUITY/);
  assert.match(home, /총 손익/);
  assert.match(home, /QUICK ACCESS/);
  assert.match(home, />MARKETS</);
  assert.match(home, />PORTFOLIO</);
  assert.match(home, />LEARN</);
  assert.match(home, /DECISION BASIS/);
  assert.match(home, /HOME_DETAIL_LABELS\.risk/);
  assert.match(require("fs").readFileSync(require("path").resolve(__dirname, "../apps/mobile/src/homeDetailCopy.ts"), "utf8"), /risk: "위험"/);
  assert.match(home, /HOME_DETAIL_LABELS\.result/);
  assert.match(require("fs").readFileSync(require("path").resolve(__dirname, "../apps/mobile/src/homeDetailCopy.ts"), "utf8"), /result: "결과"/);
  assert.match(home, /paddingBottom: 32/);
  assert.match(home, /commandStackTablet: \{ flexDirection: "row"/);
  assert.match(home, /testID="home-now"/);
  assert.match(home, /testID="account-hero-card"/);
  assert.match(home, /testID="ai-card"/);
  assert.match(home, /testID="home-risk-status"/);
  assert.match(home, /testID="home-decision-stage"/);
  assert.match(home, /PUBLIC READ ONLY/);
  assert.match(home, /testID="home-paper-performance"/);
  assert.match(home, /testID="home-paper-learning"/);
  assert.match(home, /PAPER ONLY · LIVE NONE · AI ZERO AUTHORITY/);

  assert.doesNotMatch(home, /<TerrainSignal/);
  assert.doesNotMatch(home, /testID="home-signal-trace"/);
  assert.doesNotMatch(home, /testID="home-market-pulse"/);
  assert.doesNotMatch(home, /testID="home-terminal-grid"/);

  assert.match(decisionSurface, /`PAPER P&L .* · EQUITY \$\{krw\(input\.paperEquity\)\}`/s);
});

test("Markets rows use list rhythm instead of repeated cards", () => {
  const watchlist = read("src/watchlistView.tsx");
  assert.match(watchlist, /marketRow: \{ borderBottomWidth: StyleSheet\.hairlineWidth/);
  assert.match(watchlist, /marketNumbers: \{ minWidth: 116, alignItems: "flex-end"/);
  assert.match(watchlist, /price: \{[^}]*fontVariant: \["tabular-nums"\]/);
  assert.match(watchlist, /change: \{[^}]*fontVariant: \["tabular-nums"\]/);
  assert.match(watchlist, /volumeInline: \{[^}]*fontVariant: \["tabular-nums"\]/);
});

test("Chart prioritizes real candles and removes decorative market context", () => {
  const chart = read("src/chartView.tsx");
  assert.match(chart, /REAL CANDLES/);
  assert.match(chart, /<CandlePlot/);
  assert.match(chart, /label=\{stale \? "STALE" : "READ ONLY"\}/);
  assert.match(chart, /<NusaCard testID="chart-plot-card">[\s\S]*?REAL CANDLES[\s\S]*?<CandlePlot/);
  assert.doesNotMatch(chart, /<TerrainSignal/);
  assert.doesNotMatch(chart, /<MarketHeatmap/);
  assert.doesNotMatch(chart, /signal data:/);
});

test("Bottom navigation uses a restrained active rail with the four-destination route contract", () => {
  const app = fs.readFileSync(path.resolve(__dirname, "../apps/mobile/App.tsx"), "utf8");
  const contract = read("src/navigationContract.ts");
  const nav = read("src/primaryNavigation.tsx");
  assert.match(contract, /PRIMARY_DESTINATIONS = \["Home", "Paper", "Live", "Futures", "More"\]/);
  // AI island look (2026-10-29): the bar is a floating glass pill from the shared palette.
  assert.match(nav, /backgroundColor: aiIslandPalette\.navFrost/, "glass menu 2026-12-08: translucent frost instead of the 92% navGlass");
  assert.match(nav, /backgroundColor: active \? spherePalette\.white/, "구체B: the selected tab is a white pill");
  assert.match(app, /<PrimaryNavigation/);
  assert.doesNotMatch(app, /const tabs = \["Home", "Markets", "Paper", "Portfolio", "AiSignal"\]/);
  assert.doesNotMatch(app, /AiSignal: "AI 판단과 근거"/);
});

test("visual redesign keeps the authority boundary unchanged", () => {
  const app = fs.readFileSync(path.resolve(__dirname, "../apps/mobile/App.tsx"), "utf8");
  const components = read("src/components.tsx");
  assert.match(app, /label="PAPER ONLY"/);
  assert.match(app, /label="LIVE NONE"/);
  assert.match(components, /ZERO AUTHORITY/);
  const quotationRuntime = withoutComments(read("src/upbitPublicQuotationClient.ts"));
  assert.doesNotMatch(quotationRuntime, /Authorization|Access-Key|Secret-Key|JWT/);
});
