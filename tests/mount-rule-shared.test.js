"use strict";
// CP10 M1: the read-only-mount rule. The cloud (apps/cloud/src/commissioningAuthority.ts) and the controller (deploy/control/nusa-control.js) each hold the rule
// (the controller ships as plain files and cannot import TypeScript; the install manifest lists two controller files). This test holds the pair identical:
// real /proc/self/mountinfo lines, then a differential run over generated tables. Pure, no host, no network.
const test = require("node:test");
const assert = require("node:assert/strict");
const ctl = require(process.env.NUSA_CONTROL_UNDER_TEST || "../deploy/control/nusa-control.js");
const cloud = require("../dist/apps/cloud/src/commissioningAuthority.js");

const D = "/run/nusa-commissioning";
const ROOT = "22 1 8:2 / / rw,relatime shared:1 - ext4 /dev/sda2 rw,errors=remount-ro";
const RUN = "23 22 0:21 / /run rw,nosuid,nodev,noexec,relatime shared:2 - tmpfs tmpfs rw,size=1638400k,mode=755,inode64";
const info = (...lines) => `${lines.join("\n")}\n`;
const RO_RO = "36 23 0:31 / /run/nusa-commissioning ro,nosuid,nodev,noexec,relatime shared:5 - tmpfs nusa-commissioning ro,size=1024k,mode=755,inode64";
const RW_RW = "36 23 0:31 / /run/nusa-commissioning rw,nosuid,nodev,noexec,relatime shared:5 - tmpfs nusa-commissioning rw,size=1024k,mode=755,inode64";
const BIND_RO_SB_RW = "37 23 0:31 / /run/nusa-commissioning ro,nosuid,nodev,noexec,relatime shared:5 - tmpfs nusa-commissioning rw,size=1024k,mode=755,inode64";
const MOUNT_RW_SB_RO = "38 23 0:31 / /run/nusa-commissioning rw,nosuid,nodev,noexec,relatime shared:5 - tmpfs nusa-commissioning ro,size=1024k,mode=755,inode64";
const both = (name, fn) => { for (const [who, rule] of [["controller", ctl.mountIsReadOnly], ["cloud", cloud.mountIsReadOnly]]) test(`${name} (${who})`, () => fn(rule)); };

both("T1: ro in the mount options and in the superblock options passes", (rule) => assert.equal(rule(`${D}/grant-x.json`.replace(/\/[^/]+$/, ""), info(ROOT, RUN, RO_RO)), true));
both("T1: a mount with ro mount options but an rw superblock (a read-only bind of a writable file system) is refused", (rule) => assert.equal(rule(D, info(ROOT, RUN, BIND_RO_SB_RW)), false));
both("T1: an rw mount over an ro superblock is refused too", (rule) => assert.equal(rule(D, info(ROOT, RUN, MOUNT_RW_SB_RO)), false));
both("T1: rw and rw is refused", (rule) => assert.equal(rule(D, info(ROOT, RUN, RW_RW)), false));
both("T1: no mount of its own: the best match is /run (rw), so refused; an empty or unreadable table is refused", (rule) => {
  assert.equal(rule(D, info(ROOT, RUN)), false); assert.equal(rule(D, ""), false); assert.equal(rule(D, "garbage\n"), false);
});
both("T1: the longest matching mount point wins, whatever the line order", (rule) => {
  const roRun = "23 22 0:21 / /run ro,nosuid shared:2 - tmpfs tmpfs ro,size=1k";
  assert.equal(rule(D, info(ROOT, roRun, RW_RW)), false, "an ro parent does not rescue an rw mount of the directory");
  assert.equal(rule(D, info(RW_RW, roRun)), false);
  assert.equal(rule(D, info(RO_RO, RUN)), true); assert.equal(rule(D, info(RUN, RO_RO)), true);
  assert.equal(rule(D, info(ROOT, roRun)), true, "with no own mount the parent decides (the cloud's existing rule)");
});
both("T1: a similar prefix is not a parent (/run/nusa-commissioning-x does not hold /run/nusa-commissioning)", (rule) => {
  const other = "40 23 0:40 / /run/nusa-commissioning-x ro,nosuid shared:6 - tmpfs t ro,size=1k";
  assert.equal(rule(D, info(ROOT, RUN, other)), false);
});

test("the two copies agree on every generated table (differential)", () => {
  let seed = 12345; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const points = ["/", "/run", "/run/nusa-commissioning", "/run/nusa-commissioning-x", "/run/nusa", "/run/nusa-commissioning/sub", "/run/my\\040dir"];
  const opts = ["ro", "rw", "ro,nosuid", "rw,nosuid,nodev", "nosuid,ro,noexec", "rox", "xro"];
  let agree = 0;
  for (let i = 0; i < 4000; i += 1) {
    const lines = [];
    for (let k = rnd(5); k > 0; k -= 1) {
      const fields = ["1", "2", "0:3", "/", points[rnd(points.length)], opts[rnd(opts.length)], ...(rnd(4) === 0 ? [] : ["shared:1"]), ...(rnd(6) === 0 ? ["master:2"] : []), "-", "tmpfs", "src", opts[rnd(opts.length)]];
      if (rnd(10) === 0) fields.splice(rnd(fields.length), 1);
      lines.push(fields.join(" "));
    }
    const text = rnd(8) === 0 ? lines.join("\r\n") : lines.join("\n");
    for (const dir of [D, "/run/nusa-commissioning/x", "/run", "/", "/run/my dir"]) { assert.equal(ctl.mountIsReadOnly(dir, text), cloud.mountIsReadOnly(dir, text), `${dir}\n${text}`); agree += 1; }
  }
  assert.equal(agree, 20000);
});

test("isMountPoint: only an exact mount point, never a parent", () => {
  assert.equal(ctl.isMountPoint(D, info(ROOT, RUN, RO_RO)), true);
  assert.equal(ctl.isMountPoint(D, info(ROOT, RUN)), false);
  assert.equal(ctl.isMountPoint(`${D}/sub`, info(ROOT, RUN, RO_RO)), false);
  assert.equal(ctl.isMountPoint(D, ""), false);
});

// CP11: the owner's host rehearsal of 2026-12-03 (the work order's facts H1 and H1b): the option lists are the owner's, the mount ids and the path are normalised to the grant directory.
const ROOT_L = "22 1 8:2 / / rw,relatime shared:1 - ext4 /dev/sda2 rw,errors=remount-ro";
const H1_HOST = "430 23 0:98 / /run/nusa-commissioning ro,nosuid,nodev,noexec,relatime shared:446 - tmpfs nusa-scratch ro,size=1024k,mode=755,inode64";
const H1_SERVICE = "431 23 0:98 / /run/nusa-commissioning rw,nosuid,nodev,noexec,relatime shared:493 master:446 - tmpfs nusa-scratch ro,size=1024k,mode=755,inode64";
const H1B_HOST = "432 23 0:99 / /run/nusa-commissioning ro,nosuid,nodev,noexec,relatime shared:446 - tmpfs nusa-stage ro,size=1024k,mode=755,inode64";
const H1B_SERVICE = "433 23 0:99 / /run/nusa-commissioning ro,nosuid,nodev,noexec,relatime shared:510 master:446 - tmpfs nusa-stage ro,size=1024k,mode=755,inode64";
both("CP11 H1: a mount made rw and remounted ro is ro/ro on the host but rw/ro in the service namespace: the host view passes, the service view is refused", (rule) => {
  assert.equal(rule(D, info(ROOT_L, RUN, H1_HOST)), true);
  assert.equal(rule(D, info(ROOT_L, RUN, H1_SERVICE)), false);
});
both("CP11 H1b: a bind of an already read-only mount is ro/ro in the host view and in the service namespace: both pass", (rule) => {
  assert.equal(rule(D, info(ROOT_L, RUN, H1B_HOST)), true);
  assert.equal(rule(D, info(ROOT_L, RUN, H1B_SERVICE)), true);
});
both("CP11: the stage path is a sibling, not a parent, of the grant directory", (rule) => {
  const stage = "434 23 0:100 / /run/nusa-commissioning-stage rw,nosuid shared:7 - tmpfs nusa-commissioning rw,size=1024k";
  assert.equal(rule(D, info(ROOT_L, RUN, stage, H1B_SERVICE)), true);
  assert.equal(rule(D, info(ROOT_L, RUN, stage)), false);
});
