#!/usr/bin/env node
"use strict";
/**
 * Writes the Android vector icons for the NUSA orbit sphere mark (궤도B, owner 2026-12-12 "다 해": the app icon follows the 궤도B
 * design): a white sphere outline with faint great circles, one cluster whose lines fan out across the front (a decision forming),
 * a lime orbit ring crossing the sphere, and an indigo glow behind it, on near-black.
 * Usage: node scripts/generate-lattice-icon.js  (rewrites the drawables listed below; minSdk 24 uses these vectors, not the PNGs).
 */
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");

const RES = join(__dirname, "..", "apps", "mobile", "android", "app", "src", "main", "res");
const COMMENT = "NUSA orbit sphere mark (궤도B, 2026-12-12): white outline, faint great circles, one fanned cluster and a lime orbit (#C4F54A) over an indigo glow (#3B3BFF)";
const f = (n) => n.toFixed(2);
const D = Math.PI / 180;

const LIME = "C4F54A";
const ellipse = (cx, cy, rx, ry, rot) => {
  const r = rot * D, dx = rx * Math.cos(r), dy = rx * Math.sin(r);
  return `M${f(cx - dx)},${f(cy - dy)} A${f(rx)},${f(ry)} ${f(rot)} 1,0 ${f(cx + dx)},${f(cy + dy)} A${f(rx)},${f(ry)} ${f(rot)} 1,0 ${f(cx - dx)},${f(cy - dy)}`;
};
const circle = (x, y, r) => `M${f(x - r)},${f(y)} a${f(r)},${f(r)} 0 1,0 ${f(2 * r)},0 a${f(r)},${f(r)} 0 1,0 ${f(-2 * r)},0z`;
const hexA = (a) => Math.round(a * 255).toString(16).padStart(2, "0").toUpperCase();

/** The 궤도B mark in a square of side s at (ox, oy). `simple` is the 24 dp notification version: outline, orbit and hub only. */
function mark(ox, oy, s, weight, simple = false) {
  const c = { x: ox + s / 2, y: oy + s / 2 }, R = s * (simple ? 0.26 : 0.3);
  const hub = { x: c.x - R * 0.36, y: c.y - R * 0.26 };
  const fan = [[-0.62, -0.5, "L"], [-0.78, 0.02, "L"], [-0.58, 0.48, "W"], [-0.1, -0.78, "W"], [0.18, -0.62, "L"], [0.2, 0.18, "W"], [-0.2, 0.36, "W"]]
    .map(([x, y, k]) => ({ x: c.x + x * R, y: c.y + y * R, lime: k === "L" }));
  return {
    glow: simple ? null : { x: c.x, y: c.y, r: R * 1.5 },
    greats: simple ? [] : [ellipse(c.x, c.y, R, R * 0.36, -24), ellipse(c.x, c.y, R * 0.4, R, 18), ellipse(c.x, c.y, R * 0.76, R, -50)],
    outline: { d: circle(c.x, c.y, R), w: s * (simple ? 0.04 : 0.034) * weight },
    orbit: { d: ellipse(c.x, c.y, R * 1.42, R * 0.38, -18), w: s * (simple ? 0.032 : 0.024) * weight },
    fan: simple ? [] : fan, hub: { x: hub.x, y: hub.y, r: s * (simple ? 0.06 : 0.03) }, lineW: s * 0.011 * weight, sq: s * 0.026,
  };
}
const sq = (x, y, a) => `M${f(x - a / 2)},${f(y - a / 2)}h${f(a)}v${f(a)}h${f(-a)}z`;
function glowPath(g) {
  if (g == null) return "";
  // A soft indigo glow behind the ball, as in the 궤도B hero background.
  return `    <path android:pathData="${circle(g.x, g.y, g.r)}">
        <aapt:attr name="android:fillColor">
            <gradient android:type="radial" android:centerX="${f(g.x)}" android:centerY="${f(g.y)}" android:gradientRadius="${f(g.r)}">
                <item android:offset="0" android:color="#B33B3BFF" />
                <item android:offset="0.55" android:color="#403B3BFF" />
                <item android:offset="1" android:color="#003B3BFF" />
            </gradient>
        </aapt:attr>
    </path>
`;
}
const strokePath = (d, w, colour) => `    <path android:strokeColor="${colour}" android:strokeWidth="${f(w)}" android:strokeLineCap="round" android:strokeLineJoin="round" android:fillColor="#00000000" android:pathData="${d}" />`;
function colourPaths(m) {
  const out = [];
  for (const g of m.greats) out.push(strokePath(g, m.lineW, "#52F4F4F2"));
  if (m.fan.length) out.push(strokePath(m.fan.map((p) => `M${f(m.hub.x)},${f(m.hub.y)} L${f(p.x)},${f(p.y)}`).join(" "), m.lineW * 1.2, "#CCF4F4F2"));
  const lime = m.fan.filter((p) => p.lime), white = m.fan.filter((p) => !p.lime);
  if (lime.length) out.push(`    <path android:fillColor="#FF${LIME}" android:pathData="${lime.map((p) => sq(p.x, p.y, m.sq)).join(" ")}" />`);
  if (white.length) out.push(`    <path android:fillColor="#FFF4F4F2" android:pathData="${white.map((p) => sq(p.x, p.y, m.sq)).join(" ")}" />`);
  out.push(strokePath(m.outline.d, m.outline.w, "#FFF4F4F2"));
  out.push(strokePath(m.orbit.d, m.orbit.w, `#FF${LIME}`));
  out.push(`    <path android:fillColor="#FFFFFFFF" android:pathData="${circle(m.hub.x, m.hub.y, m.hub.r)}" />`);
  return glowPath(m.glow) + out.join("\n");
}
const monoPaths = (m) => [
  ...(m.fan.length ? [strokePath(m.fan.map((p) => `M${f(m.hub.x)},${f(m.hub.y)} L${f(p.x)},${f(p.y)}`).join(" "), m.lineW * 1.4, "#FFFFFFFF")] : []),
  strokePath(m.outline.d, m.outline.w, "#FFFFFFFF"), strokePath(m.orbit.d, m.orbit.w, "#FFFFFFFF"),
  `    <path android:fillColor="#FFFFFFFF" android:pathData="${circle(m.hub.x, m.hub.y, m.hub.r)}" />`,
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
