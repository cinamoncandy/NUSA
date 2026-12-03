#!/usr/bin/env bash
# Thin sudo entry point for nusa-control: one exclusive lock for every verb, then the pinned controller. No decisions here.
set -euo pipefail
readonly LOCK_DIR=/run/nusa-control
readonly LOCK_FILE="${LOCK_DIR}/lock"
fail() { printf '{"ok":false,"code":"%s"}\n' "$1"; exit 75; }
[ -e "$LOCK_DIR" ] || install -d -o root -g root -m 0700 "$LOCK_DIR" || fail LOCK_DIR_CREATE_FAILED
[[ -d "$LOCK_DIR" && ! -L "$LOCK_DIR" ]] || fail LOCK_DIR_NOT_A_REAL_DIRECTORY
[[ "$(stat -c '%u:%g:%a' -- "$LOCK_DIR")" == "0:0:700" ]] || fail LOCK_DIR_UNSAFE
[[ ! -L "$LOCK_FILE" ]] || fail LOCK_FILE_IS_A_SYMLINK
umask 077
exec 9>>"$LOCK_FILE" || fail LOCK_OPEN_FAILED
# Checked on the OPEN file descriptor (stat -L on /proc/self/fd/9), not on the path: what is locked is what was verified.
[[ "$(stat -L -c '%F' /proc/self/fd/9)" == "regular file" || "$(stat -L -c '%F' /proc/self/fd/9)" == "regular empty file" ]] || fail LOCK_FILE_NOT_REGULAR
[[ "$(stat -L -c '%u:%g:%a' /proc/self/fd/9)" == "0:0:600" ]] || fail LOCK_FILE_UNSAFE
# reconcile and verify never wait for another command: the start gate runs INSIDE `collect` (which holds this lock while it
# restarts the runtime), so waiting would deadlock. With the lock busy they run read-only (see nusa-control.js).
case "${1:-}" in
  reconcile|verify)
    if ! flock -n 9; then exec /usr/bin/env -u NODE_OPTIONS /usr/bin/node /opt/nusa-control/nusa-control.js "$@" --readonly; fi ;;
  # An emergency stop waits longer than a periodic verify can hold the lock (its retries are bounded, see nusa-control.js).
  # The stop marker is created BEFORE waiting for the lock (design C4 3.4): from then on the start gate denies every start. The marker names
  # this process (pid and start time) so a leftover one can be told from a live stop; it is exclusive (noclobber) and root-only.
  # If the lock is still not free after 90 s, the units are stopped directly (stopping is always safe) and the marker stays.
  stop)
    ident="$(sed -E 's/^.*\) //' "/proc/$$/stat" | cut -d' ' -f20)"
    ( set -o noclobber; printf '{"pid":%s,"ident":"%s","createdAt":%s}\n' "$$" "$ident" "$(date +%s%3N)" > "${LOCK_DIR}/stop-requested" ) 2>/dev/null || true
    if ! flock -w 90 9; then
      for unit in nusa-research.timer nusa.service nusa-research.service; do
        systemctl disable "$unit" >/dev/null 2>&1 || true
        systemctl stop "$unit" >/dev/null 2>&1 || true
      done
      # A live commissioning grant must not outlive an emergency stop (the grant lives only in this volatile directory).
      # CP11: the grant is on a private stage tmpfs (read-only) bound to the grant directory. Unseal in the reverse order: unmount the bind FIRST, remount the stage rw,
      # delete the grant and nonce files, unmount the stage, remove both directories (no lazy unmount). If a mount cannot be removed, leave the unsealed-state marker (no new grant until the owner clears it).
      if mountpoint -q /run/nusa-commissioning 2>/dev/null; then /usr/bin/umount /run/nusa-commissioning >/dev/null 2>&1 || true; fi
      if mountpoint -q /run/nusa-commissioning-stage 2>/dev/null; then /usr/bin/mount -o remount,rw /run/nusa-commissioning-stage >/dev/null 2>&1 || true; fi
      rm -f /run/nusa-commissioning-stage/grant-* /run/nusa-commissioning-stage/.grant-* /run/nusa-commissioning-stage/commissioning-nonce* /run/nusa-commissioning-stage/.commissioning-nonce* >/dev/null 2>&1 || true
      if mountpoint -q /run/nusa-commissioning-stage 2>/dev/null; then /usr/bin/umount /run/nusa-commissioning-stage >/dev/null 2>&1 || true; fi
      if mountpoint -q /run/nusa-commissioning 2>/dev/null || mountpoint -q /run/nusa-commissioning-stage 2>/dev/null; then
        ( set -o noclobber; printf '{"code":"GRANT_MOUNT_STUCK","at":%s}\n' "$(date +%s%3N)" > /var/lib/nusa-control/grant-mount-stuck ) 2>/dev/null || true
      else
        rmdir /run/nusa-commissioning /run/nusa-commissioning-stage >/dev/null 2>&1 || true
      fi
      printf '{"ok":false,"code":"STOP_UNLOCKED"}\n'; exit 75
    fi ;;
  *) flock -w 30 9 || fail LOCK_BUSY ;;
esac
exec /usr/bin/env -u NODE_OPTIONS /usr/bin/node /opt/nusa-control/nusa-control.js "$@"
