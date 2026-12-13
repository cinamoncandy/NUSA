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

test("menu upgrade: lit selected cell, lit top edge, 11 px labels, 56 px cells", () => {
  const nav = read("apps/mobile/src/primaryNavigation.tsx");
  assert.match(nav, /borderTopColor: aiIslandPalette\.navEdge/);
  assert.match(nav, /minHeight: 56/);
  assert.match(nav, /fontSize: readableFont\(11\)/);
});

test("app icon (구체B): soft lime spot, dot sphere and one lime landing point, no orbit ring, and every icon file is still well-formed", () => {
  const gen = read("scripts/generate-lattice-icon.js");
  assert.match(gen, /function glowPath/);
  assert.match(gen, /one lime landing point/);
  assert.doesNotMatch(gen, /orbit\b.*ellipse|ellipse\(c\.x, c\.y, R \* 1\.42/, "no orbit ring around the ball");
  const res = "apps/mobile/android/app/src/main/res";
  for (const f of ["drawable/ic_nusa_logo_foreground.xml", "drawable/ic_nusa_splash.xml", "drawable/ic_nusa_logo.xml", "mipmap-anydpi-v24/ic_launcher.xml", "mipmap-anydpi-v24/ic_launcher_round.xml"]) {
    const x = read(`${res}/${f}`);
    assert.match(x, /android:type="radial"/, `${f} carries the soft glow`);
    assert.equal((x.match(/<vector/g) || []).length, 1);
    assert.ok(x.trimEnd().endsWith("</vector>"));
  }
  assert.doesNotMatch(read(`${res}/drawable/ic_nusa_notification.xml`), /radial/, "the notification icon stays monochrome");
  assert.doesNotMatch(read(`${res}/drawable/ic_nusa_logo_monochrome.xml`), /radial/);
});

test("glass menu (option B): translucent bar pulled up over the end of the screen, with a real blur layer behind its tint", () => {
  const nav = read("apps/mobile/src/primaryNavigation.tsx");
  assert.match(nav, /export const NAV_OVERLAP = 30;/);
  assert.match(nav, /marginTop: -NAV_OVERLAP, zIndex: 2/);
  assert.doesNotMatch(nav, /frame: \{[^}]*backgroundColor/, "the frame no longer paints an opaque ground");
  assert.match(nav, /overflow: "hidden"/, "the blur is clipped to the rounded bar");
  assert.match(nav, /<GlassBlur \/>\n\s*<GlassEdge radius=\{NAV_RADIUS\} \/>\n\s*<View accessibilityRole="tablist"/, "the blur sits behind the tabs");
  const ds = read("apps/mobile/src/designSystem.ts");
  const m = /navFrost: "rgba\(\d+,\d+,\d+,([0-9.]+)\)"/.exec(ds);
  assert.ok(m && Number(m[1]) >= 0.4 && Number(m[1]) <= 0.8, "translucent but still readable");
  const blur = read("apps/mobile/src/glassBlur.tsx");
  assert.match(blur, /GLASS_BLUR_RADIUS = 16/);
  assert.match(blur, /pointerEvents="none"/, "the blur never takes touches");
  assert.ok(16 <= 25, "Android blur radius limit");
  const pkg = JSON.parse(read("apps/mobile/package.json"));
  assert.equal(pkg.dependencies["@react-native-community/blur"], "4.4.1", "pinned exactly, owner approved the new native dependency 2026-12-08");
});
