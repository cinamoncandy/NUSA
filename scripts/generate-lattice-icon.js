#!/usr/bin/env node
"use strict";
/**
 * Writes the Android vector icons for the NUSA sphere-B mark (구체B, owner 2026-12-12, who named the design "구체B"): a calm dot sphere with a thin
 * white rim and one lime landing point (a market tick touching down) with two small rings and four reticle ticks, on near-black.
 * No orbit rings, no glow outside the ball, no trails (the 궤도 version looked like a game). Dots are the same evenly spread
 * Fibonacci points as the in-app sphere. Monochrome and notification versions use white only.
 * Usage: node scripts/generate-lattice-icon.js  (rewrites the drawables listed below; minSdk 24 uses these vectors, not the PNGs).
 */
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");

const RES = join(__dirname, "..", "apps", "mobile", "android", "app", "src", "main", "res");
const COMMENT = "NUSA sphere-B mark (구체B, 2026-12-12): a dot sphere with a thin white rim and one lime (#C4F54A) landing point with rings, on near-black";
const f = (n) => n.toFixed(2);
const D = Math.PI / 180;

const LIME = "C4F54A";
const ellipse = (cx, cy, rx, ry, rot) => {
  const r = rot * D, dx = rx * Math.cos(r), dy = rx * Math.sin(r);
  return `M${f(cx - dx)},${f(cy - dy)} A${f(rx)},${f(ry)} ${f(rot)} 1,0 ${f(cx + dx)},${f(cy + dy)} A${f(rx)},${f(ry)} ${f(rot)} 1,0 ${f(cx - dx)},${f(cy - dy)}`;
};
const circle = (x, y, r) => `M${f(x - r)},${f(y)} a${f(r)},${f(r)} 0 1,0 ${f(2 * r)},0 a${f(r)},${f(r)} 0 1,0 ${f(-2 * r)},0z`;
const hexA = (a) => Math.round(a * 255).toString(16).padStart(2, "0").toUpperCase();

/** Dot sphere points that face the viewer (Fibonacci lattice, yaw 0.6, tilt 0.38, light perspective). */
function frontDots(n) {
  const out = [], g = Math.PI * (3 - Math.sqrt(5)), yaw = 0.6, tilt = 0.38;
  for (let i = 0; i < n; i += 1) {
    const y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), th = g * i;
    const x0 = Math.cos(th) * r, z0 = Math.sin(th) * r;
    const x = x0 * Math.cos(yaw) + z0 * Math.sin(yaw), z1 = -x0 * Math.sin(yaw) + z0 * Math.cos(yaw);
    const yy = y * Math.cos(tilt) - z1 * Math.sin(tilt), z = y * Math.sin(tilt) + z1 * Math.cos(tilt);
    if (z > 0.05) out.push({ x, y: yy, z });
  }
  return out;
}
/** The sphere-B mark in a square of side s at (ox, oy). `simple` is the 24 dp notification version: rim, one landing dot and one ring only. */
function mark(ox, oy, s, weight, simple = false) {
  const c = { x: ox + s / 2, y: oy + s / 2 }, R = s * (simple ? 0.4 : 0.44);
  const land = { x: c.x + R * 0.42, y: c.y - R * 0.46 };
  const dots = simple ? [] : frontDots(360).map((d) => ({ x: c.x + d.x * R * 0.97, y: c.y - d.y * R * 0.97, r: s * (0.0042 + 0.0072 * d.z) * weight, z: d.z }))
    .filter((d) => Math.hypot(d.x - land.x, d.y - land.y) > R * 0.12);
  const buckets = [0.32, 0.6, 0.92].map((alpha, i) => ({ alpha, d: dots.filter((d) => (i === 0 ? d.z < 0.4 : i === 1 ? d.z >= 0.4 && d.z < 0.75 : d.z >= 0.75)).map((d) => circle(d.x, d.y, d.r)).join(" ") }));
  const ticks = [0, 1, 2, 3].map((k) => { const a = (k * Math.PI) / 2 + 0.3, r1 = R * 0.2, r2 = R * 0.29; return `M${f(land.x + Math.cos(a) * r1)},${f(land.y + Math.sin(a) * r1)} L${f(land.x + Math.cos(a) * r2)},${f(land.y + Math.sin(a) * r2)}`; }).join(" ");
  return {
    glow: simple ? null : { x: land.x, y: land.y, r: R * 0.75 },
    outline: { d: circle(c.x, c.y, R), w: s * (simple ? 0.07 : 0.034) * weight },
    buckets, land,
    ring: { d: circle(land.x, land.y, R * (simple ? 0.3 : 0.16)), w: s * (simple ? 0.05 : 0.014) * weight },
    ring2: simple ? null : { d: circle(land.x, land.y, R * 0.25), w: s * 0.008 * weight },
    ticks: simple ? null : { d: ticks, w: s * 0.01 * weight },
    dot: { r: s * (simple ? 0.11 : 0.04) },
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
  out.push(strokePath(m.outline.d, m.outline.w, "#FFF4F4F2"));
  if (m.ring2) out.push(strokePath(m.ring2.d, m.ring2.w, "#8CF4F4F2"));
  out.push(strokePath(m.ring.d, m.ring.w, `#E6${LIME}`));
  if (m.ticks) out.push(strokePath(m.ticks.d, m.ticks.w, "#B3F4F4F2"));
  out.push(`    <path android:fillColor="#FF${LIME}" android:pathData="${circle(m.land.x, m.land.y, m.dot.r)}" />`);
  return glowPath(m.glow) + out.join("\n");
}
const monoPaths = (m) => [
  ...m.buckets.filter((b) => b.d).map((b) => `    <path android:fillColor="#FFFFFFFF" android:fillAlpha="${b.alpha}" android:pathData="${b.d}" />`),
  strokePath(m.outline.d, m.outline.w, "#FFFFFFFF"), ...(m.ring2 ? [strokePath(m.ring.d, m.ring.w, "#FFFFFFFF")] : []),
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
