"""Read-only schema preflight for nusa.service. Run as the service user. Never grants readiness."""
import json
import os
import pathlib
import subprocess
import sqlite3
import sys
from contextlib import closing


def probe(path):
    # An active WAL database needs existing sidecars. Never use immutable=1
    # on a live database, which could ignore the current WAL.
    with path.open("rb") as source:
        header = source.read(20)
    if not header.startswith(b"SQLite format 3\0") or len(header) != 20:
        raise ValueError()
    if header[18] == 2 and not all(pathlib.Path(str(path) + suffix).is_file() for suffix in ("-wal", "-shm")):
        raise ValueError()
    uri = pathlib.Path(path).resolve(strict=True).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True, timeout=1)) as con:
        con.execute("PRAGMA query_only=ON")
        con.execute("PRAGMA trusted_schema=OFF")
        con.execute("BEGIN")
        names = {row[0] for row in con.execute(
            "SELECT name FROM sqlite_schema WHERE type='table' AND name IN "
            "('control_runtime_state','control_audit_records','control_plane_required_v1','cloud_dashboard_snapshots')")}
        flags = {"dashboard": "cloud_dashboard_snapshots" in names,
                 "state": "control_runtime_state" in names,
                 "audit": "control_audit_records" in names,
                 "marker": "control_plane_required_v1" in names}
        flags["singleton"] = bool(flags["state"] and con.execute(
            "SELECT EXISTS(SELECT 1 FROM control_runtime_state WHERE singleton_id=1)").fetchone()[0])
        flags["result"] = "REPLAY_REQUIRED" if all(flags[k] for k in ("dashboard","state","audit","singleton")) else "BLOCKED"
        return flags


def pid():
    value = int(subprocess.check_output(
        ["/usr/bin/systemctl", "show", "nusa.service", "-p", "MainPID", "--value"], stderr=subprocess.DEVNULL, timeout=5))
    if value <= 1:
        raise ValueError()
    return value


def runtime(proc=pathlib.Path("/proc")):
    # MainPID may be the supervisor or launcher, not the Node process holding SQLite.
    main = pid()
    children = {}
    for entry in proc.iterdir():
        if not entry.name.isdecimal():
            continue
        try:
            parent = int((entry / "stat").read_bytes().rsplit(b")", 1)[1].split()[1])
        except (FileNotFoundError, ProcessLookupError):
            continue
        children.setdefault(parent, []).append(int(entry.name))
    pending = [main]
    matches = []
    seen = set()
    while pending:
        child = pending.pop()
        if child in seen or len(seen) >= 64:
            raise ValueError()
        seen.add(child)
        root = proc / str(child)
        args = (root / "cmdline").read_bytes().split(b"\0")
        if b"dist/apps/cloud/src/closedLearningProductionRuntime.js" in args:
            start = (root / "stat").read_text().rsplit(")", 1)[1].split()[19]
            matches.append((main, child, start))
        pending.extend(children.get(child, []))
    match, = matches
    return match


def active_path(process):
    root = pathlib.Path("/proc") / str(process)
    if root.stat().st_uid != os.geteuid():
        raise ValueError()
    prefix = b"NUSA_CLOUD_STATE_DB_PATH="
    configured, = [os.fsdecode(x[len(prefix):]) for x in (root/"environ").read_bytes().split(b"\0")
                   if x.startswith(prefix)]
    path = pathlib.Path(configured)
    if not path.is_absolute() or not path.is_file():
        raise ValueError()
    for fd in (root/"fd").iterdir():
        try:
            if fd.samefile(path):
                return path.resolve(strict=True)
        except FileNotFoundError:
            continue
    raise ValueError()


def run():
    identity = runtime()
    process = identity[1]
    path = active_path(process)
    before = path.stat()
    result = probe(path)
    if runtime() != identity or active_path(process) != path or not os.path.samestat(before, path.stat()):
        raise ValueError()
    return dict(result, running_db_match=True)


if __name__ == "__main__":
    try:
        result = run()
    except Exception:
        result = {"result": "UNVERIFIABLE"}
    print(json.dumps(result, sort_keys=True))
    sys.exit(2 if result["result"] == "REPLAY_REQUIRED" else 1)
