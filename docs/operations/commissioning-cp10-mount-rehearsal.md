# Host rehearsal record: H1 failed (CP10 order), H1b passed (CP11 order)

This file is the record of the owner's host rehearsals of 2026-12-03 and the procedure to repeat the passing one. Both rehearsals change nothing that matters: a scratch tmpfs at a throwaway path, looked at from inside the NUSA service, then removed. They do not restart any service, do not use `/run/nusa-commissioning`, and do not give any grant. Run each block by itself, as root on the NUSA host, and read the result before the next block.

## What they prove
The cloud only accepts a grant if its directory is a read-only mount in the service's own view of `/proc/self/mountinfo`, with `ro` in BOTH the mount options (field 6) and the superblock options (after ` - `). The service has its own mount namespace (`ProtectSystem=strict`). The controller's own proof reads the HOST view, so only a look from inside the service shows what the cloud will see.

## Record: H1 FAILED (the CP10 order: mount at the final path, write, remount ro)
Owner run, 2026-12-03. Host view (the controller's view), passes the rule:
```
ro,nosuid,nodev,noexec,relatime shared:446 - tmpfs nusa-scratch ro,size=1024k,mode=755,inode64
```
Inside `nusa.service`, refused by the cloud (mount options `rw`):
```
rw,nosuid,nodev,noexec,relatime shared:493 master:446 - tmpfs nusa-scratch ro,size=1024k,mode=755,inode64
```
Reason: the mount was propagated into the service's namespace while it was still read-write; the later remount made the shared superblock read-only but did not change the per-mount flag of the copy the service already had. The CP10 seal would have refused every grant at the cloud (fail closed, no orders). Result: the CP10 direct-mount order is superseded by CP11.

## Record: H1b PASSED (the CP11 order: stage, write, remount ro, then ONE bind)
Owner run, 2026-12-03: mount a tmpfs at a staging path, write a file, `mount -o remount,ro` the staging path, then `mount --bind <stage> <final>`. Host view of the final path:
```
ro,... shared:446 - tmpfs nusa-stage ro,...
```
Inside `nusa.service`, the final path:
```
ro,nosuid,nodev,noexec,relatime shared:510 master:446 - tmpfs nusa-stage ro,size=1024k,mode=755,inode64
```
`ro` in both lists: this passes the cloud's rule. (The staging mount itself is also propagated into the service, with a read-write mount flag and a read-only superblock. It lives at a path of its own, `/run/nusa-commissioning-stage`, which the cloud never reads, so it cannot affect the check.)

## What the controller does now (CP11)
1. Refuse unless `/run/nusa-commissioning` and `/run/nusa-commissioning-stage` are absent or empty real root-owned directories that are not mount points; create the stage `0700` and the final directory `0755`.
2. Mount the tmpfs on the STAGE path, write the nonce, the grant and the log record there, `mount -o remount,ro` the stage, and check ro/ro for the stage with the shared rule.
3. ONE plain `mount --bind <stage> /run/nusa-commissioning` of the already read-only mount. Never `-o bind,ro`, never a bind followed by a separate remount, no lazy unmount.
4. Read `/proc/self/mountinfo` again: the FINAL path must be ro/ro with the shared rule, safe, and show exactly the grant and the nonce with the expected bytes. Only then the order mode.
5. Unseal (stop, collect, expiry, gate denial, boot start gate, crash restart): unmount the final path first, remount the stage rw if needed, delete the grant and nonce files, unmount the stage, remove both directories. Anything that cannot be proven gone writes the stuck marker.

### The staging mount is visible in the service too
The staging tmpfs is ALSO visible inside the service namespace at `/run/nusa-commissioning-stage` (propagated while its mount flag was rw; its superblock is ro after the remount). It holds the same bytes as the final path, but the service user cannot write it (root-owned root directory, read-only superblock), and the cloud reads only `/run/nusa-commissioning`, so it is harmless to the grant check. The stage tmpfs root has mode 0755 because the bind shows the same root; the 0700 applies to the mountpoint directory underneath only.

## Steps to repeat H1b (reversible, scratch paths only)
1. Make the staging scratch mount and the target:
```
mkdir /run/nusa-cp11-stage /run/nusa-cp11-final
```
```
mount -t tmpfs -o nosuid,nodev,noexec,size=1m,mode=0755 nusa-stage /run/nusa-cp11-stage
```
2. Put a file in it, make it read-only, then bind it in ONE step:
```
echo test > /run/nusa-cp11-stage/probe
```
```
mount -o remount,ro /run/nusa-cp11-stage
```
```
mount --bind /run/nusa-cp11-stage /run/nusa-cp11-final
```
3. Host side:
```
grep nusa-cp11-final /proc/self/mountinfo
```
4. Inside the service's mount namespace:
```
sudo nsenter -t $(systemctl show -p MainPID --value nusa.service) -m grep nusa-cp11-final /proc/self/mountinfo
```
Read the one line. `ro` in both option lists (right after the path, and after ` - tmpfs nusa-stage`): PASS. Otherwise STOP and report the exact lines. If the service is not running (main pid 0), start nothing and report it.
5. Remove everything (always, even after a FAIL), final first and no lazy unmount:
```
umount /run/nusa-cp11-final
```
```
mount -o remount,rw /run/nusa-cp11-stage
```
```
rm /run/nusa-cp11-stage/probe
```
```
umount /run/nusa-cp11-stage
```
```
rmdir /run/nusa-cp11-final /run/nusa-cp11-stage
```
```
grep nusa-cp11 /proc/self/mountinfo
```
Expected after the cleanup: no output (also inside the service namespace). If a line remains, STOP and report it. Do not use `umount -l`.

## STOP rule
If the final path shows anything other than `ro` in both option lists inside the service namespace, STOP: no grant. The cloud's check is never made weaker. The first real grant is the final proof of the CP11 seal on the live host: the controller reads the final path's host view before it enters the order mode, and `nusa-control grant-status` shows `sealed`.

## If a command fails
- `mount` or `umount` fails: report the exact message and the output of `grep nusa-cp11 /proc/self/mountinfo`; do not retry with other options.
- `umount` says the target is busy: nothing uses it on purpose; wait a moment and try once more, then report.

## The stuck marker (`GRANT_MOUNT_STUCK`)
- What it is: the file `/var/lib/nusa-control/grant-mount-stuck`. It is written when an unseal could not prove that both mounts and the grant files are gone. It lives on disk, survives a reboot, and blocks every new grant, close-only included. `stop` and `collect` still work. `nusa-control grant-status` shows `mountStuck: true`. An unmount can fail with EBUSY if the cloud holds a file open; the result is this marker, never a wrong allow.
- Check (read-only):
```
nusa-control grant-status
```
```
grep nusa-commissioning /proc/self/mountinfo
```
```
ls -A /run/nusa-commissioning /run/nusa-commissioning-stage
```
- Safe to clear only when the second command prints nothing (neither the final path nor the stage is mounted), the third shows no `grant-*` or `commissioning-nonce*` file (or the directories are absent), and `grant-status` shows no grant. Otherwise run `nusa-control stop` first and check again. If a mount is left, unmount the final path first and the stage second, never lazily.
- Clear:
```
rm /var/lib/nusa-control/grant-mount-stuck
```
