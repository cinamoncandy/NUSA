# CP10 host rehearsal H1 (owner-run, reversible)

This rehearsal changes nothing that matters: it makes a scratch tmpfs at a throwaway path, looks at it from inside the NUSA service, and removes it. It does not restart any service, does not use `/run/nusa-commissioning`, and does not give any grant. Run each block by itself, as root on the NUSA host, and read the result before the next block.

## What it proves
The cloud only accepts a grant if its directory is a read-only mount in the service's own view of `/proc/self/mountinfo`, with `ro` in BOTH the mount options and the superblock options. The service has its own mount namespace (`ProtectSystem=strict`). This shows whether a mount made by the controller, then remounted read-only, looks like that from inside the service.

## Important: what the controller's own proof does and does not show
The controller checks `ro`/`ro` in the HOST mount namespace, and that check passes even if H1 fails. Only H1 shows what `nusa.service` sees. Likely failure: a remount to `ro` changes the shared superblock, but the per-mount `ro` flag may not propagate into the service's slave copy of the mount. The service would then see mount `rw` plus superblock `ro`, which the cloud correctly refuses (fail closed, no orders).

## Steps
1. Make the scratch mount (a new path, not `/run/nusa-commissioning`):
```
mkdir /run/nusa-cp10-scratch
```
```
mount -t tmpfs -o nosuid,nodev,noexec,size=1m,mode=0755 nusa-scratch /run/nusa-cp10-scratch
```
2. Put a file in it, then make it read-only (this is the same order the controller uses):
```
echo test > /run/nusa-cp10-scratch/probe
```
```
mount -o remount,ro /run/nusa-cp10-scratch
```
3. Look from the host side:
```
grep nusa-cp10-scratch /proc/self/mountinfo
```
Expected: one line. Before ` - ` the options contain `ro`, and after ` - tmpfs nusa-scratch` the options contain `ro` too.
4. Look from inside the service's mount namespace:
```
sudo nsenter -t $(systemctl show -p MainPID --value nusa.service) -m grep nusa-cp10-scratch /proc/self/mountinfo
```
Read the one line. It has two option lists: the first is right after the device numbers and the path (the mount options), the second is after the ` - ` separator and the file system name (the superblock options).
- Both contain `ro`: PASS. The real mount path works under the service's settings.
- Only the second contains `ro` (the first says `rw`), or no line at all: FAIL.
- The command prints nothing and says the main pid is 0: the service is not running; start nothing, report it.
5. Remove the scratch mount (always do this, even after a FAIL):
```
umount /run/nusa-cp10-scratch
```
```
rmdir /run/nusa-cp10-scratch
```
```
grep nusa-cp10-scratch /proc/self/mountinfo
```
Expected after the cleanup: no output. Then check inside the service namespace too:
```
sudo nsenter -t $(systemctl show -p MainPID --value nusa.service) -m grep nusa-cp10-scratch /proc/self/mountinfo
```
Expected: no output. If a line remains (the copy there may stay busy), STOP and report the line. Do not use a lazy unmount (`umount -l`).

## STOP rule
Decision rule: if H1 shows anything other than `ro` in both option lists inside the service namespace, STOP. The follow-up is a separate work order (for example a `BindReadOnlyPaths=` service drop-in, or a staging mount plus a one-step read-only bind), never a weaker cloud check.

If step 4 does not show `ro` in both option lists inside the service namespace, stop and report the exact lines of steps 3 and 4. Do not install anything, do not give a grant, and do not change the unit yourself. A follow-up work order decides a unit drop-in; the cloud's check is never made weaker.

## If a command fails
- `mount` or `umount` fails: report the exact message and the output of `grep nusa-cp10-scratch /proc/self/mountinfo`; do not retry with other options.
- `umount` says the target is busy: nothing uses it on purpose; wait a moment and try once more, then report.

## The stuck marker (`GRANT_MOUNT_STUCK`)
- What it is: the file `/var/lib/nusa-control/grant-mount-stuck`. It is written when an unseal could not prove that the mount and the grant files are gone. It lives on disk, survives a reboot, and blocks every new grant, close-only included. `stop` and `collect` still work. `nusa-control grant-status` shows `mountStuck: true`. An unmount can fail with EBUSY if the cloud holds a file open; the result is this marker, never a wrong allow.
- Check (read-only):
```
nusa-control grant-status
```
```
grep nusa-commissioning /proc/self/mountinfo
```
```
ls -A /run/nusa-commissioning
```
- Safe to clear only when the second command prints nothing (no mount), the third shows no `grant-*` or `commissioning-nonce*` file (or the directory is absent), and `grant-status` shows no grant. Otherwise run `nusa-control stop` first and check again.
- Clear:
```
rm /var/lib/nusa-control/grant-mount-stuck
```
