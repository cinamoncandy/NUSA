"use strict";
// A fake mount host for the grant directory (CP10, extended by CP11 with a staging mount and a bind). It stands in for mount, remount, bind, umount and
// /proc/self/mountinfo on real temp directories: no real mount, no root, no network. It writes REAL kernel-format mountinfo lines, so the controller's own
// rule (and the cloud's) read what they read on the host. While a fake mount is read-only, the controller's file operations inside that directory fail with
// EROFS (see guard), so a controller that forgets to remount rw before it deletes a grant is caught.
//
// CP11 models the two facts the owner measured on 2026-12-03:
//   H1  a mount that was created read-write and remounted read-only LATER keeps mount-option "rw" in the service namespace (the mount was propagated while
//       it was still rw); only the superblock shows "ro" there.  -> per-mount `svcRo` is fixed when the mount is created and a remount does not change it.
//   H1b a bind of a mount that is ALREADY read-only (mount and superblock) is "ro" and "ro" in both the host view and the service view.
//       -> a bind copies the source's CURRENT per-mount flag as both its host and its service flag, and shares the source's superblock.
// Audit list, the exact option strings the owner measured on 2026-12-03 (mount ids normalised):
//   H1  host    : `ro,nosuid,nodev,noexec,relatime shared:446 - tmpfs nusa-scratch ro,size=1024k,mode=755,inode64`
//   H1  service : `rw,nosuid,nodev,noexec,relatime shared:493 master:446 - tmpfs nusa-scratch ro,size=1024k,mode=755,inode64`   (modelled by svcRo fixed at creation)
//   H1b host    : `ro,... shared:446 - tmpfs nusa-stage ro,...`
//   H1b service : `ro,nosuid,nodev,noexec,relatime shared:510 master:446 - tmpfs nusa-stage ro,size=1024k,mode=755,inode64`     (modelled by bind copying the source's current flag)
// Modelled: svcRo fixed at mount creation; remount changes host flag and shared superblock only; bind = source flag + shared superblock; umount of the stage
// destroys its files unless the bind still shows them. NOT modelled: propagation timing, EBUSY from open files, real file visibility (the bind copies files).
// `mountinfo()` is the HOST view (what the controller reads); `mountinfoService()` is the view inside nusa.service (what the cloud reads).
const fs = require("node:fs");
const path = require("node:path");

const BASE_LINES = [
  "22 1 8:2 / / rw,relatime shared:1 - ext4 /dev/sda2 rw,errors=remount-ro",
  "23 22 0:21 / /run rw,nosuid,nodev,noexec,relatime shared:2 - tmpfs tmpfs rw,size=1638400k,mode=755,inode64",
  "24 23 0:22 / /run/lock rw,nosuid,nodev,noexec,relatime shared:3 - tmpfs tmpfs rw,size=5120k,inode64",
];

// `dir` is the FINAL grant directory (the bind target); the stage is its sibling `${dir}-stage` (the controller derives the same name).
function makeFakeMountHost(dir, { onOp = () => {}, stageDir = `${dir}-stage` } = {}) {
  const mounts = { final: null, stage: null }; // each: { ro, svcRo, sb: { ro }, id }
  let nextId = 36;
  const slotOf = (d) => (d === dir ? "final" : d === stageDir ? "stage" : null);
  const h = {
    dir, stageDir,
    // Test knobs: a step set here fails (returns 32 like mount(8)) or throws; "sbStaysRw" makes the remount touch only the per-mount options (a bind-style
    // remount); "hideMount" makes the table not show the mounts; "tableThrows" makes the table unreadable.
    fail: {}, throws: {}, sbStaysRw: false, hideMount: false, tableThrows: false, mountsReadOnly: false, extraLines: [], after: {}, calls: [],
    // Every mount command with the state it saw, so a test can prove WHEN something happened (a bind of a mount that was ro/ro, a grant visible only afterwards).
    events: [],
  };
  const op = (name) => { h.calls.push(name); onOp(name); };
  const copyFiles = (from, to) => { for (const n of fs.readdirSync(from)) { const t = path.join(to, n); fs.copyFileSync(path.join(from, n), t); fs.chmodSync(t, fs.statSync(path.join(from, n)).mode & 0o777); } };
  const clearFiles = (d) => { try { for (const n of fs.readdirSync(d)) fs.rmSync(path.join(d, n), { force: true }); } catch { /* the directory is gone */ } };
  h.mountTmpfs = (d) => {
    op("mount"); if (h.throws.mount) throw new Error("mount exploded"); if (h.fail.mount) return 32;
    const k = slotOf(d);
    if (k === null || mounts[k]) return 32;
    // The tmpfs is created read-write unless the knob says otherwise; its service-view flag is fixed NOW (H1).
    mounts[k] = { ro: h.mountsReadOnly, svcRo: h.mountsReadOnly, sb: { ro: h.mountsReadOnly }, id: (nextId += 1) };
    h.events.push({ op: "mount", at: k, ro: mounts[k].ro });
    if (h.after.mount) h.after.mount(h); return 0;
  };
  h.remount = (d, mode) => {
    op(`remount-${mode}`); if (h.throws[`remount-${mode}`]) throw new Error("remount exploded"); if (h.fail[`remount-${mode}`]) return 32;
    const k = slotOf(d);
    if (k === null || !mounts[k]) return 32;
    const m = mounts[k];
    m.ro = mode === "ro"; if (!h.sbStaysRw) m.sb.ro = m.ro; // H1: m.svcRo is NOT touched by a remount
    h.events.push({ op: `remount-${mode}`, at: k });
    if (h.after[`remount-${mode}`]) h.after[`remount-${mode}`](h); return 0;
  };
  // ONE plain bind of an existing mount (H1b): the new mount carries the source's current per-mount flag and shares its superblock.
  h.bind = (src, dst) => {
    op("bind"); if (h.throws.bind) throw new Error("bind exploded"); if (h.fail.bind) return 32;
    const ks = slotOf(src); const kd = slotOf(dst);
    if (ks === null || kd === null || ks === kd || !mounts[ks] || mounts[kd]) return 32;
    const s = mounts[ks];
    mounts[kd] = { ro: s.ro, svcRo: s.ro, sb: s.sb, id: (nextId += 1), boundFrom: ks };
    h.events.push({ op: "bind", from: ks, to: kd, srcRo: s.ro, srcSbRo: s.sb.ro, filesVisible: fs.readdirSync(src).length, dstFilesBefore: fs.readdirSync(dst).length });
    try { copyFiles(src, dst); } catch { /* the fake mirrors what the source shows */ }
    if (h.after.bind) h.after.bind(h); return 0;
  };
  h.umount = (d) => {
    op("umount"); if (h.throws.umount) throw new Error("umount exploded"); if (h.fail.umount) return 32;
    const k = slotOf(d);
    if (k === null || !mounts[k]) return 32;
    h.events.push({ op: "umount", at: k, finalBound: k === "stage" && !!mounts.final });
    // The tmpfs contents are reachable only through its mounts: leaving the stage destroys them (unless the final bind still shows them); leaving the final hides the copy.
    if (k === "final") clearFiles(dir);
    if (k === "stage" && !(mounts.final && mounts.final.boundFrom === "stage")) clearFiles(stageDir);
    mounts[k] = null; if (h.after.umount) h.after.umount(h); return 0;
  };
  const line = (k, view) => {
    const m = mounts[k]; const d = (k === "final" ? dir : stageDir).replace(/ /g, "\\040");
    const mo = (view === "service" ? m.svcRo : m.ro) ? "ro" : "rw";
    return `${m.id} 24 0:${m.boundFrom ? 31 : 31 + m.id} / ${d} ${mo},nosuid,nodev,noexec,relatime shared:${m.id} - tmpfs nusa-commissioning ${m.sb.ro ? "ro" : "rw"},size=1024k,mode=755,inode64`;
  };
  const table = (view) => {
    const lines = [...BASE_LINES, ...h.extraLines];
    if (!h.hideMount) for (const k of ["stage", "final"]) if (mounts[k]) lines.push(line(k, view));
    return `${lines.join("\n")}\n`;
  };
  h.mountinfo = () => { op("mountinfo"); if (h.tableThrows) throw new Error("no /proc"); return table("host"); };
  h.mountinfoService = () => table("service"); // not an op: nobody in the controller reads it; the tests read it
  // Back-compat views over the FINAL mount (the grant directory the cloud reads) and "anything mounted" for the old assertions.
  Object.defineProperties(h, {
    mounted: { get: () => !!(mounts.final || mounts.stage), set: (v) => { if (v) { mounts.final = mounts.final || { ro: false, svcRo: false, sb: { ro: false }, id: (nextId += 1) }; } else { mounts.final = null; mounts.stage = null; } } },
    stageMounted: { get: () => !!mounts.stage },
    finalMounted: { get: () => !!mounts.final },
    ro: { get: () => !!(mounts.final && mounts.final.ro), set: (v) => { if (mounts.final) mounts.final.ro = v; } },
    sbRo: { get: () => !!(mounts.final && mounts.final.sb.ro), set: (v) => { if (mounts.final) mounts.final.sb.ro = v; } },
    mountsRaw: { get: () => mounts },
  });
  // A reboot: a tmpfs does not survive it. The directories below stay as they were (empty).
  h.powerLoss = () => { mounts.final = null; mounts.stage = null; clearFiles(dir); clearFiles(stageDir); };
  const inside = (root, f) => { const r = path.resolve(String(f)); return r === root || r.startsWith(`${root}${path.sep}`); };
  const roAt = (f) => (mounts.stage && mounts.stage.ro && inside(stageDir, f)) || (mounts.final && mounts.final.ro && inside(dir, f));
  const erofs = () => Object.assign(new Error("EROFS: read-only file system"), { code: "EROFS" });
  // Wraps the controller's fs: any change inside a directory while the fake mount on it is read-only fails with EROFS. A delete in the stage is mirrored
  // into the final directory while the bind is up (they show the same tmpfs).
  h.guard = (fsx) => ({
    ...fsx,
    openSync: (f, flags, mode) => { if (roAt(f) && typeof flags === "number" && (flags & (fs.constants.O_CREAT | fs.constants.O_WRONLY | fs.constants.O_RDWR))) throw erofs(); return fsx.openSync(f, flags, mode); },
    renameSync: (a, b) => { if (roAt(a) || roAt(b)) throw erofs(); return fsx.renameSync(a, b); },
    unlinkSync: (f) => {
      if (roAt(f)) throw erofs();
      const r = fsx.unlinkSync(f);
      if (mounts.final && mounts.final.boundFrom === "stage" && inside(stageDir, f)) { try { fs.unlinkSync(path.join(dir, path.basename(String(f)))); } catch { /* not there */ } }
      return r;
    },
    writeFileSync: (f, ...a) => { if (typeof f === "string" && roAt(f)) throw erofs(); return fsx.writeFileSync(f, ...a); },
  });
  return h;
}
module.exports = { makeFakeMountHost, BASE_LINES };
