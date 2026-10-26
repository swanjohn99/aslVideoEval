import io
import json
import subprocess
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from asl_review.store import ReviewError, Store, identifier


class SourceStorageTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name).resolve()
        self.first = self.root / "Class A"
        self.second = self.root / "Class B"
        self.first.mkdir()
        self.second.mkdir()
        self.store = Store(self.root / "app-data", seed=False)
        self.store.ffmpeg = self.store.ffprobe = None
        workspace = self.store.read()
        self.assignment = identifier()
        workspace["state"]["assignments"] = [{"id": self.assignment, "title": "Practice"}]
        self.store.save(workspace["state"], workspace["revision"])

    def tearDown(self):
        self.temporary.cleanup()

    def configure(self, source):
        self.store.configure_source_folder(str(source), self.store.read()["revision"])

    def upload(self, name="Student.mp4", kind="submission", **extra):
        return self.store.upload(io.BytesIO(b"media bytes"), 11, name, kind, **extra)

    def attach_student(self, asset):
        workspace = self.store.read()
        review_id = identifier()
        workspace["state"]["submissions"].append({"id": review_id, "assignment_id": self.assignment,
            "asset_id": asset["id"], "name": "Student", "status": "In progress", "position": 0,
            "feedback": [{"id": identifier(), "start": 0, "end": 0, "purpose": "Correction",
                          "category": "General feedback", "note": "Subtitle", "clips": []}]})
        workspace["state"]["session"]["submission_id"] = review_id
        self.store.save(workspace["state"], workspace["revision"])
        return review_id

    def test_uploads_and_feedback_records_live_beside_each_source(self):
        self.configure(self.first)
        asset = self.upload()
        self.attach_student(asset)
        self.assertEqual(self.store.media_path(asset["id"]).parent, self.first / "data" / "media")
        record = json.loads((self.first / "data" / "review.json").read_text())
        self.assertEqual(record["submissions"][0]["feedback"][0]["note"], "Subtitle")
        self.assertEqual(list(self.store.media.iterdir()), [])
        self.configure(self.second)
        other = self.upload("Other.mp4")
        self.assertEqual(self.store.media_path(other["id"]).parent, self.second / "data" / "media")
        self.assertTrue(self.store.media_path(asset["id"]).is_file())

    def test_evaluated_folders_create_no_local_data_when_opened_or_saved(self):
        for relative in ("evaluated", "EVALUATED/Week 1"):
            with self.subTest(folder=relative):
                evaluated = self.first / relative
                evaluated.mkdir(parents=True)
                # Match the canonical path recorded by the importer, including
                # the existing directory's casing on Windows.
                source = (evaluated / "Student.mp4").resolve()
                source.write_bytes(b"evaluated video")
                self.configure(evaluated)
                imported = self.store.import_source_folder(self.assignment, self.store.read()["revision"])
                self.assertEqual(imported["imported"], 1)
                asset = next(asset for asset in imported["assets"] if asset.get("source_path") == str(source))
                self.assertEqual(self.store.media_path(asset["id"]), source)
                self.assertEqual(self.store.asset_media_directory(asset["id"]), self.store.media)
                self.store.save(imported["state"], imported["revision"])
                self.configure(evaluated)
                logged = self.store.report_playback_error(asset["id"], "Unsupported playback")
                self.assertEqual(Path(logged["error_log"]), self.store.directory / "errors.log")
                self.assertEqual(list(evaluated.iterdir()), [source])
                self.assertEqual(source.read_bytes(), b"evaluated video")
        self.assertFalse((self.store.directory / "review.json").exists())

    def test_evaluated_folders_do_not_migrate_existing_working_files(self):
        legacy = self.upload()
        self.attach_student(legacy)
        evaluated = self.first / "evaluated"
        evaluated.mkdir()
        old_log = evaluated / "errors.log"
        old_log.write_text("legacy error")
        with self.store.connection() as db:
            asset = self.store.asset(legacy["id"])
            asset["source_path"] = str(evaluated / "Student.mp4")
            db.execute("UPDATE assets SET metadata=? WHERE id=?", (json.dumps(asset), legacy["id"]))
        original = self.store.media_path(legacy["id"])
        with patch.object(self.store, "_relocate_asset") as relocate:
            self.configure(evaluated)
        relocate.assert_not_called()
        self.assertEqual(self.store.media_path(legacy["id"]), original)
        self.assertEqual(list(evaluated.iterdir()), [old_log])

    def test_corrections_follow_the_student_and_shared_library_is_promoted(self):
        self.configure(self.first)
        student = self.upload()
        self.attach_student(student)
        self.configure(self.second)
        correction = self.upload("Correction.webm", kind="correction")
        self.assertEqual(self.store.media_path(correction["id"]).parent, self.first / "data" / "media")
        workspace = self.store.read()
        workspace["state"]["library"].append({"id": identifier(), "asset_id": correction["id"], "title": "Reusable"})
        self.store.save(workspace["state"], workspace["revision"])
        self.assertEqual(self.store.media_path(correction["id"]).parent, self.store.library_media)
        self.assertFalse((self.first / "data" / "media" / correction["filename"]).exists())
        reference = self.upload("Reference.mp4", kind="reference")
        self.assertEqual(self.store.media_path(reference["id"]).parent, self.store.library_media)

    def test_tracking_trims_and_export_temporary_files_stay_with_source(self):
        self.configure(self.first)
        student = self.upload()
        review_id = self.attach_student(student)
        for method in (self.store.tracking_jobs.output_path, self.store.tracking_jobs.points_path):
            self.assertEqual(method(self.store, student["id"]).parent, self.first / "data" / "media")
        with patch.object(self.store, "encode", side_effect=lambda source, dest, *args: dest.write_bytes(b"trimmed")):
            with self.store.connection() as db:
                meta = self.store.asset(student["id"])
                meta["duration"] = 8
                db.execute("UPDATE assets SET metadata=? WHERE id=?", (json.dumps(meta), student["id"]))
            trimmed = self.store.trim(student["id"], 0, 1)
        self.assertEqual(self.store.media_path(trimmed["id"]).parent, self.first / "data" / "media")
        export = self.store.export(review_id, "zip")
        self.assertEqual(Path(export["saved_path"]).parent, self.first)
        self.assertTrue((self.first / "data" / "temp").is_dir())
        self.assertEqual(list((self.first / "data" / "temp").iterdir()), [])

    def test_legacy_working_files_move_when_source_folder_is_opened(self):
        legacy = self.upload()
        self.attach_student(legacy)
        workspace = self.store.read()
        with self.store.connection() as db:
            asset = self.store.asset(legacy["id"])
            asset["source_path"] = str(self.first / "Student.mp4")
            db.execute("UPDATE assets SET metadata=? WHERE id=?", (json.dumps(asset), legacy["id"]))
        old = self.store.media_path(legacy["id"])
        (self.store.media / (legacy["id"] + "-tracking.mp4")).write_bytes(b"tracking")
        self.configure(self.first)
        self.assertFalse(old.exists())
        self.assertEqual(self.store.media_path(legacy["id"]).parent, self.first / "data" / "media")
        self.assertEqual(self.store.media_path(legacy["id"], tracking=True).read_bytes(), b"tracking")
        self.assertEqual(list(self.store.media.iterdir()), [])

    def test_explicit_app_storage_thumbnails_move_to_assignment_data(self):
        source = self.first / "Student.mp4"
        source.write_bytes(b"original student video")
        legacy = self.upload()
        self.attach_student(legacy)
        original = self.store.media_path(legacy["id"])
        thumbnail = self.store.media / (legacy["id"] + ".jpg")
        thumbnail.write_bytes(b"sidebar thumbnail")
        with self.store.connection() as db:
            asset = self.store.asset(legacy["id"])
            asset.update(source_path=str(source), source_folder=str(self.first),
                         direct_source=True, filename=source.name, thumbnail=thumbnail.name,
                         media_directory=str(self.store.media))
            db.execute("UPDATE assets SET metadata=? WHERE id=?", (json.dumps(asset), legacy["id"]))
        original.unlink()

        self.configure(self.first)

        local = self.first / "data" / "media" / thumbnail.name
        self.assertEqual(self.store.media_path(legacy["id"], thumbnail=True), local)
        self.assertEqual(local.read_bytes(), b"sidebar thumbnail")
        self.assertFalse(thumbnail.exists())
        self.assertEqual(self.store.media_path(legacy["id"]), source)
        self.assertEqual(source.read_bytes(), b"original student video")
        self.configure(self.second)
        self.assertEqual(self.store.media_path(legacy["id"], thumbnail=True), local)
        self.configure(self.first)
        self.assertEqual(self.store.media_path(legacy["id"], thumbnail=True), local)

    def test_missing_thumbnails_are_generated_and_cached_in_source_data(self):
        source = self.first / "Student.mp4"
        source.write_bytes(b"source video")
        asset = self.store.import_student_source(source)
        image = self.first / "data" / "media" / f"{asset['id']}.jpg"

        def generate(args, timeout):
            self.assertEqual(Path(args[args.index("-i") + 1]), source)
            self.assertEqual(Path(args[-1]).parent, image.parent)
            Path(args[-1]).write_bytes(b"thumbnail")
            return subprocess.CompletedProcess(args, 0)

        self.store.ffmpeg = "ffmpeg"
        with patch.object(self.store, "command", side_effect=generate) as command:
            self.assertEqual(self.store.media_path(asset["id"], thumbnail=True), image)
            self.assertEqual(image.read_bytes(), b"thumbnail")
            self.store.media_path(asset["id"], thumbnail=True)
            self.assertEqual(command.call_count, 1)
            image.unlink()
            self.store.media_path(asset["id"], thumbnail=True)
            self.assertEqual(command.call_count, 2)
            image.write_bytes(b"")
            self.store.media_path(asset["id"], thumbnail=True)
            self.assertEqual(command.call_count, 3)
        self.assertEqual(source.read_bytes(), b"source video")

    def test_failed_thumbnail_generation_leaves_no_partial_cache(self):
        self.configure(self.first)
        asset = self.upload()
        self.store.ffmpeg = "ffmpeg"

        def fail(args, timeout):
            Path(args[-1]).write_bytes(b"partial image")
            return subprocess.CompletedProcess(args, 1)

        with patch.object(self.store, "command", side_effect=fail):
            with self.assertRaisesRegex(ReviewError, "could not be generated"):
                self.store.media_path(asset["id"], thumbnail=True)
        self.assertEqual(list((self.first / "data" / "media").glob("*.jpg")), [])

    def test_evaluated_thumbnails_use_class_data_and_refresh_after_replacement(self):
        evaluated = self.first / "evaluated"
        evaluated.mkdir()
        source = evaluated / "Student_uploaded.mp4"
        source.write_bytes(b"evaluated video")
        self.store.ffmpeg = "ffmpeg"

        def generate(args, timeout):
            Path(args[-1]).write_bytes(b"thumbnail")
            return subprocess.CompletedProcess(args, 0)

        with patch.object(self.store, "command", side_effect=generate) as command:
            image = self.store.evaluated_thumbnail_path(str(source))
            self.assertEqual(image.parent, self.first / "data" / "media")
            self.assertEqual(self.store.evaluated_thumbnail_path(str(source)), image)
            self.assertEqual(command.call_count, 1)
            source.write_bytes(b"replacement evaluated video")
            self.assertNotEqual(self.store.evaluated_thumbnail_path(str(source)), image)
            self.assertEqual(command.call_count, 2)
        self.assertEqual(list(evaluated.iterdir()), [source])
        with self.assertRaises(ReviewError):
            self.store.evaluated_thumbnail_path(str(self.first / "outside.mp4"))

    def test_evaluated_view_reuses_original_thumbnail_from_parent_data(self):
        original = self.first / "Student.mov"
        original.write_bytes(b"original")
        asset = self.store.import_student_source(original)
        media = self.first / "data" / "media"
        image = media / f"{asset['id']}.jpg"
        image.write_bytes(b"existing thumbnail")
        evaluated = self.first / "evaluated"
        evaluated.mkdir()
        source = evaluated / "Student (1)_uploaded.mp4"
        source.write_bytes(b"evaluated video")
        with patch.object(self.store, "command") as command:
            self.assertEqual(self.store.evaluated_thumbnail_path(str(source)), image)
            command.assert_not_called()
        self.assertEqual(image.read_bytes(), b"existing thumbnail")
        image.unlink()
        original.unlink()
        self.store.ffmpeg = "ffmpeg"

        def generate(args, timeout):
            self.assertEqual(Path(args[args.index("-i") + 1]), source)
            Path(args[-1]).write_bytes(b"regenerated thumbnail")
            return subprocess.CompletedProcess(args, 0)

        with patch.object(self.store, "command", side_effect=generate):
            self.assertEqual(self.store.evaluated_thumbnail_path(str(source)), image)
        self.assertEqual(image.read_bytes(), b"regenerated thumbnail")

    def test_missing_source_and_failed_moves_keep_media_available(self):
        legacy = self.upload()
        original = self.store.media_path(legacy["id"])
        with patch("asl_review.store.shutil.move", side_effect=OSError("test failure")):
            with self.assertRaises(OSError):
                self.store._relocate_asset(legacy["id"], self.first / "data" / "media")
        self.assertEqual(self.store.media_path(legacy["id"]), original)
        self.configure(self.first)
        self.first.rename(self.root / "Disconnected")
        with self.assertRaises(ReviewError):
            self.upload()
        self.assertEqual(list(self.store.media.iterdir()), [original])

    def test_cleanup_removes_source_working_media_and_updates_local_text_record(self):
        self.configure(self.first)
        student = self.upload()
        review_id = self.attach_student(student)
        self.store.ffmpeg = self.store.ffprobe = "test-tool"
        with patch("asl_review.video_export.render_video", side_effect=lambda store, review, path: path.write_bytes(b"evaluated")):
            exported = self.store.export(review_id)
        result = self.store.cleanup_reviews([review_id], self.store.read()["revision"])
        self.assertEqual(result["cleaned_reviews"], 1)
        self.assertEqual(list((self.first / "data" / "media").iterdir()), [])
        self.assertEqual(list((self.first / "data" / "temp").iterdir()), [])
        self.assertTrue(Path(exported["saved_path"]).is_file())
        record = json.loads((self.first / "data" / "review.json").read_text())
        self.assertTrue(record["submissions"][0]["cleaned_at"])
        self.assertEqual(record["submissions"][0]["feedback"][0]["note"], "Subtitle")
        self.assertEqual(list(self.store.media.iterdir()), [])

    def test_browsing_during_an_export_defers_migration_and_keeps_new_uploads_local(self):
        self.store.export_jobs.jobs["active"] = {"status": "running"}
        configured = self.store.configure_source_folder(str(self.first), self.store.read()["revision"])
        self.assertTrue(configured["storage_migration_deferred"])
        self.assertEqual(self.store.media_path(self.upload()["id"]).parent, self.first / "data" / "media")

    def test_missing_legacy_submission_copy_plays_original_without_changing_it(self):
        source = self.first / "Student.mp4"
        source.write_bytes(b"original student video")
        student = self.upload(source_path=str(source))
        managed = self.store.media_path(student["id"])
        self.assertNotEqual(managed, source)
        managed.unlink()
        self.assertEqual(self.store.media_path(student["id"]), source)
        self.assertEqual(source.read_bytes(), b"original student video")
        with self.assertRaises(ReviewError):
            self.store.media_path(student["id"], thumbnail=True)
        source.unlink()
        with self.assertRaisesRegex(ReviewError, "saved video is unavailable"):
            self.store.media_path(student["id"])

    def test_missing_teacher_or_trimmed_video_does_not_fall_back_to_original(self):
        source = self.first / "Original.mp4"
        source.write_bytes(b"original video")
        for kind, parent in (("reference", None), ("submission", identifier())):
            with self.subTest(kind=kind):
                asset = self.upload(kind=kind, source_path=str(source))
                managed = self.store.media_path(asset["id"])
                with self.store.connection() as db:
                    asset["parent_id"] = parent
                    db.execute("UPDATE assets SET metadata=? WHERE id=?", (json.dumps(asset), asset["id"]))
                managed.unlink()
                with self.assertRaisesRegex(ReviewError, "saved video is unavailable"):
                    self.store.media_path(asset["id"])

    def test_browse_and_import_are_not_blocked_by_an_unchanged_missing_ready_video(self):
        student = self.upload()
        review_id = self.attach_student(student)
        workspace = self.store.read()
        workspace["state"]["submissions"][0]["status"] = "Ready"
        self.store.save(workspace["state"], workspace["revision"])
        self.store.media_path(student["id"]).unlink()
        source = self.second / "New student.mp4"
        source.write_bytes(b"new student video")
        self.configure(self.second)
        imported = self.store.import_source_folder(self.assignment, self.store.read()["revision"])
        self.assertEqual(imported["imported"], 1)
        old = next(item for item in imported["state"]["submissions"] if item["id"] == review_id)
        self.assertEqual(old["status"], "Ready")
        self.assertEqual(old["feedback"][0]["note"], "Subtitle")
        old["position"] = 1
        self.store.save(imported["state"], imported["revision"])
        workspace = self.store.read()
        workspace["state"]["submissions"][0]["feedback"][0]["note"] = "Changed feedback"
        with self.assertRaisesRegex(ReviewError, "saved video is unavailable"):
            self.store.save(workspace["state"], workspace["revision"])
        with self.assertRaises(ReviewError):
            self.store.validate(self.store.read()["state"])

    def test_marking_review_ready_still_requires_saved_video(self):
        student = self.upload()
        self.attach_student(student)
        self.store.media_path(student["id"]).unlink()
        workspace = self.store.read()
        workspace["state"]["submissions"][0]["status"] = "Ready"
        with self.assertRaisesRegex(ReviewError, "saved video is unavailable"):
            self.store.save(workspace["state"], workspace["revision"])


if __name__ == "__main__":
    unittest.main()
