const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

test("HOME uses one canonical Intelligence OS authority rail under the shared NUSA bar", () => {
  const app = read("apps/mobile/App.tsx");
  const home = read("apps/mobile/src/homeView.tsx");
  const os = read("apps/mobile/src/intelligenceOs.tsx");

  // Owner 2026-12-28: every tab has the same top, so the NUSA bar is no longer left out on HOME.
  assert.doesNotMatch(app, /homeShellActive/);
  assert.match(app, /\n    <View style=\{\[styles\.header, /);
  assert.ok(app.indexOf("<View style={[styles.header, ") < app.indexOf("<SafetyLine "), "the bar, then the safety line");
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
  assert.match(navigation, /backgroundColor: active \? spherePalette\.white : "transparent", borderColor: "transparent"/, "구체B (doc §8): the selected tab is a white pill (still no neon)");
  assert.match(navigation, /color: active \? spherePalette\.ink : ui\.color\.textMuted/);
  assert.match(navigation, /navigation/);
});
