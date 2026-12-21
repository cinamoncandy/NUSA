#!/usr/bin/env node
/**
 * Generates the NUSA app icon family from one deterministic design (owner pick "나", 2026-12-21): the sphere B dot sphere, shaded from the
 * upper left, with a thin white rim and one light glint, and a 60 tick minute dial around it. The current minute and its short trail are
 * lime (#C4F54A); everything else is white on near-black. The dial is the same one the sphere on "지금" draws.
 *
 * Outputs (all derived from the same geometry in scripts/nusa-icon-mark.js; the Android vectors come from scripts/generate-lattice-icon.js):
 *  - Android legacy launcher PNGs (square and round, five densities; minSdk 24 uses the vectors, the PNGs are only a fallback)
 *  - desktop build icons (SVG master, 512 and 1024 PNG, multi-size ICO)
 *
 * Usage: node build/generate-nusa-appicon.js [previewDir]   (needs Chromium through @playwright/test or playwright for the PNGs)
 */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const { svgMaster } = require("../scripts/nusa-icon-mark");

function icoFromPngs(entries) {
  const header = Buffer.alloc(6); header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(entries.length, 4);
  let offset = 6 + 16 * entries.length;
  const dirs = [], data = [];
  for (const { size, png } of entries) {
    const dir = Buffer.alloc(16);
    dir.writeUInt8(size >= 256 ? 0 : size, 0); dir.writeUInt8(size >= 256 ? 0 : size, 1); dir.writeUInt8(0, 2); dir.writeUInt8(0, 3);
    dir.writeUInt16LE(1, 4); dir.writeUInt16LE(32, 6); dir.writeUInt32LE(png.length, 8); dir.writeUInt32LE(offset, 12);
    dirs.push(dir); data.push(png); offset += png.length;
  }
  return Buffer.concat([header, ...dirs, ...data]);
}

async function main() {
  const preview = process.env.PREVIEW === "1";
  const res = "apps/mobile/android/app/src/main/res";
  const out = process.argv[2] ? path.resolve(process.argv[2]) : null; // optional preview directory: write nothing into the repo
  const write = (rel, content) => { const target = out ? path.join(out, rel.replace(/[\\/]/g, "__")) : path.join(ROOT, rel); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, content); };

  // PNGs
  let chromium;
  // PLAYWRIGHT_MODULE=playwright picks the plain playwright package (useful where the installed browsers do not match @playwright/test).
  const moduleName = process.env.PLAYWRIGHT_MODULE || "@playwright/test";
  try { ({ chromium } = require(moduleName)); } catch { ({ chromium } = require("playwright")); }
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const png = async (shape, size) => {
    // A fresh page per image: reusing one page stalled on the second capture in a sandboxed headless Chromium.
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(`<html><body style="margin:0;background:transparent">${svgMaster(shape).replace('width="256" height="256"', `width="${size}" height="${size}"`)}</body></html>`, { waitUntil: "domcontentloaded" });
    // The icon has no text, so capture through the DevTools protocol: page.screenshot waits for fonts, which can stall headless Chromium in sandboxed hosts.
    if (process.env.USE_SCREENSHOT === "1") { const shot = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } }); await page.close(); return shot; }
    const client = await page.context().newCDPSession(page);
    await client.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
    const { data } = await client.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: size, height: size, scale: 1 }, fromSurface: true });
    await client.detach();
    await page.close();
    return Buffer.from(data, "base64");
  };
  if (preview) { write("preview-1024.png", await png("full-bleed", 1024)); write("preview-192.png", await png("square-rounded", 192)); write("preview-48.png", await png("round", 48)); await browser.close(); return; }
  const densities = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
  for (const [dpi, size] of Object.entries(densities)) {
    write(`${res}/mipmap-${dpi}/ic_launcher.png`, await png("square-rounded", size));
    write(`${res}/mipmap-${dpi}/ic_launcher_round.png`, await png("round", size));
  }
  write("build/nusa-appicon.svg", svgMaster("full-bleed"));
  write("build/icon-1024.png", await png("full-bleed", 1024));
  write("build/icon.png", await png("full-bleed", 512));
  // One page at a time: opening the sizes concurrently stalled headless Chromium in a sandboxed host.
  const icoEntries = [];
  for (const size of [16, 24, 32, 48, 64, 128, 256]) icoEntries.push({ size, png: await png("square-rounded", size) });
  write("build/nusa-a4p.ico", icoFromPngs(icoEntries));
  await browser.close();
}

main().catch((error) => { console.error(error); process.exit(1); });
