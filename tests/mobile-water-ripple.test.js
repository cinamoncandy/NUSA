"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const load = (name) => require(path.join(__dirname, "..", "dist/apps/mobile/src", `${name}.js`));
const read = (file) => fs.readFileSync(path.join(__dirname, "..", "apps/mobile/src", file), "utf8").replace(/\r\n/g, "\n");
const w = load("waterRippleModel");
const { apparentRadius } = load("dotSphereModel");

test("the water lies below the middle of the sphere and inside its own square on every width", () => {
  for (const size of [280, 320, 340, 360]) {
    const f = w.waterFrame(size), bottom = size / 2 + apparentRadius(size * 0.33);
    assert.ok(f.top + f.cy > bottom, `${size}: the centre is under the sphere`);
    assert.ok(f.cx - f.rx >= 0 && f.cx + f.rx <= size);
    assert.ok(f.cy - f.ry >= 0 && f.cy + f.ry <= f.height, `${size}: nothing is cut off`);
    assert.ok(Math.abs(f.top + f.height - size) < 1e-9, "it takes no room from the stage row");
    for (const g of w.waterGlints(f)) assert.ok(g.x - g.half >= f.cx - f.rx - 1e-9 && g.x + g.half <= f.cx + f.rx + 1e-9 && Math.abs(g.y - f.cy) <= f.ry);
  }
  for (const bad of [0, 100, Number.NaN]) assert.equal(w.waterFrame(bad), null);
});

test("every ripple grows, fades, stays on the water and ends", () => {
  const f = w.waterFrame(340), born = 1_798_000_000_000;
  for (let i = 0; i < 97; i += 1) for (const ripple of [w.tickRipple(born + i * 1000, born), w.fillRipple(born)]) {
    const life = ripple.kind === "FILL" ? w.FILL_RIPPLE_MS : w.TICK_RIPPLE_MS;
    let last = null;
    for (let t = 1; t < life; t += life / 9) {
      for (const e of w.rippleRings(ripple, born + t, f)) {
        assert.ok(e.cx - e.rx >= f.cx - f.rx - 1e-6 && e.cx + e.rx <= f.cx + f.rx + 1e-6);
        assert.ok(e.opacity >= 0 && e.opacity <= 1);
      }
      const first = w.rippleRings(ripple, born + t, f)[0];
      if (last) assert.ok(first.rx > last.rx && first.opacity < last.opacity);
      last = first;
    }
    assert.deepEqual([...w.rippleRings(ripple, born + life, f)], []);
    assert.deepEqual([...w.rippleRings(ripple, born - 1, f)], []);
  }
  assert.deepEqual(w.tickRipple(born, 5), w.tickRipple(born, 5), "the same event lands on the same spot");
  assert.ok(w.rippleRings(w.fillRipple(born), born + 1500, f).length > w.rippleRings(w.tickRipple(born, born), born + 1500, f).length);
});

test("a busy market gives calm single ripples, and a fill is never dropped for them", () => {
  let list = [];
  for (let ms = 0; ms < 3000; ms += 100) list = w.pushRipple(list, w.tickRipple(ms, ms));
  const born = list.map((r) => r.born);
  for (let i = 1; i < born.length; i += 1) assert.ok(born[i] - born[i - 1] >= w.TICK_RIPPLE_GAP_MS);
  const withFill = w.pushRipple(list, w.fillRipple(3000));
  assert.equal(withFill.at(-1).kind, "FILL");
  assert.ok(withFill.length <= w.MAX_RIPPLES);
});

test("source pin: ripples come only from real server advances, frames run only while one is alive, and the sphere is untouched", () => {
  const src = read("waterRipple.tsx"), now = read("instrumentNow.tsx");
  assert.match(src, /const animate = live && reducedMotion === false;/, "still without live data, before the OS answers and under reduce-motion");
  assert.match(src, /marketTickAdvanced\(previousMarket\.current, lastMarketEventAt\)/);
  assert.match(src, /fillAdvanced\(previousFill\.current, fillCount\)/);
  assert.match(src, /some\(\(r\) => ripplePhase\(r, now\) != null\)\) handle = requestAnimationFrame\(loop\)/);
  assert.match(src, /cancelAnimationFrame\(handle\)/);
  assert.doesNotMatch(src + read("waterRippleModel.ts"), /Math\.random|setInterval|fetch\(/);
  assert.match(src, /quiet \? 0\.3 :/, "the surface steps back while 체결 n건 is shown");
  assert.ok(now.indexOf("<WaterRipple ") < now.indexOf("<DotSphere "), "the water is behind the sphere");
  assert.match(now, /<WaterRipple [^\n]*fillCount=\{shown \? fillCount : null\}/);
  assert.doesNotMatch(read("dotSphere.tsx"), /[Ww]ater/);
});
