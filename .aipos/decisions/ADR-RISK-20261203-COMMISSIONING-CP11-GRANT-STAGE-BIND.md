# ADR-RISK-20261203-COMMISSIONING-CP11-GRANT-STAGE-BIND

## Status
Proposed (draft PR; needs a non-author review of the exact head). PAPER only. liveAuthority NONE, productionMutationAllowed false, aiAuthority ZERO_AUTHORITY, realOrderAuthority false. Fail closed. Release-path-sensitive (controller change). Supersedes the direct-mount ORDER of ADR-RISK-20261203-COMMISSIONING-CP10-GRANT-MOUNT; the rest of CP10 (unseal triggers, stuck marker, refusal codes, shared rule, injected mount host) stays.

## Context
The owner's host rehearsal H1 (2026-12-03) showed that a tmpfs mounted at the grant directory, filled and then remounted read-only appears inside `nusa.service` with mount options `rw` and superblock options `ro` (the mount was propagated while it was still read-write). The cloud's rule (`ro` in both) would refuse every grant. Rehearsal H1b showed that a tmpfs made read-only on a staging path and then bound with `mount --bind` appears as `ro`/`ro` in the host view and in the service namespace.

## Decision
- The root controller mounts the tmpfs on a private stage path `/run/nusa-commissioning-stage` (`0700`), writes the log record, nonce and grant there, remounts the stage read-only, verifies ro/ro for the stage, then runs ONE plain `mount --bind <stage> /run/nusa-commissioning` (final directory created `0755`, root-owned, only as the bind target). It reads `/proc/self/mountinfo`, applies the shared rule to the FINAL path, checks the directory and that exactly the grant and nonce are visible with the expected bytes, and only then enters the order mode.
- Never a bind followed by a separate remount, never `-o bind,ro`, never a mount of the final path itself, never a lazy unmount. The bind is built as fixed absolute-path arguments without a shell.
- Unseal order: unmount the final path, remount the stage rw if needed, delete the grant and nonce files, unmount the stage, remove both directories. Anything that cannot be proven gone writes the existing stuck marker (`GRANT_MOUNT_STUCK`); `stop` and `collect` always work. The `stop` fallback of `nusa-control.sh` does the same in the same order.
- The cloud's check, its grant directory constant and every refusal and cap are unchanged; the shared rule is unchanged.
- The seal verifies only the host view (all the controller can read); the tests model the service view as well (a mount created rw and remounted ro keeps `rw` there; a bind of a ro mount is ro/ro) and assert the final path passes the shared rule in both views.
- Rejected: relaxing the cloud's check, a unit drop-in (`BindReadOnlyPaths=`), remounting after the bind (the service view would keep `rw`).

## Consequences
Orders stay OFF by default; with no grant there is no stage mount, no bind and no directory. The stage mount is also propagated to the service namespace (rw mount flag, ro superblock) at a path the cloud never reads. The owner re-stages and re-runs `install.sh --upgrade-controller` with the new manifest sha256 (computed at the merged commit) before the first grant; the first grant on the live host is the final proof of the seal.

## Staging mount visibility
The staging tmpfs is ALSO visible inside the service namespace at `/run/nusa-commissioning-stage` (propagated while its mount flag was rw; its superblock is ro after the remount). It holds the same bytes as the final path, but the service user cannot write it (root-owned root directory, read-only superblock), and the cloud reads only `/run/nusa-commissioning`, so it is harmless to the grant check. The stage tmpfs root has mode 0755 because the bind shows the same root; the 0700 applies to the mountpoint directory underneath only.
