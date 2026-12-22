"use strict";
/**
 * Geometry and serializers of the NUSA app icon (owner pick "나", 2026-12-21): the sphere B dot sphere, shaded from the upper left, with a thin
 * white rim, one light glint and a 60 tick minute dial. The current minute and a short trail behind it are lime (#C4F54A); the rest is white on
 * near-black. Deterministic: the same code writes the Android vectors (scripts/generate-lattice-icon.js) and the SVG, PNG and ICO files
 * (build/generate-nusa-appicon.js). No orbit ring, no glow outside the rim.
 */
const GROUND_NOTE = "";
void GROUND_NOTE;
const LIME = "#C4F54A";
const GROUND = "#0B0C0E";
const LIGHT = "F6FAFD";
const SHADE = "B9CBDC";
const WHITE = "F4F4F2";

const f2 = (n) => n.toFixed(2);
const hex2 = (a) => Math.max(0, Math.min(255, Math.round(a * 255))).toString(16).toUpperCase().padStart(2, "0");

// ---- Geometry in the 108 x 108 adaptive-icon frame (the safe zone is the central 66 dp circle, radius 33) ------------------------
const C = 54, RADIUS = 23.5, DIAL = RADIUS * 1.13, TILT = 0.38, YAW = 0.6, CAMERA = 4.2, DOT_COUNT = 760;
const HOT_MINUTE = 8; // 48 degrees clockwise from the top: upper right, where a landing used to sit

/** Evenly spread points on the unit sphere (Fibonacci lattice), the same every time. */
function sphereDots() {
  const out = [], golden = Math.PI * (3 - Math.sqrt(5)), S = RADIUS / (CAMERA / Math.sqrt(CAMERA * CAMERA - 1));
  for (let i = 0; i < DOT_COUNT; i += 1) {
    const y = 1 - (2 * (i + 0.5)) / DOT_COUNT, r = Math.sqrt(1 - y * y), v = [Math.cos(golden * i) * r, y, Math.sin(golden * i) * r];
    const cy = Math.cos(YAW), sy = Math.sin(YAW), x = v[0] * cy + v[2] * sy, z1 = -v[0] * sy + v[2] * cy;
    const yy = v[1] * Math.cos(TILT) - z1 * Math.sin(TILT), z = v[1] * Math.sin(TILT) + z1 * Math.cos(TILT);
    if (z < 0.04) continue; // only the front face
    const k = CAMERA / (CAMERA - z), lam = Math.max(0, x * -0.48 + yy * 0.56 + z * 0.68), edge = Math.pow(1 - z, 2.2);
    out.push({ x: C + x * S * k, y: C - yy * S * k, r: (0.34 + 0.5 * lam) * k, alpha: Math.min(1, 0.22 + 0.78 * lam + 0.26 * edge), light: lam > 0.55 });
  }
  return out;
}
const DOTS = sphereDots();

/** Dots bucketed into five alpha tiers and two tones, so the drawable stays small: one path per bucket. */
function dotBuckets() {
  const map = new Map();
  for (const d of DOTS) {
    const tier = Math.max(1, Math.round(d.alpha * 5)), key = `${tier}-${d.light ? 1 : 0}`;
    (map.get(key) ?? map.set(key, { tier, light: d.light, dots: [] }).get(key)).dots.push(d);
  }
  return [...map.values()].sort((a, b) => a.tier - b.tier || Number(a.light) - Number(b.light));
}

const ringPath = (cx, cy, r) => `M${f2(cx - r)},${f2(cy)} a${f2(r)},${f2(r)} 0 1,0 ${f2(2 * r)},0 a${f2(r)},${f2(r)} 0 1,0 ${f2(-2 * r)},0z`;
const polar = (r, deg) => [C + Math.cos((deg * Math.PI) / 180) * r, C + Math.sin((deg * Math.PI) / 180) * r];

/** Strokes of the mark: rim, glint and the 60 tick dial, as { d, color, alpha, width }. Colors are 6 digit hex without #. */
function strokes() {
  const out = [];
  out.push({ d: ringPath(C, C, RADIUS), color: WHITE, alpha: 0.34, width: 0.9 });
  const [gx0, gy0] = polar(RADIUS, -82), [gx1, gy1] = polar(RADIUS, -14);
  out.push({ d: `M${f2(gx0)},${f2(gy0)} A${f2(RADIUS)},${f2(RADIUS)} 0 0 1 ${f2(gx1)},${f2(gy1)}`, color: "FFFFFF", alpha: 0.95, width: 1.5 });
  const tick = (m, len) => { const deg = -90 + m * 6, [x0, y0] = polar(DIAL, deg), [x1, y1] = polar(DIAL + len, deg); return `M${f2(x0)},${f2(y0)} L${f2(x1)},${f2(y1)}`; };
  const shortD = [], longD = [];
  for (let m = 0; m < 60; m += 1) {
    if (m >= HOT_MINUTE - 3 && m <= HOT_MINUTE) continue; // those four are drawn in lime
    (m % 5 === 0 ? longD : shortD).push(tick(m, m % 5 === 0 ? 2.8 : 1.6));
  }
  out.push({ d: shortD.join(" "), color: WHITE, alpha: 0.24, width: 0.5 });
  out.push({ d: longD.join(" "), color: WHITE, alpha: 0.5, width: 0.75 });
  [[HOT_MINUTE - 3, 0.22, 2.4], [HOT_MINUTE - 2, 0.4, 3.0], [HOT_MINUTE - 1, 0.65, 3.6], [HOT_MINUTE, 1, 4.6]].forEach(([m, alpha, len]) => out.push({ d: tick(m, len), color: LIME.slice(1), alpha, width: m === HOT_MINUTE ? 1.1 : 0.9 }));
  return out;
}

// ---- Android vector drawables ---------------------------------------------------------------------------------------------------
const COMMENT = "NUSA sphere-B mark (구체B + 분 눈금, 2026-12-21): a shaded dot sphere with a thin white rim and one light glint, a 60 tick minute dial with the current minute and its short trail in lime (#C4F54A), on near-black";
const TILE = "M18,10h72a8,8 0,0 1,8 8v72a8,8 0,0 1,-8 8h-72a8,8 0,0 1,-8 -8v-72a8,8 0,0 1,8 -8z";
const ROUND = "M54,10 a44,44 0 1,0 0.01,0z";

/** Scales a point or a length around the icon centre (the tile variants draw the mark 15 percent larger). */
const sx = (v, k) => C + (v - C) * k;

function scalePathData(d, k) {
  if (k === 1) return d;
  // Handles the three forms used here: M/L absolute points, circle arcs written as "M x,y a r,r 0 1,0 dx,0 a r,r 0 1,0 -dx,0z" and "A r,r 0 0 1 x,y".
  return d
    .replace(/a([\d.]+),([\d.]+) 0 1,0 (-?[\d.]+),0/g, (_, rx, ry, dx) => `a${f2(Number(rx) * k)},${f2(Number(ry) * k)} 0 1,0 ${f2(Number(dx) * k)},0`)
    .replace(/A([\d.]+),([\d.]+) 0 0 1 ([\d.]+),([\d.]+)/g, (_, rx, ry, x, y) => `A${f2(Number(rx) * k)},${f2(Number(ry) * k)} 0 0 1 ${f2(sx(Number(x), k))},${f2(sx(Number(y), k))}`)
    .replace(/([ML])([\d.]+),([\d.]+)/g, (_, c, x, y) => `${c}${f2(sx(Number(x), k))},${f2(sx(Number(y), k))}`);
}

function markElements({ k, mono }) {
  const lines = [];
  for (const b of dotBuckets()) {
    const color = b.light ? LIGHT : SHADE, alpha = b.tier / 5;
    const d = b.dots.map((dot) => ringPath(sx(dot.x, k), sx(dot.y, k), dot.r * k)).join(" ");
    lines.push(mono
      ? `    <path android:fillColor="#FFFFFFFF" android:fillAlpha="${alpha.toFixed(2)}" android:pathData="${d}" />`
      : `    <path android:fillColor="#${hex2(alpha)}${color}" android:pathData="${d}" />`);
  }
  for (const s of strokes()) {
    const attrs = mono
      ? `android:strokeColor="#FFFFFFFF" android:strokeAlpha="${Math.max(s.alpha, 0.3).toFixed(2)}"`
      : `android:strokeColor="#${hex2(s.alpha)}${s.color}"`;
    lines.push(`    <path ${attrs} android:strokeWidth="${f2(s.width * k)}" android:strokeLineCap="round" android:strokeLineJoin="round" android:fillColor="#00000000" android:pathData="${scalePathData(s.d, k)}" />`);
  }
  return lines.join("\n");
}

function vector({ k = 1, tile = null, mono = false }) {
  const ground = tile === "square" ? `    <path android:fillColor="${GROUND}" android:pathData="${TILE}" />\n` : tile === "round" ? `    <path android:fillColor="${GROUND}" android:pathData="${ROUND}" />\n` : "";
  return `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <!-- ${COMMENT}.${mono ? " Monochrome." : ""} -->
${ground}${markElements({ k, mono })}
</vector>
`;
}

/** Notification icon: white only (the system tints it), so no lime and only #FFFFFFFF or fully transparent colors. */
function notificationVector() {
  const c = 12, r = 8.2, S = r / (CAMERA / Math.sqrt(CAMERA * CAMERA - 1));
  const dots = [];
  const golden = Math.PI * (3 - Math.sqrt(5)), n = 110;
  for (let i = 0; i < n; i += 1) {
    const y = 1 - (2 * (i + 0.5)) / n, rr = Math.sqrt(1 - y * y), v = [Math.cos(golden * i) * rr, y, Math.sin(golden * i) * rr];
    const cy = Math.cos(YAW), sy = Math.sin(YAW), x = v[0] * cy + v[2] * sy, z1 = -v[0] * sy + v[2] * cy;
    const yy = v[1] * Math.cos(TILT) - z1 * Math.sin(TILT), z = v[1] * Math.sin(TILT) + z1 * Math.cos(TILT);
    if (z < 0.2) continue;
    const lam = Math.max(0, x * -0.48 + yy * 0.56 + z * 0.68);
    if (lam < 0.25) continue;
    dots.push(ringPath(c + x * S, c - yy * S, 0.5 + 0.35 * lam));
  }
  const tick = (m, len, R) => { const a = ((-90 + m * 6) * Math.PI) / 180; return `M${f2(c + Math.cos(a) * R)},${f2(c + Math.sin(a) * R)} L${f2(c + Math.cos(a) * (R + len))},${f2(c + Math.sin(a) * (R + len))}`; };
  return `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <!-- NUSA sphere-B mark (구체B + 분 눈금, 2026-12-21): a dot sphere with a thin rim and the current minute tick. Notification (monochrome). -->
    <path android:strokeColor="#FFFFFFFF" android:strokeWidth="1.3" android:strokeLineCap="round" android:strokeLineJoin="round" android:fillColor="#00000000" android:pathData="${ringPath(c, c, r)}" />
    <path android:fillColor="#FFFFFFFF" android:pathData="${dots.join(" ")}" />
    <path android:strokeColor="#FFFFFFFF" android:strokeWidth="1.7" android:strokeLineCap="round" android:strokeLineJoin="round" android:fillColor="#00000000" android:pathData="${tick(HOT_MINUTE, 3.2, r + 1.7)}" />
</vector>
`;
}

// ---- SVG master and PNGs ----------------------------------------------------------------------------------------------------------
/** Full-bleed SVG (256 px): the OS applies its own mask. The mark is drawn 15 percent larger, like the tile variants. */
function svgMaster(shape) {
  const k = 1.15, u = 256 / 108;
  const bg = shape === "round"
    ? `<clipPath id="c"><circle cx="128" cy="128" r="128"/></clipPath><g clip-path="url(#c)"><rect width="256" height="256" fill="${GROUND}"/>`
    : shape === "square-rounded"
      ? `<clipPath id="c"><rect width="256" height="256" rx="56"/></clipPath><g clip-path="url(#c)"><rect width="256" height="256" fill="${GROUND}"/>`
      : `<g><rect width="256" height="256" fill="${GROUND}"/>`;
  const parts = [];
  for (const b of dotBuckets()) {
    const color = b.light ? LIGHT : SHADE;
    parts.push(`<g fill="#${color}" fill-opacity="${(b.tier / 5).toFixed(2)}">${b.dots.map((d) => `<circle cx="${f2(sx(d.x, k) * u)}" cy="${f2(sx(d.y, k) * u)}" r="${f2(d.r * k * u)}"/>`).join("")}</g>`);
  }
  for (const s of strokes()) parts.push(`<path d="${scaleSvgPath(s.d, k, u)}" fill="none" stroke="#${s.color}" stroke-opacity="${s.alpha}" stroke-width="${f2(s.width * k * u)}" stroke-linecap="round"/>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <title>NUSA app icon: a shaded dot sphere with a thin rim and a 60 tick minute dial, the current minute in lime (full-bleed unless noted; let the OS apply its own mask)</title>
  ${bg}
  ${parts.join("\n  ")}
  </g>
</svg>
`;
}
function scaleSvgPath(d, k, u) {
  return d
    .replace(/a([\d.]+),([\d.]+) 0 1,0 (-?[\d.]+),0/g, (_, rx, ry, dx) => `a${f2(Number(rx) * k * u)},${f2(Number(ry) * k * u)} 0 1,0 ${f2(Number(dx) * k * u)},0`)
    .replace(/A([\d.]+),([\d.]+) 0 0 1 ([\d.]+),([\d.]+)/g, (_, rx, ry, x, y) => `A${f2(Number(rx) * k * u)},${f2(Number(ry) * k * u)} 0 0 1 ${f2(sx(Number(x), k) * u)},${f2(sx(Number(y), k) * u)}`)
    .replace(/([ML])([\d.]+),([\d.]+)/g, (_, c, x, y) => `${c}${f2(sx(Number(x), k) * u)},${f2(sx(Number(y), k) * u)}`);
}


module.exports = { LIME, GROUND, vector, notificationVector, svgMaster };
