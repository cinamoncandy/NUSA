# Oracle PAPER Operations Runbook

> **Naming note (2026-12-12):** The PAPER host runs on Datascale (runner label `nusa-paper-host`). O2 renamed the active workflows to `PAPER Host Release` (`.github/workflows/paper-host-release.yml`), `PAPER Host Diagnose` (`paper-host-diagnose.yml`) and `PAPER Host Forward Records Export` (`paper-host-forward-records.yml`). The `deploy/oracle/` directory, helper paths, and this historical runbook filename retain legacy names. Read "Oracle host" in those paths as "the PAPER host".

This runbook deploys the NUSA Cloud runtime to an Oracle Linux host while preserving the current PAPER/read-only safety boundary. It does **not** authorize LIVE trading, private broker mutation, credential expansion, automatic data restore, or Evidence mutation.

## Invariants

- Service user/group: `nusa:nusa`; never root.
- Dashboard bind: `127.0.0.1` or `localhost` only.
- `/health`: unauthenticated liveness only.
- `/ready`: authenticated readiness; all checks must be true before a release is accepted.
- Dashboard token: at least 32 UTF-8 bytes; generated token material is never printed.
- Runtime database and backups live outside `/opt/nusa/current`.
- Releases are immutable directories under `/opt/nusa/releases/<full-commit-sha>`.
- `/opt/nusa/current` is an atomic symlink.
- `productionMutationAllowed=false`; no deploy step changes execution authority.

## Host layout

```text
/etc/nusa/cloud-runtime.env        root:nusa 0640
/etc/systemd/system/nusa.service  root:root 0644
/etc/systemd/system/nusa-research.service root:root 0644
/etc/systemd/system/nusa-research.timer root:root 0644
/etc/systemd/system/nusa-autopilot.service root:root 0644   (only for a release that still ships it; Autopilot is retired by deploy/oracle/autopilot-retired)
/opt/nusa/releases/<sha>/          immutable release
/opt/nusa/current -> releases/...  atomic symlink
/var/lib/nusa/                     nusa:nusa persistent state
/var/backups/nusa/                 nusa:nusa backup snapshots
```

The manual `PAPER Host Release` workflow requires an online, dedicated repository runner
with the `nusa-paper-host` label on this host. Run it as an unprivileged account separate from
`nusa`; do not use the Codex development runner. Install the reviewed
`deploy/oracle/nusa-release-step.sh` as root-owned mode `0755` at
`/opt/nusa/bin/nusa-release-step`, outside the release tree, and grant that runner account
passwordless sudo for that exact helper only. A missing runner leaves dispatches queued without
deploying anything. The workflow builds on GitHub-hosted Linux and verifies the built archive's
SHA-256. Before backup or other release mutation, it also requires the installed `/opt/nusa/bin/nusa-release-step`
to be byte-for-byte identical to `deploy/oracle/nusa-release-step.sh` from the exact reviewed bundle. If that helper
source changed, install the reviewed root-owned helper first; never let the release tree replace its own privileged
helper. Only then may the host back up, stage, switch, restart, and check readiness. Never build the repository on
the 1 GB PAPER host as part of a release.

Create the service user and persistent directories with the least privileges required by your host policy. The helper installs all four units from the exact staged release; do not copy units from a dirty checkout.

## Environment and token rotation

The minimum environment file is:

```text
NUSA_CLOUD_DASHBOARD_PORT=3000
NUSA_CLOUD_DASHBOARD_HOST=127.0.0.1
NUSA_CLOUD_STATE_DB_PATH=/var/lib/nusa/cloud-state.db
NUSA_CLOUD_DASHBOARD_TOKEN=<secret>
NUSA_AUTOPILOT_RUNTIME_ENDPOINT=https://<canonical-autopilot-worker>/scheduled/run
NUSA_AUTOPILOT_RUNTIME_TOKEN=<secret>
NUSA_AUTOPILOT_STATE_PATH=/var/lib/nusa/autopilot/runtime-state.json
NUSA_AUTOPILOT_INTERVAL_MS=60000
NUSA_AUTOPILOT_MAX_ATTEMPTS=3
```

Generate or rotate the secret atomically with:

```bash
sudo -u root node scripts/generate-dashboard-token.js
```

The script writes mode `0640`, prints only metadata, and reports `restartRequired=true`. Restart the service after rotation; there is deliberately no old-token grace period.

## Backup

Before a release switch:

```bash
sudo /opt/nusa/bin/nusa-release-step backup
```

Before this command, `/opt/nusa/bin/nusa-release-step` must be installed from and byte-identical to the exact reviewed protected-main source used by the release. Device selection is implemented inside that root-owned helper; it does not execute a not-yet-staged release-owned resolver. The helper allows only ext4/xfs state and backup filesystems that resolve to the same single backing disk, and fails closed on unsupported or ambiguous topology. It runs the existing `scripts/sqlite-backup.js` SQLite `VACUUM INTO` backup inside a transient systemd cgroup capped at **16,777,216 B/s (16 MiB/s) for both reads and writes**, with low CPU priority, then preserves `PRAGMA integrity_check`, SHA-256 sidecars, and calendar-bucket retention. The cap is one named, checked constant bounded to 1–64 MiB/s; the old 1 MiB/s cap was sized for the former 1 GiB host, while the current Datascale host has 7.8 GiB RAM and 4 CPUs. The `nice -n 19` priority and transient systemd scope are unchanged. The cap remains hard and there is no uncapped fallback. At the reported 3.8 GiB database size, one full pass is about 4 minutes at the cap; copying and verification are estimated at about 12 minutes total, not a runtime measurement or guarantee. Actual duration depends on disk throughput and concurrent workload. The workflow keeps its existing 180-minute backup step and 190-minute job timeouts and keeps stage/preflight/activation in a separate shorter job so a slow backup cannot terminate a switched-but-unproven release.

### Install a reviewed helper before the next release

The helper is root-owned and is not replaced by the release bundle. After the implementation PR has passed independent review and is merged, install the reviewed helper manually **before the next release**, with no release workflow running. Use the exact protected-main SHA planned for the next release and the helper SHA-256 recorded in that PR. `RELEASE_SOURCE_SHA` must equal the current `origin/main` tip at installation time. If protected `main` advances between merge and helper installation, stop and repeat with the new tip SHA, extracting the helper from that exact commit and recomputing its SHA-256. If its bytes or hash differ from the reviewed helper, stop for a fresh review; never pair an old helper hash with a new source SHA. Do not copy the helper from a mutable branch or working tree.

From a clean repository checkout, set the two values from the reviewed PR and verify that the selected release source is still the protected-main tip:

```bash
set -euo pipefail
RELEASE_SOURCE_SHA='<full 40-character source_sha for the next release>'
EXPECTED_HELPER_SHA='<64-character helper SHA-256 recorded in the reviewed PR>'
[[ "$RELEASE_SOURCE_SHA" =~ ^[0-9a-f]{40}$ ]]
[[ "$EXPECTED_HELPER_SHA" =~ ^[0-9a-f]{64}$ ]]
git fetch origin main
test "$(git rev-parse origin/main)" = "$RELEASE_SOURCE_SHA"
git merge-base --is-ancestor "$RELEASE_SOURCE_SHA" origin/main
helper_tmp="$(mktemp)"
trap 'rm -f "$helper_tmp"' EXIT
git show "${RELEASE_SOURCE_SHA}:deploy/oracle/nusa-release-step.sh" > "$helper_tmp"
printf '%s  %s\n' "$EXPECTED_HELPER_SHA" "$helper_tmp" | sha256sum --check

# Preserve the currently installed helper and its SHA as root-owned rollback material first.
LIVE_HELPER=/opt/nusa/bin/nusa-release-step
ROLLBACK_DIR=/root/nusa-release-step-backups
sudo test ! -L "$ROLLBACK_DIR"
sudo install -d -o root -g root -m 0700 -- "$ROLLBACK_DIR"
test "$(sudo stat -c '%u:%g:%a' -- "$ROLLBACK_DIR")" = "0:0:700"
sudo test -f "$LIVE_HELPER"
sudo test ! -L "$LIVE_HELPER"
test "$(sudo stat -c '%u:%g:%a' -- "$LIVE_HELPER")" = "0:0:755"
OLD_HELPER_SHA="$(sudo sha256sum -- "$LIVE_HELPER" | awk '{print $1}')"
[[ "$OLD_HELPER_SHA" =~ ^[0-9a-f]{64}$ ]]
ROLLBACK_HELPER="${ROLLBACK_DIR}/nusa-release-step-${OLD_HELPER_SHA}-$(date -u +%Y%m%dT%H%M%SZ)"
ROLLBACK_SHA_FILE="${ROLLBACK_HELPER}.sha256"
sudo test ! -e "$ROLLBACK_HELPER"
sudo test ! -e "$ROLLBACK_SHA_FILE"
sudo install -o root -g root -m 0755 -- "$LIVE_HELPER" "$ROLLBACK_HELPER"
printf '%s  %s\n' "$OLD_HELPER_SHA" "$ROLLBACK_HELPER" | sudo tee "$ROLLBACK_SHA_FILE" >/dev/null
sudo chown root:root -- "$ROLLBACK_SHA_FILE"
sudo chmod 0600 -- "$ROLLBACK_SHA_FILE"
test "$(sudo stat -c '%u:%g:%a' -- "$ROLLBACK_HELPER")" = "0:0:755"
test "$(sudo stat -c '%u:%g:%a' -- "$ROLLBACK_SHA_FILE")" = "0:0:600"
sudo sha256sum --check "$ROLLBACK_SHA_FILE"
sudo cmp --silent "$LIVE_HELPER" "$ROLLBACK_HELPER"

# Only after the old helper and its digest are safely preserved, install the reviewed helper.
git fetch origin main
test "$(git rev-parse origin/main)" = "$RELEASE_SOURCE_SHA"
sudo install -o root -g root -m 0755 -- "$helper_tmp" "$LIVE_HELPER"
printf '%s  %s\n' "$EXPECTED_HELPER_SHA" "$LIVE_HELPER" | sudo sha256sum --check
sudo cmp --silent "$helper_tmp" "$LIVE_HELPER"
```

Stop if either digest check or `cmp` fails, if main moved, or if another release is active. The normal workflow independently compares the installed helper with the exact release source before backup; do not bypass that proof. This installation step changes only the root-owned helper and does not back up state, stage or activate a release, restart services, or change execution authority.

### Roll back a helper replacement

If the new helper's digest or byte comparison fails, stop before any release workflow or backup and restore the saved helper. Use the exact paths and SHA recorded by the preservation step above. The backup directory, saved helper, and SHA file must still have the recorded root ownership and modes; if any check fails, stop and obtain owner help rather than copying an unverified file.

```bash
set -euo pipefail
LIVE_HELPER=/opt/nusa/bin/nusa-release-step
ROLLBACK_HELPER='<exact saved path printed by the preservation step>'
ROLLBACK_SHA_FILE="${ROLLBACK_HELPER}.sha256"
OLD_HELPER_SHA='<64-character SHA recorded before replacement>'
[[ "$OLD_HELPER_SHA" =~ ^[0-9a-f]{64}$ ]]
test "$(sudo stat -c '%u:%g:%a' -- /root/nusa-release-step-backups)" = "0:0:700"
test "$(sudo stat -c '%u:%g:%a' -- "$ROLLBACK_HELPER")" = "0:0:755"
test "$(sudo stat -c '%u:%g:%a' -- "$ROLLBACK_SHA_FILE")" = "0:0:600"
sudo sha256sum --check "$ROLLBACK_SHA_FILE"
sudo install -o root -g root -m 0755 -- "$ROLLBACK_HELPER" "$LIVE_HELPER"
printf '%s  %s\n' "$OLD_HELPER_SHA" "$LIVE_HELPER" | sudo sha256sum --check
sudo cmp --silent "$ROLLBACK_HELPER" "$LIVE_HELPER"
test "$(sudo stat -c '%u:%g:%a' -- "$LIVE_HELPER")" = "0:0:755"
```

If the restored helper does not match both the saved SHA and bytes, stop. Do not run a backup or release until the owner has verified and resolved the helper state.

The build job publishes a separate `nusa-paper-release-helper` artifact and its SHA-256 from the same exact source checkout. Before backup, the host downloads only that helper file, verifies its digest, and compares it byte-for-byte with the installed root-owned helper. The full release bundle is downloaded and verified only in the separate release job; backup preparation does not extract it. This avoids consuming the backup window with a full source/dependency tree extraction.

Verify that the command reports `status=PASS` before continuing.

## Bounded release disk hygiene

When root disk pressure is high, use the privileged helper rather than ad-hoc wildcard deletion:

```bash
sudo /opt/nusa/bin/nusa-release-step prune
```

The prune operation validates every direct child of `/opt/nusa/releases` as a real 40-hex release directory before deleting anything. It always preserves the active release and the rollback release recorded in `.previous-release`, and retains no additional superseded release (`RELEASE_RETENTION=0`). The host previously retained two extras, but an observed 2026-10-17 release had four 1.6 GB trees, an 88% idle root baseline, and 93% staging pressure. One-generation rollback remains intact while superseded source remains recoverable from GitHub. It never touches `/var/lib/nusa` or `/var/backups/nusa`.

## Preflight validation

Run both checks from the release tree:

```bash
node scripts/host-security-validate.js
sudo node scripts/oracle-validate.js
```

`oracle-validate` fails closed if the environment file, backup directory, service unit, localhost binding, token strength, persistent database location, or current symlink contract is invalid.

## When to dispatch the release workflow
The workflow verifies that the requested source is the current protected main three times: when the build job
starts, at the start of the host job before download, and immediately before activation after backup/staging/preflight.
A merge that lands before the final check therefore fails closed instead of activating a stale release. To avoid wasted
releases:
1. Dispatch only when no merge is queued or in flight, and take `source_sha` from the current main tip.
2. Wait for the post-merge `CI` push run on that exact SHA to be green; the workflow requires it and fails otherwise.
3. If main moved before the host recheck, nothing was changed on the host; repeat steps 1-2 with the new tip. If main may
   have moved after it, check which commit is active before assuming the release matches the latest main.

For a manual dispatch, use activation=controller; it is the default and the only offered value. The pre-backup
activation guard also runs when stage_only is selected, so stage-only dispatches require activation=controller too.

## Atomic release switch

Stage and verify the complete release at `/opt/nusa/releases/<full-sha>` first. The canonical `activate` helper then installs the four unit files from that exact immutable release, enables them, atomically switches the symlink, restarts PAPER and Autopilot, and proves readiness. If any step fails, it restores the prior symlink and unit set before returning failure:

```bash
sudo /opt/nusa/bin/nusa-release-step preflight <full-40-char-sha>
sudo /opt/nusa/bin/nusa-release-step activate <full-40-char-sha>
```

The switch records the prior release path and reports `readinessRequired=true`. It does not restart services itself and does not touch persistent data.
The helper executes the staged `scripts/atomic-deploy.js`, `scripts/oracle-readiness-check.js`, and `scripts/autopilot-readiness.js`; no host-side copy of those scripts is used. Initial authenticated `/ready` keeps the 300-second cold-start budget, with each request capped at 5 seconds and 1-second retry delay. The two non-mutating mobile-owner route-presence probes share a separate bounded 30-second proof window; initial activation uses each route request cap of 5 seconds and a 1-second retry delay. After initial readiness, the same root-owned `activate` helper retains ownership for a 180-second stability soak. It repeatedly proves PAPER readiness, Autopilot readiness, systemd liveness, and exact release identity. During soak, authenticated `/ready` uses a bounded 30-second retry window, with each request capped at 2 seconds and 500 ms retry delay, so repeated short event-loop stalls can recover without weakening detection of sustained listener/lease loss. The same 30-second route-proof bound applies during post-activation checks, with route requests capped at 2 seconds and a 500 ms retry delay. Wrong route status, sustained failure, timeout, or identity drift still rolls back inside the existing activation boundary; a one-shot listener that later loses its PAPER writer lease is never accepted as `DEPLOYED`.

Before copying an immutable release into `/opt/nusa/releases`, the root-owned helper computes the extracted source size and requires enough free root space to complete the copy while still preserving the existing 92% disk-guard boundary plus a 512 MiB safety margin. Preflight then checks the actual post-stage root usage and refuses activation at or above 92%. The workflow never deletes host data; persistent state, backups, and Evidence are untouched.

## Acceptance check

Check process liveness locally, then run the authenticated readiness probe. The readiness script reads the bearer token from `/etc/nusa/cloud-runtime.env`, so the secret is not passed on the command line or printed.

```bash
curl --fail --silent http://127.0.0.1:3000/health
sudo node scripts/oracle-readiness-check.js
```

Accept the release only when `/ready` returns HTTP 200 and all four checks are true: database, migrations, dashboard persistence, and runtime recovery. The activation helper also requires `autopilot-readiness.js` to observe a fresh, non-blocked heartbeat with all zero-authority markers intact.

## Failed readiness: rollback

If PAPER startup readiness fails with `PAPER_WRITER_CLOCK_ANOMALY` in the current activation journal, `activate` may perform one bounded recovery before rollback. It invokes the staged canonical `reset-paper-writer-lease.js` as the `nusa` service user; that script refuses to clear a lease while `/health` answers or while the lease is still valid, and it only removes the `paper-default` writer-lease row. The helper then restarts and retries PAPER readiness exactly once. Any unrelated readiness failure, reset refusal, or failed retry proceeds to the normal rollback path.\n\nIf readiness still fails, do not attempt an automatic database restore. The `activate` helper rolls the release symlink and systemd unit files back, restarts both runtimes, and proves readiness again. If rollback readiness also fails, stop the services and investigate the persistent state and logs. Do not bypass readiness, relax localhost binding, shorten the token, or enable LIVE/private mutation to recover service.

```bash
sudo systemctl status nusa.service --no-pager   # add nusa-autopilot.service only for a release that still ships it
sudo node /opt/nusa/current/scripts/oracle-readiness-check.js
```

## Operational logging

Cloud operational events use JSON records with `timestamp`, `severity`, `event`, and `correlationId`. The structured logger redacts secret/token/password/authorization/API-key/credential-shaped fields. Operator scripts also emit JSON status records and must not include secret material.

Use journald as the host transport:

```bash
journalctl -u nusa.service --since today --output=cat
```

## Restore policy

Backups are evidence for a **manual, reviewed** restore. No script in this scope automatically overwrites the live database, deletes Evidence, or mutates production state. A restore requires a separate maintenance decision, service stop, checksum/integrity verification, preserved pre-restore copy, and post-restore authenticated readiness verification.
