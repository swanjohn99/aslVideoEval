import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from asl_review.store import Conflict, ReviewError, Store, identifier


class CleanupTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.store = Store(self.root / "data", seed=False)
        self.store.ffmpeg = self.store.ffprobe = "test-tool"
        self.original = self.root / "Student.mp4"
        self.original.write_bytes(b"external original")
        self.student = self.asset("Student", source_path=str(self.original))
        self.raw = self.asset("Raw recording")
        self.clip = self.asset("Correction", parent_id=self.raw)
        self.library_clip = self.asset("Reusable")
        self.library_id = identifier()
        self.review_id = identifier()
        self.state = self.store.read()["state"]
        assignment_id = identifier()
        self.state["assignments"] = [{"id": assignment_id, "title": "Practice"}]
        self.state["library"] = [{"id": self.library_id, "asset_id": self.library_clip,
                                  "title": "Reusable", "description": "Keep your palm forward."}]
        self.state["submissions"] = [{"id": self.review_id, "assignment_id": assignment_id,
            "asset_id": self.student, "name": "Student", "status": "Ready", "position": 0,
            "feedback": [self.section(self.clip, 1), self.section(self.library_clip, 3, self.library_id)],
            "correction": {"asset_id": self.clip, "note": "Whole response subtitle."}}]
        self.store.save(self.state, 0)

    def tearDown(self):
        self.temporary.cleanup()

    def asset(self, name, **extra):
        key = identifier()
        for suffix in (".mp4", "-play.mp4", ".jpg", "-tracking.mp4", "-tracking-points.mp4"):
            (self.store.media / (key + suffix)).write_bytes((name + suffix).encode())
        metadata = {"id": key, "filename": key + "-play.mp4", "thumbnail": key + ".jpg",
                    "name": name, "original": name + ".mp4", "duration": 8, **extra}
        with self.store.connection() as db:
            db.execute("INSERT INTO assets VALUES (?, ?)", (key, json.dumps(metadata)))
        return key

    def section(self, asset, start, library=None):
        clip = {"asset_id": asset, "title": "Response"}
        if library:
            clip["library_id"] = library
        return {"id": identifier(), "start": start, "end": start + 1, "purpose": "Correction",
                "category": "Handshape", "note": "Written subtitle.", "private_note": "Private details",
                "clips": [clip]}

    def export(self):
        with patch("asl_review.video_export.render_video", side_effect=lambda store, review, path: path.write_bytes(b"evaluated mp4")):
            return self.store.export(self.review_id)

    def cleanup(self):
        return self.store.cleanup_reviews([self.review_id], self.store.read()["revision"])

    def test_cleanup_keeps_export_timestamps_text_library_and_original(self):
        exported = Path(self.export()["saved_path"])
        before = self.store.read()
        self.assertEqual(self.store.cleanup_plan()["reviews"][0]["reason"], "")
        result = self.cleanup()
        review = result["state"]["submissions"][0]
        self.assertTrue(review["cleaned_at"])
        self.assertEqual(review["status"], "Exported")
        self.assertEqual([(row["start"], row["end"]) for row in review["feedback"]], [(1, 2), (3, 4)])
        self.assertEqual(review["feedback"][1]["note"], "Written subtitle.")
        self.assertEqual(review["feedback"][1]["clip_subtitle"], "Keep your palm forward.")
        self.assertEqual(review["correction_subtitle"], "Whole response subtitle.")
        self.assertTrue(all(not row["clips"] and "private_note" not in row for row in review["feedback"]))
        self.assertNotIn("correction", review)
        self.assertEqual(result["state"]["library"], before["state"]["library"])
        self.assertEqual(exported.read_bytes(), b"evaluated mp4")
        self.assertEqual(self.original.read_bytes(), b"external original")
        self.assertEqual(result["removed_files"], 15)
        self.assertGreater(result["removed_bytes"], 0)
        self.assertEqual(set(path.name for path in self.store.media.iterdir()),
                         {self.library_clip + suffix for suffix in (".mp4", "-play.mp4", ".jpg", "-tracking.mp4", "-tracking-points.mp4")})
        self.assertEqual(self.store.cleaned_video_path(self.review_id), exported)
        self.store.save(result["state"], result["revision"])
        with self.assertRaises(ReviewError):
            self.store._prepare_export(self.review_id)
        with self.assertRaises(ReviewError):
            self.cleanup()

    def test_missing_empty_or_changed_export_is_refused_without_removing_media(self):
        exported = Path(self.export()["saved_path"])
        for operation in (lambda: exported.write_bytes(b""), lambda: exported.unlink()):
            operation()
            with self.assertRaises(ReviewError):
                self.cleanup()
            self.assertTrue((self.store.media / (self.clip + ".mp4")).exists())
            exported.write_bytes(b"evaluated mp4")
        workspace = self.store.read()
        workspace["state"]["library"][0]["description"] = "Changed since export"
        self.store.save(workspace["state"], workspace["revision"])
        with self.assertRaises(ReviewError):
            self.cleanup()

    def test_unexported_legacy_stale_and_running_reviews_are_refused(self):
        with self.assertRaises(ReviewError):
            self.cleanup()
        self.export()
        with self.assertRaises(Conflict):
            self.store.cleanup_reviews([self.review_id], 0)
        for jobs in (self.store.export_jobs.jobs, self.store.tracking_jobs.jobs):
            jobs["other"] = {"status": "running"}
            with self.assertRaises(ReviewError):
                self.cleanup()
            jobs.clear()
        workspace = self.store.read()
        workspace["state"]["submissions"][0]["feedback"][0]["note"] = "New text"
        self.store.save(workspace["state"], workspace["revision"])
        with self.assertRaises(ReviewError):
            self.cleanup()

    def test_shared_media_is_kept_for_unfinished_reviews(self):
        workspace = self.store.read()
        other = copy.deepcopy(workspace["state"]["submissions"][0])
        other.update(id=identifier(), status="In progress")
        workspace["state"]["submissions"].append(other)
        self.store.save(workspace["state"], workspace["revision"])
        self.export()
        result = self.cleanup()
        self.assertEqual(result["removed_files"], 5)  # Only the unused raw parent.
        self.assertTrue(self.store.media_path(self.student).is_file())
        self.assertTrue(self.store.media_path(self.clip).is_file())
        self.store.validate(result["state"])

    def test_failed_file_move_restores_files_and_database(self):
        self.export()
        before = self.store.read()
        paths = {path.name: path.read_bytes() for path in self.store.media.iterdir()}
        rename = Path.rename
        count = 0

        def fail_second_move(source, target):
            nonlocal count
            count += 1
            if count == 2:
                raise OSError("test failure")
            return rename(source, target)

        with patch.object(Path, "rename", fail_second_move):
            with self.assertRaisesRegex(ReviewError, "restored"):
                self.cleanup()
        self.assertEqual(self.store.read()["state"], before["state"])
        self.assertEqual({path.name: path.read_bytes() for path in self.store.media.iterdir()}, paths)

    def test_cleaned_records_cannot_be_forged_changed_or_resurrected(self):
        before = self.store.read()
        before["state"]["submissions"][0]["cleaned_at"] = 1
        with self.assertRaises(ReviewError):
            self.store.save(before["state"], before["revision"])
        self.export()
        result = self.cleanup()
        result["state"]["submissions"][0]["feedback"][0]["note"] = "Rewritten"
        with self.assertRaises(ReviewError):
            self.store.save(result["state"], result["revision"])
        # Library operations must leave even empty timestamped sections intact.
        workspace = self.store.read()
        self.store.delete_library_clip(self.library_id, workspace["revision"])
        self.assertEqual(len(self.store.read()["state"]["submissions"][0]["feedback"]), 2)


if __name__ == "__main__":
    unittest.main()
