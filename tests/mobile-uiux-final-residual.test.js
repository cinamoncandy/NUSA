const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("Home preserves the canonical Intelligence OS safety-first actions without restoring the legacy supervisor CTA", () => {
  const home = read("apps/mobile/src/homeView.tsx");
  const decisionSurface = read("apps/mobile/src/homeDecisionSurface.ts");

  assert.match(home, /testID="home-screen"/);
  assert.match(home, /testID="home-master-rail"/);
  assert.match(home, /testID="home-now"/);
  assert.match(home, /testID="account-hero-card"/);
  assert.match(home, /testID="ai-card"/);
  assert.match(home, /testID="home-risk-status"/);
  assert.match(home, /testID="home-decision-stage"/);
  assert.match(home, /testID="home-paper-performance"/);
  assert.match(home, /testID="home-paper-learning"/);
  assert.match(home, /PAPER ONLY · LIVE NONE · AI ZERO AUTHORITY/);

  assert.doesNotMatch(home, /testID="home-supervisor-primary-action"/);
  assert.doesNotMatch(home, /testID="home-next-action"/);
  assert.doesNotMatch(home, /testID="home-next-action-button"/);

  assert.match(home, /testID="home-operational-notice"/);
  assert.match(home, /onPress=\{onGoSettings\}/);
  assert.doesNotMatch(home, /onAction=\{onGoSettings\}/);
  assert.doesNotMatch(home, /<OperationalNotice/);
  assert.match(home, /onNavigate\("Paper"\)/);
  assert.match(home, /onNavigate\("More"\)/);
  assert.match(home, /onOpenPaperLearning/);
  assert.doesNotMatch(home, /onNavigate\("Portfolio"\)/);
  assert.doesNotMatch(home, /onNavigate\("AiSignal"\)/);
  assert.doesNotMatch(home, /onNavigate\("Markets"\)/);

  // Keep the canonical fail-closed decision model available for runtime truth and downstream users,
  // but the approved HOME presentation must not reconstruct the retired supervisor deck.
  assert.match(decisionSurface, /"CONNECT PAPER"/);
  assert.match(decisionSurface, /"RECOVER"/);
  assert.match(decisionSurface, /"SUPERVISE PAPER"/);
  assert.match(decisionSurface, /"OPEN SIGNAL"/);
  assert.match(decisionSurface, /"OPEN MARKET"/);
  assert.match(decisionSurface, /const primaryAction: HomeDecisionPrimaryAction/);
});

test("AI separates uncalibrated raw probability from trusted calibrated confidence", () => {
  const app = read("apps/mobile/App.tsx");
  assert.match(app, /const ai = snapshot\?\.ai \?\? null/);
  assert.match(app, /<HomeView snapshot=\{snapshot\}/);
  assert.doesNotMatch(app, /<AiView/);
  assert.match(app, /const ai = snapshot\?\.ai \?\? null/);
  assert.doesNotMatch(app, /<AiView ai=\{ai\} error=\{readOnlyError\}/);
});

test("Residual polish preserves read-only and zero-authority product boundaries", () => {
  const app = read("apps/mobile/App.tsx");
  assert.match(app, /<PaperShadowMonitorView paper=\{paperLearningState\}/s);
  assert.match(app, /<HomeView snapshot=\{snapshot\}/s);
  assert.doesNotMatch(app, /<TradingView[^>]*onSubmit=/s);
});
