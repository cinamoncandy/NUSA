const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

test("HOME uses one canonical Intelligence OS authority rail instead of the legacy global shell header", () => {
  const app = read("apps/mobile/App.tsx");
  const home = read("apps/mobile/src/homeView.tsx");
  const os = read("apps/mobile/src/intelligenceOs.tsx");

  assert.match(app, /const homeShellActive = utilityView === null && detailSurface === null && activeTab === "Home"/);
  assert.match(app, /\{!homeShellActive \? <View style=\{\[styles\.header/);
  assert.match(home, /testID="home-status-rail"/);
  assert.match(home, /testID="home-master-rail"/);
  assert.match(home, /PAPER ONLY/);
  assert.match(home, /LIVE NONE/);
  assert.match(home, /AI ZERO/);
  assert.match(os, /모의투자 전용/);
  assert.match(os, /authorityStatusText/);
});

test("bottom navigation is restrained and does not restore the legacy neon pill shell", () => {
  const app = read("apps/mobile/App.tsx");
  const navigation = read("apps/mobile/src/primaryNavigation.tsx");

  assert.doesNotMatch(app, /backgroundColor: active \? appTheme\.colors\.neonGlow/);
  assert.doesNotMatch(app, /borderColor: active \? appTheme\.colors\.neonBlue/);
  assert.doesNotMatch(app, /shadowColor: active \? appTheme\.colors\.neonBlue/);
  assert.doesNotMatch(app, /color: active \? appTheme\.colors\.neonTeal/);
  assert.match(navigation, /backgroundColor: active \? aiIslandPalette\.navActive : "transparent", borderColor: active \? aiIslandPalette\.navEdge : "transparent"/, "menu upgrade 2026-12-08: the selected cell is a lit ice cell with a lit edge (still no neon)");
  assert.match(navigation, /backgroundColor: active \? latticePalette\.ice : ui\.color\.border/);
  assert.match(navigation, /color: active \? ui\.color\.text : ui\.color\.textMuted/);
  assert.match(navigation, /navigation/);
});
