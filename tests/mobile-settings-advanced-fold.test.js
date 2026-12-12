const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.resolve(__dirname, "..", "apps/mobile/src/settingsView.tsx"), "utf8").replace(/\r\n/g, "\n");

test("the rarely needed settings groups start folded behind one button; the everyday groups stay open", () => {
  assert.match(source, /const \[advancedOpen, setAdvancedOpen\] = useState\(false\)/);
  const toggle = source.indexOf('testID="settings-advanced-toggle"');
  const open = source.indexOf("{advancedOpen ? <>");
  const close = source.indexOf("</> : null}", open);
  assert.ok(toggle > 0 && open > toggle && close > open, "toggle, then the folded block");
  const folded = source.slice(open, close);
  for (const id of ["settings-usage-telemetry", "settings-safety", "settings-mode", "settings-operator-users"]) {
    assert.ok(folded.includes(`testID="${id}"`), `${id} is inside the fold`);
  }
  const before = source.slice(0, toggle);
  for (const id of ["settings-local-paper", "settings-paper-connection", "settings-capital-allocation"]) {
    assert.ok(before.includes(`testID="${id}"`), `${id} stays above the fold`);
  }
});

test("the fold is a real button with an expanded state and a Korean label, and the safety words stay in the screen", () => {
  assert.match(source, /accessibilityRole="button"\s+accessibilityState=\{\{ expanded: advancedOpen \}\}/);
  assert.match(source, /고급 설정 펼치기/);
  assert.match(source, /고급 설정 접기/);
  assert.match(source, /label="PAPER 전용"/);
  assert.match(source, /LIVE 주문/);
});
