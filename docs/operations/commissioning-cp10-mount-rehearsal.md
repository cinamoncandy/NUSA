# CP10 host rehearsal H1 (owner-run, reversible)

This rehearsal changes nothing that matters: it makes a scratch tmpfs at a throwaway path, looks at it from inside the NUSA service, and removes it. It does not restart any service, does not use `/run/nusa-commissioning`, and does not give any grant. Run each block by itself, as root on the NUSA host, and read the result before the next block.

## What it proves
The cloud only accepts a grant if its directory is a read-only mount in the service's own view of `/proc/self/mountinfo`, with `ro` in BOTH the mount options and the superblock options. The service has its own mount namespace (`ProtectSystem=strict`). This shows whether a mount made by the controller, then remounted read-only, looks like that from inside the service.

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
Expected after the cleanup: no output.

## STOP rule
If step 4 does not show `ro` in both option lists inside the service namespace, stop and report the exact lines of steps 3 and 4. Do not install anything, do not give a grant, and do not change the unit yourself. A follow-up work order decides a unit drop-in; the cloud's check is never made weaker.

## If a command fails
- `mount` or `umount` fails: report the exact message and the output of `grep nusa-cp10-scratch /proc/self/mountinfo`; do not retry with other options.
- `umount` says the target is busy: nothing uses it on purpose; wait a moment and try once more, then report.
