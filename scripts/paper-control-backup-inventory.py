"""Schema names only on offline NUSA snapshots. No payloads, restoration or authorization."""
import json
import pathlib
import re
import sqlite3
import sys
from contextlib import closing

DEFAULT = pathlib.Path("/var/backups/nusa")
SNAPSHOT = re.compile(r"(daily|weekly)-cloud-state-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z\.db")


def inspect(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError()
    before = path.stat()
    if any(pathlib.Path(str(path) + suffix).exists() for suffix in ("-wal", "-shm", "-journal")):
        raise ValueError()
    # The release helper creates standalone VACUUM INTO files. Never use this on the live DB.
    uri = path.as_uri() + "?mode=ro&immutable=1"
    with closing(sqlite3.connect(uri, uri=True, timeout=1)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        names = dict(db.execute(
            "SELECT lower(name), type FROM sqlite_schema WHERE lower(name) IN "
            "('control_runtime_state','control_audit_records','control_plane_required_v1','cloud_dashboard_snapshots')"))
    after = path.stat()
    if (before.st_ino, before.st_size, before.st_mtime_ns) != (after.st_ino, after.st_size, after.st_mtime_ns):
        raise ValueError()
    if names.pop("cloud_dashboard_snapshots", None) != "table":
        raise ValueError()
    return bool(names)


def inventory(folder):
    found = checked = unknown = 0
    if not folder.is_absolute() or folder.is_symlink():
        raise ValueError()
    for path in folder.iterdir():
        if not SNAPSHOT.fullmatch(path.name):
            if path.name.endswith(".db"):
                unknown += 1
            continue
        try:
            found += int(inspect(path))
            checked += 1
        except (OSError, sqlite3.Error, ValueError):
            unknown += 1
    result = ("CONTROL_HISTORY_FOUND" if found else "UNVERIFIABLE" if unknown or not checked
              else "NO_CONTROL_IN_INSPECTED_SNAPSHOTS")
    return dict(result=result, checked=checked, with_control=found, unknown=unknown)


if __name__ == "__main__":
    try:
        if len(sys.argv) > 2:
            raise ValueError()
        report = inventory(pathlib.Path(sys.argv[1]) if len(sys.argv) == 2 else DEFAULT)
    except (OSError, ValueError):
        report = {"result": "UNVERIFIABLE"}
    print(json.dumps(report, sort_keys=True))
