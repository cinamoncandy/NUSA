#!/usr/bin/env node
"use strict";
/**
 * Writes the Android vector icons for the NUSA sphere-B mark (구체B, owner 2026-12-12, who named the design "구체B"): a calm dot sphere with a thin
 * white rim, the letter N lit in white dots and one lime landing point (a market tick touching down), on near-black.
 * No orbit rings, no glow outside the ball, no trails, no rings around the point (the 궤도 version looked like a game). Dots are the same evenly spread
 * Fibonacci points as the in-app sphere. Monochrome and notification versions use white only.
 * Usage: node scripts/generate-lattice-icon.js  (rewrites the drawables listed below; minSdk 24 uses these vectors, not the PNGs).
 */
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");

const RES = join(__dirname, "..", "apps", "mobile", "android", "app", "src", "main", "res");
const COMMENT = "NUSA sphere-B mark (구체B, 2026-12-12): a dot sphere with a thin white rim, the letter N lit in white dots and one lime (#C4F54A) landing point, on near-black";
const f = (n) => n.toFixed(2);
const D = Math.PI / 180;

const LIME = "C4F54A";
const ellipse = (cx, cy, rx, ry, rot) => {
  const r = rot * D, dx = rx * Math.cos(r), dy = rx * Math.sin(r);
  return `M${f(cx - dx)},${f(cy - dy)} A${f(rx)},${f(ry)} ${f(rot)} 1,0 ${f(cx + dx)},${f(cy + dy)} A${f(rx)},${f(ry)} ${f(rot)} 1,0 ${f(cx - dx)},${f(cy - dy)}`;
};
const circle = (x, y, r) => `M${f(x - r)},${f(y)} a${f(r)},${f(r)} 0 1,0 ${f(2 * r)},0 a${f(r)},${f(r)} 0 1,0 ${f(-2 * r)},0z`;
const hexA = (a) => Math.round(a * 255).toString(16).padStart(2, "0").toUpperCase();

/** Dot sphere points that face the viewer (Fibonacci lattice, seen straight on), as unit-disc coordinates. */
function frontDots(n) {
  const out = [], g = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i += 1) {
    const y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), th = g * i;
    const z = Math.sin(th) * r;
    if (z > 0.05) out.push({ x: Math.cos(th) * r, y, z });
  }
  return out;
}
/** The letter N in unit-disc coordinates: two stems and a diagonal. */
const inN = (x, y) => (Math.abs(x + 0.4) < 0.14 && Math.abs(y) < 0.66) || (Math.abs(x - 0.4) < 0.14 && Math.abs(y) < 0.66) || (Math.abs(y + x * 1.6) < 0.2 && Math.abs(x) < 0.45 && Math.abs(y) < 0.66);
/** The sphere-B mark with the N lit in white dots, in a square of side s at (ox, oy). `simple` is the 24 dp notification version: rim and a plain N stroke. */
function mark(ox, oy, s, weight, simple = false) {
  const c = { x: ox + s / 2, y: oy + s / 2 }, R = s * (simple ? 0.42 : 0.42);
  const land = { x: c.x + R * 0.74, y: c.y - R * 0.74 };
  const back = simple ? [] : frontDots(520).filter((d) => !inN(d.x, d.y)).map((d) => ({ x: c.x + d.x * R * 0.96, y: c.y - d.y * R * 0.96, r: s * (0.0045 + 0.004 * d.z) * weight, z: d.z }));
  const letter = [];
  if (!simple) for (let gx = -0.6; gx <= 0.6; gx += 0.085) for (let gy = -0.68; gy <= 0.68; gy += 0.085) if (inN(gx, gy)) letter.push({ x: c.x + gx * R * 0.96, y: c.y - gy * R * 0.96, r: s * 0.0125 * weight });
  const buckets = [0.3, 0.55].map((alpha, i) => ({ alpha, d: back.filter((d) => (i === 0 ? d.z < 0.5 : d.z >= 0.5)).map((d) => circle(d.x, d.y, d.r)).join(" ") }));
  const nStroke = `M${f(c.x - R * 0.42)},${f(c.y + R * 0.5)} L${f(c.x - R * 0.42)},${f(c.y - R * 0.5)} L${f(c.x + R * 0.42)},${f(c.y + R * 0.5)} L${f(c.x + R * 0.42)},${f(c.y - R * 0.5)}`;
  return {
    glow: simple ? null : { x: land.x, y: land.y, r: R * 0.32 },
    outline: { d: circle(c.x, c.y, R), w: s * (simple ? 0.07 : 0.032) * weight },
    buckets, letter: { d: letter.map((d) => circle(d.x, d.y, d.r)).join(" ") }, nStroke: { d: nStroke, w: s * 0.09 },
    land, dot: { r: s * (simple ? 0.08 : 0.044) },
  };
}
const sq = (x, y, a) => `M${f(x - a / 2)},${f(y - a / 2)}h${f(a)}v${f(a)}h${f(-a)}z`;
function glowPath(g) {
  if (g == null) return "";
  // A soft lime spot under the landing point, inside the ball (no bloom outside the rim).
  return `    <path android:pathData="${circle(g.x, g.y, g.r)}">
        <aapt:attr name="android:fillColor">
            <gradient android:type="radial" android:centerX="${f(g.x)}" android:centerY="${f(g.y)}" android:gradientRadius="${f(g.r)}">
                <item android:offset="0" android:color="#47C4F54A" />
                <item android:offset="0.6" android:color="#14C4F54A" />
                <item android:offset="1" android:color="#00C4F54A" />
            </gradient>
        </aapt:attr>
    </path>
`;
}
const strokePath = (d, w, colour) => `    <path android:strokeColor="${colour}" android:strokeWidth="${f(w)}" android:strokeLineCap="round" android:strokeLineJoin="round" android:fillColor="#00000000" android:pathData="${d}" />`;
function colourPaths(m) {
  const out = [];
  for (const b of m.buckets) if (b.d) out.push(`    <path android:fillColor="#${hexA(b.alpha)}E1EBD7" android:pathData="${b.d}" />`);
  out.push(`    <path android:fillColor="#FFF4F4F2" android:pathData="${m.letter.d}" />`);
  out.push(strokePath(m.outline.d, m.outline.w, "#FFF4F4F2"));
  out.push(`    <path android:fillColor="#FF${LIME}" android:pathData="${circle(m.land.x, m.land.y, m.dot.r)}" />`);
  return glowPath(m.glow) + out.join("\n");
}
const monoPaths = (m) => [
  ...m.buckets.filter((b) => b.d).map((b) => `    <path android:fillColor="#FFFFFFFF" android:fillAlpha="${b.alpha}" android:pathData="${b.d}" />`),
  ...(m.letter.d ? [`    <path android:fillColor="#FFFFFFFF" android:pathData="${m.letter.d}" />`] : [strokePath(m.nStroke.d, m.nStroke.w, "#FFFFFFFF")]),
  strokePath(m.outline.d, m.outline.w, "#FFFFFFFF"),
  `    <path android:fillColor="#FFFFFFFF" android:pathData="${circle(m.land.x, m.land.y, m.dot.r)}" />`,
].join("\n");
const vector = (size, view, body, aapt) => `<vector xmlns:android="http://schemas.android.com/apk/res/android"${aapt ? '\n    xmlns:aapt="http://schemas.android.com/aapt"' : ""}
    android:width="${size}dp"
    android:height="${size}dp"
    android:viewportWidth="${view}"
    android:viewportHeight="${view}">
${body}
</vector>
`;
const SQUARE = '    <path android:fillColor="#0B0C0E" android:pathData="M18,10h72a8,8 0,0 1,8 8v72a8,8 0,0 1,-8 8h-72a8,8 0,0 1,-8 -8v-72a8,8 0,0 1,8 -8z" />';
const ROUND = '    <path android:fillColor="#0B0C0E" android:pathData="M54,10 a44,44 0 1,0 0.01,0z" />';

// Adaptive foreground and splash: the sphere inside the 66 dp safe zone. Full icons: inside the rounded square or circle.
const safe = mark(21, 21, 66, 1.0);
const full = mark(18, 18, 72, 1.0);
const round = mark(22, 22, 64, 1.0);
const out = {
  "drawable/ic_nusa_logo_foreground.xml": vector(108, 108, `    <!-- ${COMMENT} -->\n${colourPaths(safe)}`, true),
  "drawable/ic_nusa_splash.xml": vector(108, 108, `    <!-- ${COMMENT} -->\n${colourPaths(safe)}`, true),
  "drawable/ic_nusa_logo.xml": vector(108, 108, `    <!-- ${COMMENT} -->\n${SQUARE}\n${colourPaths(full)}`, true),
  "mipmap-anydpi-v24/ic_launcher.xml": vector(108, 108, `    <!-- ${COMMENT} -->\n${SQUARE}\n${colourPaths(full)}`, true),
  "mipmap-anydpi-v24/ic_launcher_round.xml": vector(108, 108, `    <!-- ${COMMENT} -->\n${ROUND}\n${colourPaths(round)}`, true),
  "drawable/ic_nusa_logo_monochrome.xml": vector(108, 108, `    <!-- ${COMMENT.replace(/ \(#[0-9A-F]+\)/g, "") + ". Monochrome."} -->\n${monoPaths(safe)}`, false),
  "drawable/ic_nusa_notification.xml": vector(24, 24, `    <!-- ${COMMENT.replace(/ \(#[0-9A-F]+\)/g, "") + ". Notification (monochrome)."} -->\n${monoPaths(mark(1, 1, 22, 2.2, true))}`, false),
};
for (const [file, xml] of Object.entries(out)) writeFileSync(join(RES, file), xml);
console.log(`wrote ${Object.keys(out).length} icon drawables`);
