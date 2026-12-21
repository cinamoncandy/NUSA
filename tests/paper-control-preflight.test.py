"""Synthetic Linux process tree and temporary SQLite only."""
import os
from pathlib import Path
import runpy
import sqlite3
import subprocess
import sys
import tempfile
import unittest

run = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/paper-control-preflight.py"))["run"]
module = run.__globals__
ENTRY = "dist/apps/cloud/src/closedLearningProductionRuntime.js"


class Preflight(unittest.TestCase):
    def test_child_holds_configured_wal(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "state.db"
            program = """
import os, sqlite3
db = sqlite3.connect(os.environ["NUSA_CLOUD_STATE_DB_PATH"])
db.execute("PRAGMA journal_mode=WAL")
db.execute("CREATE TABLE cloud_dashboard_snapshots(x)")
print("ready", flush=True)
input()
db.close()
"""
            with subprocess.Popen([sys.executable, "-I", "-c", program, ENTRY],
                                  env={"NUSA_CLOUD_STATE_DB_PATH": str(path)},
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:
                try:
                    self.assertEqual(child.stdout.readline(), b"ready\n")
                    module["pid"] = os.getpid
                    self.assertEqual(run()["result"], "BLOCKED")
                    db = sqlite3.connect(path)
                    try:
                        db.executescript("""
                          CREATE TABLE control_runtime_state(singleton_id INTEGER);
                          CREATE TABLE control_audit_records(x);
                        """)
                        self.assertEqual(run()["result"], "BLOCKED")
                        db.execute("INSERT INTO control_runtime_state VALUES(1)")
                        db.commit()
                        before = [p.read_bytes() for p in (path, Path(str(path) + "-wal"))]
                        result = run()
                        self.assertTrue(result["running_db_match"])
                        self.assertEqual(result["result"], "REPLAY_REQUIRED")
                        self.assertEqual(before, [p.read_bytes() for p in (path, Path(str(path) + "-wal"))])
                        self.assertNotIn(directory, str(result))
                    finally:
                        db.close()
                    os.rename(path, path.with_suffix(".old"))
                    path.touch()
                    with self.assertRaises(ValueError):
                        run()
                finally:
                    child.stdin.write(b"\n")
                    child.stdin.flush()
                    child.wait(timeout=5)

    def test_no_creation_or_replay_on_missing_file(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "missing.db"
            with self.assertRaises(FileNotFoundError):
                module["probe"](path)
            self.assertFalse(path.exists())


if __name__ == "__main__":
    unittest.main()
