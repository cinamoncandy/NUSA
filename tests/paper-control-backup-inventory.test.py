import pathlib
import runpy
import sqlite3
import tempfile
import unittest
from contextlib import closing

inventory = runpy.run_path(str(pathlib.Path(__file__).resolve().parents[1] / "scripts/paper-control-backup-inventory.py"))["inventory"]


class Inventory(unittest.TestCase):
    def test_partial_history_beats_absence_without_reading_payloads(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            self.assertEqual(inventory(root)["result"], "UNVERIFIABLE")
            first = root / "daily-cloud-state-2026-12-12T00-00-00-000Z.db"
            with closing(sqlite3.connect(first)) as db:
                db.execute("CREATE TABLE cloud_dashboard_snapshots(payload_json)")
            original = first.read_bytes()
            self.assertEqual(inventory(root)["result"], "NO_CONTROL_IN_INSPECTED_SNAPSHOTS")
            second = root / first.name.replace("daily", "weekly")
            second.symlink_to(first)
            self.assertEqual(inventory(root)["result"], "UNVERIFIABLE")
            second.unlink()
            second.write_bytes(original)
            with closing(sqlite3.connect(second)) as db:
                db.execute("CREATE TABLE CONTROL_archived_v0(x)")
            self.assertEqual(inventory(root)["result"], "CONTROL_HISTORY_FOUND")
            with closing(sqlite3.connect(second)) as db:
                db.execute("DROP TABLE CONTROL_archived_v0")
                db.execute("CREATE TABLE control_plane_required_v1(x)")
            self.assertEqual(inventory(root)["result"], "CONTROL_HISTORY_FOUND")
            pathlib.Path(str(second) + "-wal").touch()
            self.assertEqual(inventory(root)["result"], "UNVERIFIABLE")
            self.assertEqual(first.read_bytes(), original)


if __name__ == "__main__":
    unittest.main()
