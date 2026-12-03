"use strict";
// A fake mount host for the grant directory (CP10). It stands in for mount, remount, umount and /proc/self/mountinfo on a real temp directory:
// no real mount, no root, no network. It writes REAL kernel-format mountinfo lines, so the controller's own rule (and the cloud's) read what they
// read on the host. While the fake mount is read-only, the controller's file operations inside the directory fail with EROFS (see guard), so a
// controller that forgets to remount rw before it deletes a grant is caught.
const fs = require("node:fs");
const path = require("node:path");

const BASE_LINES = [
  "22 1 8:2 / / rw,relatime shared:1 - ext4 /dev/sda2 rw,errors=remount-ro",
  "23 22 0:21 / /run rw,nosuid,nodev,noexec,relatime shared:2 - tmpfs tmpfs rw,size=1638400k,mode=755,inode64",
  "24 23 0:22 / /run/lock rw,nosuid,nodev,noexec,relatime shared:3 - tmpfs tmpfs rw,size=5120k,inode64",
];

function makeFakeMountHost(dir, { onOp = () => {} } = {}) {
  const h = {
    dir, mounted: false, ro: false, sbRo: false,
    // Test knobs: a step set here fails (returns 32 like mount(8)) or throws; "sbStaysRw" makes the remount touch only the per-mount options (a bind-style
    // remount); "hideMount" makes the table not show the mount; "tableThrows" makes the table unreadable.
    fail: {}, throws: {}, sbStaysRw: false, hideMount: false, tableThrows: false, mountsReadOnly: false, extraLines: [], after: {}, calls: [],
  };
  const op = (name) => { h.calls.push(name); onOp(name); };
  h.mountTmpfs = (d) => {
    op("mount"); if (h.throws.mount) throw new Error("mount exploded"); if (h.fail.mount) return 32;
    if (d !== dir || h.mounted) return 32;
    h.mounted = true; h.ro = h.mountsReadOnly; h.sbRo = h.mountsReadOnly; if (h.after.mount) h.after.mount(h); return 0;
  };
  h.remount = (d, mode) => {
    op(`remount-${mode}`); if (h.throws[`remount-${mode}`]) throw new Error("remount exploded"); if (h.fail[`remount-${mode}`]) return 32;
    if (d !== dir || !h.mounted) return 32;
    h.ro = mode === "ro"; h.sbRo = h.sbStaysRw ? h.sbRo : h.ro; if (h.after[`remount-${mode}`]) h.after[`remount-${mode}`](h); return 0;
  };
  h.umount = (d) => {
    op("umount"); if (h.throws.umount) throw new Error("umount exploded"); if (h.fail.umount) return 32;
    if (d !== dir || !h.mounted) return 32;
    h.mounted = false; h.ro = false; h.sbRo = false; return 0;
  };
  h.mountinfo = () => {
    op("mountinfo"); if (h.tableThrows) throw new Error("no /proc");
    const lines = [...BASE_LINES];
    lines.push(...h.extraLines);
    if (h.mounted && !h.hideMount) lines.push(`36 24 0:31 / ${dir.replace(/ /g, "\\040")} ${h.ro ? "ro" : "rw"},nosuid,nodev,noexec,relatime shared:5 - tmpfs nusa-commissioning ${h.sbRo ? "ro" : "rw"},size=1024k,mode=755,inode64`);
    return `${lines.join("\n")}\n`;
  };
  // A reboot: a tmpfs does not survive it. The directory below stays as it was (empty).
  h.powerLoss = () => { h.mounted = false; h.ro = false; h.sbRo = false; };
  const inside = (f) => { const r = path.resolve(String(f)); return r === dir || r.startsWith(`${dir}${path.sep}`); };
  const erofs = () => Object.assign(new Error("EROFS: read-only file system"), { code: "EROFS" });
  // Wraps the controller's fs: any change inside the directory while the fake mount is read-only fails with EROFS.
  h.guard = (fsx) => ({
    ...fsx,
    openSync: (f, flags, mode) => { if (h.mounted && h.ro && inside(f) && typeof flags === "number" && (flags & (fs.constants.O_CREAT | fs.constants.O_WRONLY | fs.constants.O_RDWR))) throw erofs(); return fsx.openSync(f, flags, mode); },
    renameSync: (a, b) => { if (h.mounted && h.ro && (inside(a) || inside(b))) throw erofs(); return fsx.renameSync(a, b); },
    unlinkSync: (f) => { if (h.mounted && h.ro && inside(f)) throw erofs(); return fsx.unlinkSync(f); },
    writeFileSync: (f, ...a) => { if (h.mounted && h.ro && typeof f === "string" && inside(f)) throw erofs(); return fsx.writeFileSync(f, ...a); },
  });
  return h;
}
module.exports = { makeFakeMountHost, BASE_LINES };
