import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from asl_review.store import Conflict, ReviewError, Store, identifier


class LibraryDeleteTests(unittest.TestCase):
    def setUp(self):
        self.test_root = Path(__file__).resolve().parents[1] / "test-results" / "library-delete"
        self.test_root.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(prefix="case-", dir=self.test_root)
        self.root = Path(self.temporary.name)
        self.store = Store(self.root / "workspace", seed=False)
        self.store.ffmpeg = self.store.ffprobe = None
        self.assignment = identifier()
        self.student = identifier()
        self.kept_section = identifier()
        self.note_section = identifier()
        self.empty_section = identifier()

    def tearDown(self):
        self.assertTrue(self.root.resolve().is_relative_to(self.test_root.resolve()))
        self.temporary.cleanup()

    def write_asset(self, name="Teacher.mp4", source_path=None):
        key = identifier()
        files = {
            f"{key}.mp4": b"original-" + name.encode(),
            f"{key}-play.mp4": b"play-" + name.encode(),
            f"{key}.jpg": b"thumb-" + name.encode(),
            f"{key}-tracking.mp4": b"track-" + name.encode(),
            f"{key}-tracking-points.mp4": b"points-" + name.encode(),
        }
        for filename, payload in files.items():
            (self.store.media / filename).write_bytes(payload)
        meta = {
            "id": key, "filename": f"{key}-play.mp4", "original": name, "name": Path(name).stem,
            "duration": 8, "kind": "reference", "thumbnail": f"{key}.jpg", "codec": "", "width": 0, "height": 0,
        }
        if source_path:
            meta["source_path"] = source_path
        with self.store.connection() as db:
            db.execute("INSERT INTO assets VALUES (?, ?)", (key, json.dumps(meta)))
        return key

    def library_entry(self, asset_id, title="Palm orientation"):
        return {
            "id": identifier(), "asset_id": asset_id, "title": title, "tags": ["palm"], "aliases": [],
            "description": "", "category": "General feedback", "favorite": False, "archived": False,
            "inbox": False, "version": 1, "used_at": 0,
        }

    def save(self, state):
        self.store.save(state, self.store.read()["revision"])

    def base_state(self, library, feedback, correction=None, status="Ready"):
        state = self.store.read()["state"]
        state["assignments"] = [{"id": self.assignment, "title": "Sentence practice", "instructions": "", "target": ""}]
        submission = {
            "id": self.student, "asset_id": self.student_video, "assignment_id": self.assignment,
            "name": "Student One", "status": status, "position": 1, "feedback": feedback,
        }
        if correction is not None:
            submission["correction"] = correction
        state["submissions"] = [submission]
        state["library"] = library
        state["session"]["assignment_id"] = self.assignment
        state["session"]["submission_id"] = self.student
        return state

    def test_unused_delete_moves_media_and_drops_the_asset(self):
        self.student_video = self.write_asset("Student.mp4")
        deleted = self.write_asset("Palm.mp4")
        other = self.write_asset("Question.mp4")
        duplicate = self.library_entry(deleted, "Palm copy")
        kept = self.library_entry(other, "Question face")
        state = self.base_state([self.library_entry(deleted), duplicate, kept], [], status="Unreviewed")
        self.save(state)
        (self.store.deleted / f"{deleted}.mp4").write_bytes(b"already there")
        result = self.store.delete_library_clip(state["library"][0]["id"], self.store.read()["revision"])
        self.assertEqual([item["title"] for item in result["state"]["library"]], ["Question face"])
        self.assertEqual(result["state"]["submissions"][0]["asset_id"], self.student_video)
        for name, payload in {
            f"{deleted}-2.mp4": b"original-Palm.mp4",
            f"{deleted}-play.mp4": b"play-Palm.mp4",
            f"{deleted}.jpg": b"thumb-Palm.mp4",
            f"{deleted}-tracking.mp4": b"track-Palm.mp4",
            f"{deleted}-tracking-points.mp4": b"points-Palm.mp4",
        }.items():
            self.assertEqual((self.store.deleted / name).read_bytes(), payload)
            self.assertFalse((self.store.media / name).exists())
        self.assertEqual((self.store.deleted / f"{deleted}.mp4").read_bytes(), b"already there")
        self.assertTrue((self.store.media / f"{other}-play.mp4").is_file())
        self.assertTrue((self.store.media / f"{self.student_video}.mp4").is_file())
        with self.assertRaises(ReviewError):
            self.store.asset(deleted)
        with self.assertRaises(ReviewError):
            self.store.media_path(deleted)

    def test_attached_delete_removes_responses_and_keeps_older_versions(self):
        self.student_video = self.write_asset("Student.mp4")
        current = self.write_asset("Current.mp4")
        previous = self.write_asset("Previous.mp4")
        unrelated = self.write_asset("Other.mp4")
        entry = self.library_entry(current)
        noted = {
            "id": self.note_section, "start": 1, "end": 2, "purpose": "Correction", "category": "Handshape",
            "label": "", "note": "Watch the attached correction.", "private_note": "",
            "clips": [
                {"asset_id": current, "title": "Current", "library_id": entry["id"]},
                {"asset_id": previous, "title": "Previous version", "library_id": entry["id"]},
            ],
        }
        empty = {
            "id": self.empty_section, "start": 2, "end": 3, "purpose": "Correction", "category": "Handshape",
            "label": "", "note": "", "private_note": "",
            "clips": [{"asset_id": current, "title": "Current only", "library_id": entry["id"]}],
        }
        kept = {
            "id": self.kept_section, "start": 3, "end": 4, "purpose": "Practice suggestion", "category": "Movement",
            "label": "", "note": "Keep this note.", "private_note": "",
            "clips": [{"asset_id": unrelated, "title": "Other", "library_id": identifier()}],
        }
        state = self.base_state(
            [entry],
            [noted, empty, kept],
            {"asset_id": current, "title": "Whole correction", "library_id": entry["id"], "note": "Try again."},
        )
        state["session"]["feedback_id"] = self.empty_section
        older_correction_student = identifier()
        state["submissions"].append({
            "id": older_correction_student, "asset_id": self.student_video, "assignment_id": self.assignment,
            "name": "Student Two", "status": "Ready", "position": 0,
            "feedback": [{
                "id": identifier(), "start": 0, "end": 1, "purpose": "Strength", "category": "Fluency",
                "label": "", "note": "Nice pace.", "private_note": "", "clips": [],
            }],
            "correction": {"asset_id": previous, "title": "Older correction", "library_id": entry["id"]},
        })
        self.save(state)
        result = self.store.delete_library_clip(entry["id"], self.store.read()["revision"])
        first = result["state"]["submissions"][0]
        self.assertEqual(first["status"], "Ready")
        self.assertEqual([item["id"] for item in first["feedback"]], [self.note_section, self.kept_section])
        self.assertEqual(first["feedback"][0]["note"], "Watch the attached correction.")
        self.assertEqual(first["feedback"][0]["clips"], [{"asset_id": previous, "title": "Previous version", "library_id": entry["id"]}])
        self.assertNotIn("correction", first)
        self.assertIsNone(result["state"]["session"]["feedback_id"])
        second = result["state"]["submissions"][1]
        self.assertEqual(second["correction"], {"asset_id": previous, "title": "Older correction"})
        self.assertTrue((self.store.media / f"{previous}-play.mp4").is_file())
        self.assertFalse((self.store.media / f"{current}-play.mp4").exists())
        self.assertTrue((self.store.deleted / f"{current}-play.mp4").is_file())
        self.assertEqual(result["state"]["library"], [])

    def test_stale_revision_does_not_move_the_file(self):
        self.student_video = self.write_asset("Student.mp4")
        deleted = self.write_asset("Palm.mp4")
        entry = self.library_entry(deleted)
        state = self.base_state([entry], [], status="Unreviewed")
        self.save(state)
        stale = self.store.read()["revision"]
        self.store.save(self.store.read()["state"], stale)
        before = self.store.read()
        with self.assertRaises(Conflict):
            self.store.delete_library_clip(entry["id"], stale)
        self.assertEqual(self.store.read()["state"]["library"], before["state"]["library"])
        self.assertEqual((self.store.media / f"{deleted}-play.mp4").read_bytes(), b"play-Palm.mp4")
        self.assertEqual(list(self.store.deleted.glob("*.mp4")), [])

    def test_deleted_files_cannot_become_library_assets(self):
        blocked = self.store.deleted / "Palm.mp4"
        blocked.write_bytes(b"do not import")
        nested = self.root / "Deleted Files" / "Lesson.mov"
        nested.parent.mkdir()
        nested.write_bytes(b"also blocked")
        ordinary = self.root / "Class" / "deleted files.mp4"
        ordinary.parent.mkdir()
        ordinary.write_bytes(b"ordinary name")
        before = self.store.read()["assets"]
        for path in (blocked, nested):
            with self.subTest(path=path.name):
                with self.assertRaisesRegex(ReviewError, "Deleted files"):
                    self.store.import_reference(str(path))
                with patch.dict(os.environ, {"ASL_TEST_REFERENCE_FILE": str(path)}):
                    with self.assertRaisesRegex(ReviewError, "Deleted files"):
                        self.store.pick_and_import_reference()
        self.assertEqual(self.store.read()["assets"], before)
        self.assertEqual(blocked.read_bytes(), b"do not import")
        imported = self.store.import_reference(str(ordinary))
        self.assertEqual(self.store.media_path(imported["id"]).read_bytes(), b"ordinary name")
        self.student_video = self.write_asset("Student.mp4")
        hidden = self.write_asset("Hidden.mp4", source_path=str(nested))
        state = self.base_state([self.library_entry(hidden)], [], status="Unreviewed")
        with self.assertRaisesRegex(ReviewError, "Deleted files"):
            self.save(state)
        self.assertEqual(self.store.read()["state"]["library"], [])

    def test_cancelled_reference_picker_leaves_assets_unchanged(self):
        before = self.store.read()
        with patch.dict(os.environ, {"ASL_TEST_REFERENCE_FILE": ""}):
            result = self.store.pick_and_import_reference()
        self.assertTrue(result["cancelled"])
        self.assertEqual(self.store.read(), before)
