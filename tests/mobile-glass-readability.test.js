"use strict";
// NUSA_UIUX_RULES R-C1/R-C3: text on glass stays readable. The liquid-glass light must never sit behind a panel label.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ds = require("../dist/apps/mobile/src/designSystem.js");
const kit = fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src/aiKit.tsx"), "utf8").replace(/\r\n/g, "\n");

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const alphaOf = (rgba) => Number(/rgba\([^)]*,\s*([0-9.]+)\)/.exec(rgba)[1]);
const lum = (c) => { const a = c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2]; };
const contrast = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const over = (bg, a) => bg.map((v) => v * (1 - a) + 255 * a);

test("small labels and secondary text keep at least 4.5:1 where the glass is lightest behind them", () => {
  const p = ds.aiIslandPalette;
  // Behind a label (top left): the lit end of the glass body plus the light streak. The specular catch is not there (next test).
  const a = 1 - (1 - alphaOf(p.glassBodyLit)) * (1 - alphaOf(p.glassStreak));
  const bg = over(rgb(p.ground), a);
  for (const [name, colour] of [["panel label", p.label], ["secondary text", ds.calmPalette.muted], ["body text", ds.calmPalette.text], ["attention", ds.calmPalette.attention]]) {
    const ratio = contrast(rgb(colour), bg);
    assert.ok(ratio >= 4.5, `${name} ${colour} is ${ratio.toFixed(2)}:1 on lit glass`);
  }
});

test("liquid glass is gone: the shared edge has no specular catch to keep clear of the labels", () => {
  assert.doesNotMatch(kit.slice(kit.indexOf("export function GlassEdge"), kit.indexOf("export function PanelLabel")), /glassSpecular|GLASS_SPECULAR/);
});
