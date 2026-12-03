# ADR-RISK-20261203-COMMISSIONING-CP10-GRANT-MOUNT

## Status
Superseded in part by ADR-RISK-20261203-COMMISSIONING-CP11-GRANT-STAGE-BIND: host rehearsal H1 showed the direct mount at the grant directory is `rw`/`ro` inside the service, so the seal order is now stage, remount ro, one bind (CP11). Everything else below stays.

Proposed (draft PR; needs a non-author review of the exact head). PAPER only. liveAuthority NONE, productionMutationAllowed false, aiAuthority ZERO_AUTHORITY, realOrderAuthority false. Fail closed. Release-path-sensitive (controller change).

## Context
The first commissioning grant was refused `GRANT_DIR_UNSAFE`: `/run/nusa-commissioning` did not exist. Nothing in the repository creates or mounts it. The cloud accepts a grant only when the best mount of its directory has `ro` in the per-mount options and in the superblock options; a plain directory, a systemd bind or `ProtectSystem=strict` cannot satisfy both.

## Decision
- Option A (host side): the root controller creates the directory, mounts a small tmpfs (`nosuid,nodev,noexec,size=1m,mode=0755`), writes the log, nonce and grant, remounts read-only, reads `/proc/self/mountinfo` and applies the cloud's rule before it reports success. Any failure from the mount on undoes everything (remove grant, remount rw, unmount) or leaves an unsealed-state marker and refuses every later grant (`GRANT_MOUNT_STUCK`).
- Unseal on stop, collect, expiry, gate denial, boot start gate and crash restart, and in the stop fallback of the shell entry point.
- The rule has two copies (cloud TypeScript, controller JavaScript) because the install manifest lists exactly two controller files; a test holds them identical.
- Mount, remount, umount and the mount table are injected, so every step and every crash point runs on a fake host.
- A failed remount-to-rw is not stuck by itself: the unmount that follows destroys the whole tmpfs. Stuck means the mount, or a file below it, could not be shown to be gone.
- Rejected: option B (relaxing or special-casing the cloud's check), a unit-level mount (needs its own work order after the host rehearsal H1).

## Consequences
Orders stay OFF by default; no mount exists without a grant. The owner re-stages and re-installs the controller (new manifest hash) and runs rehearsal H1 before the first grant. If H1 shows the mount is not `ro`/`ro` inside the service's mount namespace, the first grant waits for a follow-up work order.


Note (CP10 review): the controller's own `ro`/`ro` proof runs in the HOST mount namespace and passes even if H1 fails; only H1 shows what `nusa.service` sees. Likely failure: the remount to `ro` changes the shared superblock, but the per-mount `ro` flag may not propagate into the service's slave copy (mount `rw`, superblock `ro`), which the cloud correctly refuses (fail closed). Rule: anything other than `ro`/`ro` inside the service namespace means STOP; the follow-up is a separate work order (for example a `BindReadOnlyPaths=` drop-in or a staging mount plus a one-step read-only bind), never a weaker cloud check. An unmount can fail with EBUSY if the cloud holds a file open; that ends in the stuck marker, never a wrong allow.
