"use strict";
// Dev/build tooling only (electron-builder's app-builder-lib and node-gyp via @electron/rebuild) consumes `tar`.
// Both declare ^7, but the owner-approved tar 8 override is required for security fixes.
// High advisories 1255030 and 1255031 affect tar 8.0.3 and are fixed in >=8.1.5.
// This test executes every call form those consumers use that this repository can reach, against the installed tar,
// and pins the forms that tar 8 does NOT support so a tooling upgrade that starts to use them is noticed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const pnpmDir = path.join(root, "node_modules", ".pnpm");
const installed = fs.existsSync(pnpmDir) ? fs.readdirSync(pnpmDir).filter((name) => /^tar@/.test(name)) : [];
const skip = installed.length === 0 ? "dependencies are not installed" : false;

function tarModule() {
  const dir = installed.find((name) => name.split("_")[0] === "tar@8.2.3");
  assert.ok(dir, "tar 8.2.3 is installed");
  return require(path.join(pnpmDir, dir, "node_modules", "tar"));
}
function consumerSource(prefix, relative) {
  const dir = fs.readdirSync(pnpmDir).find((name) => name.startsWith(prefix));
  assert.ok(dir, `${prefix} is installed`);
  return fs.readFileSync(path.join(pnpmDir, dir, "node_modules", relative), "utf8");
}
function sampleTarball(dir) {
  fs.mkdirSync(path.join(dir, "src", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "pkg", "file.txt"), "synthetic");
  execFileSync("tar", ["czf", path.join(dir, "sample.tgz"), "-C", path.join(dir, "src"), "pkg"]);
  return path.join(dir, "sample.tgz");
}

test("the workspace pins tar 8.2.3 and keeps every other tar out", { skip }, () => {
  const workspace = fs.readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf8");
  assert.match(workspace, /^  tar: 8\.2\.3$/m);
  assert.doesNotMatch(workspace, /tar@7/);
  assert.doesNotMatch(workspace, /minimumReleaseAgeExclude/);
  const lock = fs.readFileSync(path.join(root, "pnpm-lock.yaml"), "utf8");
  assert.deepEqual([...new Set(lock.match(/\btar@[0-9][^\s:()]*/g))], ["tar@8.2.3"], "the lockfile resolves exactly one tar");
  assert.equal(typeof tarModule().extract, "function");
});

test("file form extract with strip, as used by app-builder-lib (electronGet) and node-gyp (install)", { skip }, async () => {
  const tar = tarModule();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tar8-file-"));
  try {
    const file = sampleTarball(dir);
    const out = path.join(dir, "out");
    fs.mkdirSync(out);
    const warnings = [];
    await tar.extract({ file, cwd: out, strip: 1, filter: () => true, onwarn: (...args) => warnings.push(args) });
    assert.equal(fs.readFileSync(path.join(out, "file.txt"), "utf8"), "synthetic");
    assert.deepEqual(warnings, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the symlink escape that the advisories describe is refused by the installed tar", { skip }, async () => {
  const tar = tarModule();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tar8-link-"));
  try {
    const src = path.join(dir, "src");
    fs.mkdirSync(src);
    fs.symlinkSync("../outside", path.join(src, "link"));
    execFileSync("tar", ["czf", path.join(dir, "link.tgz"), "-C", src, "link"]);
    const out = path.join(dir, "out");
    fs.mkdirSync(out);
    await tar.extract({ file: path.join(dir, "link.tgz"), cwd: out, onwarn() {} });
    const target = fs.existsSync(path.join(out, "link")) ? fs.readlinkSync(path.join(out, "link")) : null;
    assert.ok(target === null || !path.resolve(out, target).startsWith(path.resolve(out, "..") + path.sep) || path.resolve(out, target) === path.resolve(out), "a link that leaves the extraction directory is not created");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("tar 8 does not support the stream extract form: node-gyp's download path must stay unused", { skip }, async () => {
  const tar = tarModule();
  // node-gyp's download path calls tar.extract({ strip, cwd, filter, onwarn }) with no file and pipes a stream into it.
  // In tar 8 that call returns a Promise (not a writable stream) that rejects without an input file.
  const result = tar.extract({ strip: 1, cwd: os.tmpdir(), filter: () => true, onwarn() {} });
  assert.equal(typeof result.pipe, "undefined");
  assert.equal(typeof result.then, "function");
  await assert.rejects(result, /input or file/);
});

test("the consumers' call sites are the pinned ones, and the repository builds Windows nsis/portable only", { skip }, () => {
  const gyp = consumerSource("node-gyp@12.", "node-gyp/lib/install.js");
  assert.match(gyp, /tar\.extract\(\{\s*file: tarPath,/, "file form present");
  assert.match(gyp, /pipeline\(\s*res\.body,[\s\S]*?tar\.extract\(\{/, "the stream form exists, only on the headers DOWNLOAD path");
  const electronGet = consumerSource("app-builder-lib@26.", "app-builder-lib/out/util/electronGet.js");
  assert.equal((electronGet.match(/tar\.extract\(\{ file[,:]/g) ?? []).length, 2, "electronGet uses only the file form");
  const archive = consumerSource("app-builder-lib@26.", "app-builder-lib/out/targets/archive.js");
  assert.match(archive, /\(0, tar_1\.create\)\(tarArgs/, "tar.create is used by the tar archive targets only");
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.build.win.target, "nsis");
  assert.match(fs.readFileSync(path.join(root, "electron-builder.portable.yml"), "utf8"), /target: portable/);
});
