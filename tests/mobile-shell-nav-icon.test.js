"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const read = (f) => fs.readFileSync(`${f}`, "utf8").replace(/\r\n/g, "\n");

test("기록 and 실거래 sit on the same backdrop as the other tabs (owner screenshot 2026-12-08)", () => {
  for (const f of ["recordsView.tsx", "safetyView.tsx"]) {
    const src = read(`apps/mobile/src/${f}`);
    assert.match(src, /<AiBackdropFrame><ScrollView style=\{styles\.screen\}/, `${f} is wrapped`);
    assert.match(src, /<\/ScrollView><\/AiBackdropFrame>/);
    assert.match(src, /screen: \{ flex: 1, backgroundColor: "transparent" \}/, `${f} no longer paints an opaque ground over the backdrop`);
  }
  assert.match(read("apps/mobile/src/aiKit.tsx"), /export function AiBackdropFrame/);
});

test("menu bar (구체B): one hairline, 11 px labels, 56 px cells", () => {
  const nav = read("apps/mobile/src/primaryNavigation.tsx");
  assert.match(nav, /borderColor: spherePalette\.navLine/);
  assert.match(nav, /minHeight: 56/);
  assert.match(nav, /fontSize: readableFont\(11\)/);
});

test("app icon (구체B + 분 눈금, owner pick 2026-12-21): shaded dot sphere, a 60 tick minute dial with the current minute and its trail in lime, no orbit ring, and every icon file is still well-formed", () => {
  const gen = read("scripts/nusa-icon-mark.js");
  assert.match(gen, /60 tick minute dial/);
  assert.match(gen, /HOT_MINUTE/);
  assert.doesNotMatch(gen, /orbit\b.*ellipse|ellipse\(c\.x, c\.y, R \* 1\.42/, "no orbit ring around the ball");
  assert.match(read("scripts/generate-lattice-icon.js"), /require\("\.\/nusa-icon-mark"\)/);
  const res = "apps/mobile/android/app/src/main/res";
  for (const f of ["drawable/ic_nusa_logo_foreground.xml", "drawable/ic_nusa_splash.xml", "drawable/ic_nusa_logo.xml", "mipmap-anydpi-v24/ic_launcher.xml", "mipmap-anydpi-v24/ic_launcher_round.xml"]) {
    const x = read(`${res}/${f}`);
    assert.match(x, /strokeColor="#FFC4F54A"/, `${f} draws the current minute tick in lime`);
    assert.doesNotMatch(x, /android:type="radial"/, `${f} has no glow outside the rim`);
    assert.equal((x.match(/<vector/g) || []).length, 1);
    assert.ok(x.trimEnd().endsWith("</vector>"));
  }
  assert.doesNotMatch(read(`${res}/drawable/ic_nusa_notification.xml`), /radial/, "the notification icon stays monochrome");
  assert.doesNotMatch(read(`${res}/drawable/ic_nusa_logo_monochrome.xml`), /radial/);
});

test("menu bar (구체B, owner 2026-12-13): a nearly opaque dark bar, no blur layer, no overlap over the screen above", () => {
  const nav = read("apps/mobile/src/primaryNavigation.tsx");
  assert.match(nav, /export const NAV_OVERLAP = 0;/);
  assert.doesNotMatch(nav, /GlassBlur|GlassEdge|navFrost/);
  assert.match(nav, /backgroundColor: spherePalette\.navBar/);
  const ds = read("apps/mobile/src/designSystem.ts");
  const m = /navBar: "rgba\(\d+,\d+,\d+,([0-9.]+)\)"/.exec(ds);
  assert.ok(m && Number(m[1]) >= 0.9, "nearly opaque, no see-through");
});
