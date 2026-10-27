import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from scripts.migrate_hosted import migrate


class HostedMigrationTests(unittest.TestCase):
    def test_preserves_reviews_private_media_and_historical_library_versions(self):
        root = Path(__file__).resolve().parents[1] / "test-results"
        root.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root) as temporary:
            base = Path(temporary)
            source_data = base / "old-data"
            library_media = source_data / "library" / "media"
            private_media = source_data / "media"
            folder = base / "Classes" / "Week 1"
            for path in (library_media, private_media, folder):
                path.mkdir(parents=True)
            student_id, private_id, current_id, historical_id, raw_id = (char * 32 for char in "abcde")
            student = folder / "Student.mp4"
            student.write_bytes(b"student bytes")
            (private_media / (private_id + ".webm")).write_bytes(b"private bytes")
            (private_media / (raw_id + ".webm")).write_bytes(b"original private take")
            (library_media / (current_id + ".mp4")).write_bytes(b"current bytes")
            (library_media / (historical_id + ".mp4")).write_bytes(b"historical bytes")
            metadata = [
                {"id": student_id, "filename": student.name, "source_path": str(student), "kind": "submission", "duration": 10},
                {"id": private_id, "filename": private_id + ".webm", "kind": "correction", "duration": 2, "parent_id": raw_id},
                {"id": raw_id, "filename": raw_id + ".webm", "kind": "correction", "duration": 3},
                {"id": current_id, "filename": current_id + ".mp4", "kind": "reference", "duration": 3, "media_directory": str(library_media)},
                {"id": historical_id, "filename": historical_id + ".mp4", "kind": "reference", "duration": 4, "media_directory": str(library_media)},
            ]
            state = {"library": [{"id": "library-entry", "asset_id": current_id, "title": "Response", "description": "Current subtitle"}],
                     "submissions": [{"id": "review-one", "asset_id": student_id, "status": "In progress",
                         "feedback": [{"id": "feedback-one", "start": 1, "end": 2, "note": "Private timestamp text", "clip_subtitle": "Pinned old subtitle",
                                       "clips": [{"id": "clip-one", "asset_id": historical_id, "library_id": "library-entry"}]},
                                      {"id": "feedback-two", "start": 4, "end": 5, "note": "Private note", "clips": [{"id": "clip-two", "asset_id": private_id}]}],
                         "correction": {"asset_id": private_id, "title": "Private correction"}}]}
            with closing(sqlite3.connect(source_data / "review.sqlite3")) as db:
                db.execute("CREATE TABLE workspace (id INTEGER PRIMARY KEY, revision INTEGER, state TEXT)")
                db.execute("CREATE TABLE assets (id TEXT PRIMARY KEY, metadata TEXT)")
                db.execute("INSERT INTO workspace VALUES (1, 1, ?)", (json.dumps(state),))
                db.executemany("INSERT INTO assets VALUES (?, ?)", [(item["id"], json.dumps(item)) for item in metadata])
                db.commit()
            package = base / "remote-package"
            dry = migrate(source_data, package, False)
            self.assertEqual(dry["reviews"], 1)
            self.assertFalse(package.exists())
            self.assertFalse((folder / "data").exists())
            result = migrate(source_data, package, True)
            self.assertEqual(result["problems"], [])
            sidecar = json.loads((folder / "data" / "still-reviews.json").read_text(encoding="utf-8"))
            self.assertEqual(sidecar["reviews"][0]["id"], "review-one")
            self.assertEqual(sidecar["reviews"][0]["feedback"][0]["clips"][0]["subtitle"], "Pinned old subtitle")
            self.assertEqual(sidecar["reviews"][0]["feedback"][1]["start"], 4)
            self.assertNotIn(str(base), json.dumps(sidecar))
            self.assertEqual((folder / "data" / "media" / (private_id + ".webm")).read_bytes(), b"private bytes")
            self.assertEqual((folder / "data" / "media" / (raw_id + ".webm")).read_bytes(), b"original private take")
            catalog = json.loads((package / "catalog.json").read_text(encoding="utf-8"))
            self.assertEqual({asset["id"] for asset in catalog["assets"]}, {current_id, historical_id})
            self.assertEqual((package / "media" / (historical_id + ".mp4")).read_bytes(), b"historical bytes")
            self.assertFalse((package / "media" / (student_id + ".mp4")).exists())


if __name__ == "__main__":
    unittest.main()
