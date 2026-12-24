#!/usr/bin/env node
"use strict";
/**
 * Writes the Android vector icons for the NUSA app icon (owner pick "나", 2026-12-21): the sphere B dot sphere with a thin white rim, a light
 * glint and a 60 tick minute dial whose current minute and short trail are lime. Geometry lives in scripts/nusa-icon-mark.js.
 * Usage: node scripts/generate-lattice-icon.js  (rewrites the drawables listed below; minSdk 24 uses these vectors, not the PNGs).
 */
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { vector, notificationVector } = require("./nusa-icon-mark");

const RES = join(__dirname, "..", "apps", "mobile", "android", "app", "src", "main", "res");
const out = {
  "drawable/ic_nusa_logo_foreground.xml": vector({ k: 1 }),
  "drawable/ic_nusa_splash.xml": vector({ k: 1 }),
  "drawable/ic_nusa_logo.xml": vector({ k: 1.15, tile: "square" }),
  "mipmap-anydpi-v24/ic_launcher.xml": vector({ k: 1.15, tile: "square" }),
  "mipmap-anydpi-v24/ic_launcher_round.xml": vector({ k: 1.15, tile: "round" }),
  "drawable/ic_nusa_logo_monochrome.xml": vector({ k: 1, mono: true }),
  "drawable/ic_nusa_notification.xml": notificationVector(),
};
for (const [file, xml] of Object.entries(out)) writeFileSync(join(RES, file), xml);
console.log(`wrote ${Object.keys(out).length} icon drawables`);
