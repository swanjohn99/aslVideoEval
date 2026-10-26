import io
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
import urllib.error
import urllib.request
import zipfile

from asl_review.server import Server
from asl_review.store import Conflict, ReviewError, Store, identifier


class SourceFolderTests(unittest.TestCase):
    def setUp(self):
        self.test_root = Path(__file__).resolve().parents[1] / "test-results" / "source-folders"
        self.test_root.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(prefix="case-", dir=self.test_root)
        self.root = Path(self.temporary.name)
        self.store = Store(self.root / "workspace", seed=False)
        # These tests exercise storage and routing, without encoding real media.
        self.store.ffmpeg = self.store.ffprobe = None
        self.assignment = identifier()
        self.other_assignment = identifier()
        workspace = self.store.read()
        workspace["state"]["assignments"] = [
            {"id": self.assignment, "title": "First assignment"},
            {"id": self.other_assignment, "title": "Second assignment"},
        ]
        self.store.save(workspace["state"], workspace["revision"])

    def tearDown(self):
        self.assertTrue(self.root.resolve().is_relative_to(self.test_root.resolve()))
        self.temporary.cleanup()

    def folder(self, name="ASL class – October"):
        path = self.root / name
        path.mkdir()
        return path.resolve()

    def configure(self, path):
        return self.store.configure_source_folder(str(path), self.store.read()["revision"])

    def test_deleted_source_is_hidden_without_losing_review_and_recovers_when_restored(self):
        source = self.folder()
        video = source / "Student.mp4"
        video.write_bytes(b"student source")
        self.configure(source)
        imported = self.import_folder()
        student = imported["state"]["submissions"][0]
        self.add_feedback(student["id"])
        before = self.store.read()
        video.unlink()
        missing = self.store.read()
        asset = next(asset for asset in missing["assets"] if asset["id"] == student["asset_id"])
        self.assertTrue(asset["source_missing"])
        self.assertEqual(missing["state"], before["state"])
        self.assertEqual(missing["revision"], before["revision"])
        video.write_bytes(b"student source")
        restored = self.import_folder()
        self.assertEqual(restored["imported"], 0)
        self.assertFalse(next(asset for asset in restored["assets"] if asset["id"] == student["asset_id"])["source_missing"])
        self.assertEqual(restored["state"]["submissions"], before["state"]["submissions"])

    def test_optional_submission_log_is_scoped_to_the_current_folder(self):
        source = self.folder()
        self.assertEqual(self.store.read(source_folder=str(source))["not_submitted"], [])
        data = source / "data"
        data.mkdir()
        log = data / "student_submission_log.json"
        log.write_text(json.dumps({
            "https://learn.vccs.edu|805064|20117591|1": {
                "studentId": "1", "studentName": "Student Missing", "hasAttachments": False,
                "downloaded": False, "files": [],
            },
            "2": {"studentId": "2", "studentName": "Student Submitted", "hasAttachments": True, "downloaded": True},
            "3": {"studentId": "3", "studentName": "Download Failed", "hasAttachments": True, "downloaded": False},
        }), encoding="utf-8")
        expected = [{"id": "1", "name": "Student Missing", "status": "Not Submitted"}]
        workspace = self.store.folder_view(str(source), self.assignment)
        self.assertEqual(workspace["not_submitted"], expected)
        self.assertEqual(workspace["state"]["submissions"], [])
        self.assertEqual(self.store.read(source_folder=str(self.folder("Other class")))["not_submitted"], [])
        evaluated = source / "evaluated"
        evaluated.mkdir()
        self.assertEqual(self.store.read(source_folder=str(evaluated))["not_submitted"], [])
        log.unlink()
        self.assertEqual(self.store.read(source_folder=str(source))["not_submitted"], [])

    def test_submission_log_refreshes_without_persisting_placeholder_reviews(self):
        log = self.store.directory / "student_submission_log.json"
        entry = {"studentId": "1", "studentName": "Student Missing", "hasAttachments": False, "downloaded": False}
        log.write_text(json.dumps({"1": entry, "duplicate": entry, "invalid": None, "blank": {"hasAttachments": False}}), encoding="utf-8-sig")
        workspace = self.store.read()
        self.assertEqual(len(workspace["not_submitted"]), 1)
        self.store.save(workspace["state"], workspace["revision"])
        self.assertEqual(self.store.read()["state"]["submissions"], [])
        entry["hasAttachments"] = True
        log.write_text(json.dumps({"1": entry}), encoding="utf-8")
        self.assertEqual(self.store.read()["not_submitted"], [])

    def test_local_video_overrides_stale_no_attachments_log_by_student_id(self):
        source = self.folder()
        data = source / "data"
        data.mkdir()
        log = data / "student_submission_log.json"
        log.write_text(json.dumps({
            "1462420": {"studentId": "1462420", "studentName": "Frances Stec", "hasAttachments": False, "downloaded": False},
            "99": {"studentId": "99", "studentName": "Frances Stec", "hasAttachments": False, "downloaded": False},
        }), encoding="utf-8")
        video = source / "Frances Stec_1462420_Sx6YpwMrkG-JxNAK_HrsmA.mp4"
        video.write_bytes(b"video")
        expected = [{"id": "99", "name": "Frances Stec", "status": "Not Submitted"}]
        self.assertEqual(self.store.read(source_folder=str(source))["not_submitted"], expected)
        video.unlink()
        self.assertEqual(len(self.store.read(source_folder=str(source))["not_submitted"]), 2)
        for filename in ["Frances Stec_1462420_clip.partial.mp4", "Frances Stec_1462420_clip.txt"]:
            (source / filename).write_bytes(b"incomplete or unsupported")
        evaluated = source / "evaluated"
        evaluated.mkdir()
        (evaluated / video.name).write_bytes(b"export")
        self.assertEqual(len(self.store.read(source_folder=str(source))["not_submitted"]), 2)

    def test_plain_video_name_overrides_stale_submission_log(self):
        source = self.folder()
        (source / "data").mkdir()
        (source / "data" / "student_submission_log.json").write_text(json.dumps({
            "1": {"studentId": "1", "studentName": "Frances Stec", "hasAttachments": False},
        }), encoding="utf-8")
        (source / "frances stec.MOV").write_bytes(b"video")
        self.assertEqual(self.store.read(source_folder=str(source))["not_submitted"], [])

    def test_invalid_external_submission_log_does_not_block_workspace(self):
        log = self.store.directory / "student_submission_log.json"
        for contents in ["{", "null", "[]", '{"student": "invalid"}']:
            with self.subTest(contents=contents):
                log.write_text(contents, encoding="utf-8")
                self.assertEqual(self.store.read()["not_submitted"], [])

    def import_folder(self, assignment=None):
        return self.store.import_source_folder(assignment or self.assignment, self.store.read()["revision"])

    def add_upload(self, name="Student.mp4", payload=b"student source"):
        asset = self.store.upload(io.BytesIO(payload), len(payload), name, "submission")
        workspace = self.store.read()
        submission_id = identifier()
        workspace["state"]["submissions"].append({
            "id": submission_id,
            "assignment_id": self.assignment,
            "asset_id": asset["id"],
            "name": Path(name).stem,
            "status": "Unreviewed",
            "position": 0,
            "feedback": [],
        })
        self.store.save(workspace["state"], workspace["revision"])
        return submission_id, asset

    def assert_export_in(self, result, directory):
        destination = directory / result["filename"]
        self.assertEqual(Path(result["saved_directory"]), directory)
        self.assertEqual(Path(result["saved_path"]), destination)
        self.assertTrue(destination.is_file())
        self.assertEqual(self.store.export_path(result["filename"]), destination)
        with zipfile.ZipFile(destination) as package:
            self.assertIn("index.html", package.namelist())
        return destination

    def add_feedback(self, submission_id):
        workspace = self.store.read()
        submission = next(item for item in workspace["state"]["submissions"] if item["id"] == submission_id)
        submission["feedback"].append({
            "id": identifier(), "start": 0, "end": 0, "purpose": "Correction",
            "category": "General feedback", "note": "Keep practicing this sign.", "clips": [],
        })
        self.store.save(workspace["state"], workspace["revision"])

    def test_setting_persists_and_can_be_cleared(self):
        source = self.folder()
        expected_output = source
        configured = self.configure(source)
        self.assertEqual(Path(configured["source_folder"]), source)
        self.assertEqual(Path(configured["output_folder"]), expected_output)
        self.assertEqual(Path(configured["state"]["session"]["source_folder"]), source)
        reopened = Store(self.store.directory, seed=False).read()
        self.assertEqual(reopened["source_folder"], configured["source_folder"])
        self.assertEqual(reopened["output_folder"], configured["output_folder"])
        cleared = self.configure("")
        self.assertFalse(cleared["source_folder"])
        self.assertEqual(Path(cleared["output_folder"]), self.store.exports)

    def test_export_indicator_follows_evaluated_files_and_uploaded_renames(self):
        source = self.folder()
        (source / "Student One.mov").write_bytes(b"source")
        self.configure(source)
        self.import_folder()
        evaluated = source / "evaluated"
        evaluated.mkdir()

        def count():
            return self.store.read()["state"]["submissions"][0]["evaluated_export_count"]

        def uploaded_status():
            return self.store.read()["state"]["submissions"][0]["evaluated_uploaded"]

        self.assertEqual(count(), 0)
        self.assertFalse(uploaded_status())
        exported = evaluated / "Student One.mp4"
        exported.write_bytes(b"evaluated")
        self.assertEqual(count(), 1)
        self.assertFalse(uploaded_status())
        uploaded = exported.with_stem("Student One_uploaded")
        exported.rename(uploaded)
        self.assertEqual(count(), 1)
        self.assertTrue(uploaded_status())
        previous = evaluated / "Student One (1)_uploaded.mp4"
        previous.write_bytes(b"previous")
        self.assertEqual(count(), 2)
        uploaded.unlink()
        previous.unlink()
        self.assertEqual(count(), 0)
        self.assertFalse(uploaded_status())

    def test_export_indicator_ignores_saved_history_and_unrelated_files(self):
        source = self.folder()
        self.configure(source)
        student, _ = self.add_upload("Student.mp4")
        workspace = self.store.read()
        submission = workspace["state"]["submissions"][0]
        submission.update(status="Exported", export_count=9, evaluated_export_count=99,
                          last_export={"filename": "Student.mp4", "path": str(source / "Student.mp4")})
        self.store.save(workspace["state"], workspace["revision"])
        (source / "Student.mp4").write_bytes(b"outside evaluated")
        evaluated = source / "evaluated"
        evaluated.mkdir()
        for name in ["Student Two.mp4", "Student_uploaded_extra.mp4", "Student.partial.mp4", "Student.zip"]:
            (evaluated / name).write_bytes(b"unrelated")
        (evaluated / "Student_uploaded.mp4").mkdir()
        self.assertEqual(self.store.read()["state"]["submissions"][0]["evaluated_export_count"], 0)

    def test_export_indicator_uses_each_videos_original_source_folder(self):
        source = self.folder()
        (source / "Student.mp4").write_bytes(b"source")
        self.configure(source)
        self.import_folder()
        evaluated = source / "evaluated"
        evaluated.mkdir()
        (evaluated / "Student_uploaded.mp4").write_bytes(b"uploaded")
        self.configure(self.folder("Another class"))
        self.assertEqual(self.store.read()["state"]["submissions"][0]["evaluated_export_count"], 1)

    def test_invalid_folders_do_not_change_saved_setting(self):
        source = self.folder()
        self.configure(source)
        file_path = self.root / "not-a-folder.mp4"
        file_path.write_bytes(b"video")
        before = self.store.read()
        for invalid in [self.root / "missing", file_path, Path(source.anchor), "relative-folder"]:
            with self.subTest(path=str(invalid)), self.assertRaises(ReviewError):
                self.configure(invalid)
            self.assertEqual(self.store.read(), before)

    def test_stale_setting_and_import_requests_do_not_modify_workspace(self):
        source = self.folder()
        (source / "Student.mp4").write_bytes(b"source")
        stale_revision = self.store.read()["revision"]
        self.configure(source)
        before = self.store.read()
        with self.assertRaises(Conflict):
            self.store.configure_source_folder("", stale_revision)
        with self.assertRaises(Conflict):
            self.store.import_source_folder(self.assignment, stale_revision)
        self.assertEqual(self.store.read(), before)

    def test_data_folders_cannot_replace_the_selected_source(self):
        source = self.folder()
        self.configure(source)
        data = source / "data"
        nested = data / "media"
        nested.mkdir(parents=True, exist_ok=True)
        (nested / "Correction.mp4").write_bytes(b"working file")
        mixed_case = source / "Data"
        mixed_case.mkdir(exist_ok=True)
        alias = source / "working-files"
        try:
            alias.symlink_to(nested, target_is_directory=True)
        except OSError:
            alias = nested
        before = self.store.read()
        for folder in (data, nested, mixed_case, alias):
            with self.subTest(folder=folder):
                with patch.dict(os.environ, {"ASL_TEST_SOURCE_FOLDER": str(folder)}):
                    with self.assertRaisesRegex(ReviewError, 'working files'):
                        self.store.pick_and_import_source_folder(self.assignment, before["revision"])
                with self.assertRaisesRegex(ReviewError, 'working files'):
                    self.configure(folder)
                with self.assertRaisesRegex(ReviewError, 'working files'):
                    self.store.browse_folders(str(folder))
                self.assertEqual(self.store.read(), before)
                self.assertFalse((folder / "data").exists())

    def test_import_rejects_a_previously_saved_data_folder(self):
        source = self.folder()
        nested = source / "data" / "media"
        nested.mkdir(parents=True)
        (nested / "Correction.mp4").write_bytes(b"working file")
        workspace = self.store.read()
        workspace["state"]["session"]["source_folder"] = str(nested)
        self.store.save(workspace["state"], workspace["revision"])
        before = self.store.read()
        with self.assertRaisesRegex(ReviewError, 'working files'):
            self.import_folder()
        self.assertEqual(self.store.read(), before)

    def test_pick_and_import_uses_native_picker_override(self):
        source = self.folder()
        (source / "Student.mp4").write_bytes(b"source")
        with patch.dict(os.environ, {"ASL_TEST_SOURCE_FOLDER": str(source)}):
            result = self.store.pick_and_import_source_folder(self.assignment, self.store.read()["revision"])
        self.assertFalse(result["cancelled"])
        self.assertEqual(result["imported"], 1)
        self.assertEqual(Path(result["source_folder"]), source)

    def test_pick_cancelled_leaves_workspace_unchanged(self):
        before = self.store.read()
        with patch.dict(os.environ, {"ASL_TEST_SOURCE_FOLDER": ""}):
            result = self.store.pick_and_import_source_folder(self.assignment, before["revision"])
        self.assertTrue(result["cancelled"])
        self.assertEqual(self.store.read(), before)

    def test_browser_lists_folders_and_previews_the_source_directory(self):
        source = self.folder()
        child = source / "Next class"
        child.mkdir()
        (source / "data" / "media").mkdir(parents=True)
        (source / "Student.mp4").write_bytes(b"source")
        (child / "Nested.mp4").write_bytes(b"nested")
        (source / "notes.txt").write_text("not a video", encoding="utf-8")
        listing = self.store.browse_folders(str(source))
        self.assertEqual(Path(listing["path"]), source)
        self.assertEqual(Path(listing["parent"]), source.parent)
        self.assertEqual(Path(listing["output_folder"]), source)
        listed = {item["name"]: Path(item["path"]) for item in listing["folders"]}
        self.assertEqual(listed, {child.name: child})
        self.assertEqual(listing["video_count"], 1)
        self.assertEqual([item["name"] for item in listing["videos"]], ["Student.mp4"])

    def test_import_references_sources_and_repeated_import_skips_same_assignment(self):
        source = self.folder()
        originals = {"Student One.mp4": b"first original", "Student Two.MOV": b"second original"}
        for name, payload in originals.items():
            (source / name).write_bytes(payload)
        self.configure(source)
        result = self.import_folder()
        self.assertEqual(result["imported"], 2)
        self.assertEqual(result["skipped"], 0)
        self.assertEqual(result["errors"], [])
        submissions = result["state"]["submissions"]
        self.assertEqual(len(submissions), 2)
        for submission in submissions:
            asset = self.store.asset(submission["asset_id"])
            original = Path(asset["source_path"])
            self.assertEqual(Path(asset["source_folder"]), source)
            self.assertEqual(original.parent, source)
            self.assertEqual(original.read_bytes(), originals[original.name])
            managed = self.store.media_path(asset["id"])
            self.assertEqual(managed, original)
            self.assertTrue(asset["direct_source"])
            self.assertEqual(managed.read_bytes(), originals[original.name])
        repeated = self.import_folder()
        self.assertEqual(repeated["imported"], 0)
        self.assertEqual(repeated["skipped"], 2)
        self.assertEqual(repeated["errors"], [])
        self.assertEqual(repeated["state"]["submissions"], submissions)
        another_assignment = self.import_folder(self.other_assignment)
        self.assertEqual(another_assignment["imported"], 2)
        self.assertEqual(len(another_assignment["state"]["submissions"]), 4)

    def test_import_ignores_non_video_files_and_nested_folders(self):
        source = self.folder()
        (source / "Student.mp4").write_bytes(b"source")
        (source / "instructions.txt").write_text("Assignment instructions", encoding="utf-8")
        nested = source / "Another assignment"
        nested.mkdir()
        (nested / "Other student.mp4").write_bytes(b"other source")
        self.configure(source)
        result = self.import_folder()
        self.assertEqual(result["imported"], 1)
        self.assertEqual(result["errors"], [])
        self.assertEqual(len(result["state"]["submissions"]), 1)

    def test_one_unreadable_video_does_not_prevent_other_imports(self):
        source = self.folder()
        (source / "Student.mp4").write_bytes(b"valid source")
        broken = source / "Empty video.mp4"
        broken.write_bytes(b"")
        self.configure(source)
        result = self.import_folder()
        self.assertEqual(result["imported"], 1)
        self.assertEqual(len(result["errors"]), 1)
        self.assertIn(broken.name, result["errors"][0])
        self.assertEqual(len(result["state"]["submissions"]), 1)
        self.assertEqual(broken.read_bytes(), b"")

    def test_failed_import_log_updates_in_place_across_restarts(self):
        source = self.folder()
        name = "Unreadable – student.mov"
        (source / name).write_bytes(b"")
        self.configure(source)
        self.import_folder()
        first = json.loads((source / "data" / "errors.log").read_text(encoding="utf-8"))
        self.assertEqual(list(first), [name])
        self.assertEqual(first[name]["message"], f"Failed to load {name}")
        self.assertIn("1 GB", first[name]["reason"])
        self.store = Store(self.store.directory, seed=False)
        self.store.ffmpeg = self.store.ffprobe = None
        (source / "Second.mp4").write_bytes(b"")
        self.import_folder()
        latest = json.loads((source / "data" / "errors.log").read_text(encoding="utf-8"))
        self.assertEqual(set(latest), {name, "Second.mp4"})
        self.assertGreater(latest[name]["timestamp"], first[name]["timestamp"])
        self.assertEqual(latest[name]["reason"], first[name]["reason"])

    def test_playback_log_uses_original_folder_and_does_not_change_workspace(self):
        source = self.folder()
        (source / "Student.mov").write_bytes(b"source")
        self.configure(source)
        imported = self.import_folder()
        asset_id = imported["state"]["submissions"][0]["asset_id"]
        self.configure(self.folder("Another folder"))
        before = self.store.read()
        server = Server(("127.0.0.1", 0), self.store)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            for reason in ("Browser error 3", "Browser error 4"):
                request = urllib.request.Request(
                    f"http://127.0.0.1:{server.server_port}/api/playback-error",
                    data=json.dumps({"asset_id": asset_id, "reason": reason}).encode(),
                    headers={"Content-Type": "application/json"})
                with urllib.request.urlopen(request) as response:
                    self.assertEqual(json.load(response)["error_log"], str(source / "data" / "errors.log"))
            log = json.loads((source / "data" / "errors.log").read_text())
            self.assertEqual(list(log), ["Student.mov"])
            self.assertEqual(log["Student.mov"]["reason"], "Browser error 4")
            self.assertEqual(before, self.store.read())
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_unwritable_log_is_reported_without_hiding_import_failure(self):
        source = self.folder()
        (source / "Broken.mov").write_bytes(b"")
        (source / "Student.mp4").write_bytes(b"source")
        (source / "data" / "errors.log").mkdir(parents=True)
        self.configure(source)
        result = self.import_folder()
        self.assertEqual(result["imported"], 1)
        self.assertTrue(any("Failed to load Broken.mov" in error for error in result["errors"]))
        self.assertTrue(any("Could not update" in error for error in result["errors"]))

    def test_failed_browser_upload_logs_in_configured_folder(self):
        source = self.folder()
        self.configure(source)
        for _ in range(2):
            with self.assertRaises(ReviewError):
                self.store.upload(io.BytesIO(b""), 0, "Broken.mov", "submission")
        self.assertEqual(list(json.loads((source / "data" / "errors.log").read_text())), ["Broken.mov"])

    def test_browser_uploads_record_their_source_folder_without_tagging_teacher_media(self):
        source = self.folder()
        self.configure(source)
        _, asset = self.add_upload()
        self.assertEqual(Path(asset["source_folder"]), source)
        for kind in ("correction", "reference"):
            with self.subTest(kind=kind):
                teacher = self.store.upload(io.BytesIO(b"teacher"), 7, "Teacher.mp4", kind)
                self.assertFalse(teacher.get("source_folder"))
                self.assertFalse(teacher.get("source_path"))

    def test_exports_follow_each_submission_after_source_setting_changes(self):
        source_a = self.folder("Class A")
        source_b = self.folder("Class B")
        (source_a / "Student A.mp4").write_bytes(b"student A source")
        self.configure(source_a)
        imported = self.import_folder()
        student_a = imported["state"]["submissions"][0]["id"]
        self.configure(source_b)
        student_b, _ = self.add_upload("Student B.mp4", b"student B source")
        self.configure(self.folder("Class C"))
        self.add_feedback(student_a)
        self.add_feedback(student_b)
        exported_a = self.store.export(student_a, format="zip")
        exported_b = self.store.export(student_b, format="zip")
        self.assert_export_in(exported_a, source_a)
        self.assert_export_in(exported_b, source_b)
        self.assertEqual((source_a / "Student A.mp4").read_bytes(), b"student A source")
        self.assertFalse(list(self.store.exports.glob("*.zip")))

    def test_legacy_submission_uses_current_setting_then_default_when_cleared(self):
        student, asset = self.add_upload()
        self.assertFalse(asset.get("source_folder"))
        source = self.folder()
        self.configure(source)
        self.add_feedback(student)
        exported = self.store.export(student, format="zip")
        external_path = self.assert_export_in(exported, source)
        self.configure("")
        fallback = self.store.export(student, format="zip")
        self.assert_export_in(fallback, self.store.exports)
        self.assertEqual(self.store.export_path(exported["filename"]), external_path)

    def test_unwritable_output_destination_leaves_review_unchanged(self):
        source = self.folder()
        self.configure(source)
        student, asset = self.add_upload()
        self.add_feedback(student)
        blocker = self.root / "blocked-output"
        blocker.write_bytes(b"A file already occupies the output folder path")
        metadata = self.store.asset(asset["id"])
        metadata["source_path"] = str(blocker / "Student.mp4")
        with self.store.connection() as db:
            db.execute("UPDATE assets SET metadata=? WHERE id=?", (json.dumps(metadata), asset["id"]))
        before = self.store.read()
        with self.assertRaises(ReviewError):
            self.store.export(student, format="zip")
        self.assertEqual(self.store.read(), before)
        self.assertEqual(blocker.read_bytes(), b"A file already occupies the output folder path")

    def test_exports_remain_downloadable_after_setting_change_and_restart(self):
        source = self.folder()
        self.configure(source)
        student, _ = self.add_upload()
        self.add_feedback(student)
        result = self.store.export(student, format="zip")
        destination = self.assert_export_in(result, source)
        self.configure(self.folder("Later assignment"))
        reopened = Store(self.store.directory, seed=False)
        self.assertEqual(reopened.export_path(result["filename"]), destination)
        server = Server(("127.0.0.1", 0), reopened)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        url = f"http://127.0.0.1:{server.server_port}"
        try:
            with urllib.request.urlopen(url + result["url"]) as response:
                self.assertEqual(response.status, 200)
                self.assertEqual(response.read(), destination.read_bytes())
            with self.assertRaises(urllib.error.HTTPError) as missing:
                urllib.request.urlopen(url + "/exports/unknown.zip")
            self.assertEqual(missing.exception.code, 404)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def wait_export(self, submission_id):
        status = {}
        for _ in range(150):
            status = self.store.export_status(submission_id)
            if status["status"] in ("ready", "error"):
                return status
            time.sleep(0.02)
        self.fail(f"export did not finish: {status}")

    def test_video_export_runs_in_the_background_beside_the_source_video(self):
        source = self.folder("Class A")
        (source / "Student.mp4").write_bytes(b"student source")
        self.configure(source)
        student = self.import_folder()["state"]["submissions"][0]["id"]
        self.add_feedback(student)
        self.store.ffmpeg = self.store.ffprobe = "ffmpeg"
        started, release, calls = threading.Event(), threading.Event(), []

        def slow(store, submission, destination):
            calls.append(destination)
            started.set()
            release.wait(3)
            destination.write_bytes(b"combined")

        with patch("asl_review.video_export.render_video", side_effect=slow):
            try:
                first = self.store.start_export(student)
                self.assertTrue(started.wait(2))
                self.assertEqual(first["status"], "running")
                self.assertEqual(Path(first["saved_directory"]), source / "evaluated")
                self.assertEqual(Path(first["saved_path"]).name, "Student.mp4")
                self.assertFalse(Path(first["saved_path"]).is_file())
                self.assertNotEqual(self.store.read()["state"]["submissions"][0]["status"], "Exported")
                second = self.store.start_export(student)
                self.assertEqual(second["status"], "running")
                self.assertEqual(second["filename"], first["filename"])
                release.set()
                status = self.wait_export(student)
            finally:
                release.set()
        self.assertEqual(status["status"], "ready")
        self.assertEqual(len(calls), 1)
        self.assertEqual(Path(status["saved_path"]).read_bytes(), b"combined")
        self.assertEqual(Path(status["saved_path"]).parent, source / "evaluated")
        self.assertEqual(Path(status["saved_path"]).name, "Student.mp4")
        self.assertEqual(self.store.read()["state"]["submissions"][0]["status"], "Exported")
        self.assertEqual(list(source.glob("*.partial.*")), [])

    def test_background_export_failure_leaves_the_review_and_source_video(self):
        source = self.folder("Class A")
        (source / "Student.mp4").write_bytes(b"student source")
        self.configure(source)
        student = self.import_folder()["state"]["submissions"][0]["id"]
        self.add_feedback(student)
        self.store.ffmpeg = self.store.ffprobe = "ffmpeg"
        before = self.store.read()

        def boom(store, submission, destination):
            raise ReviewError("Combined video export failed. Original videos and feedback remain saved.")

        with patch("asl_review.video_export.render_video", side_effect=boom):
            self.store.start_export(student)
            status = self.wait_export(student)
        self.assertEqual(status["status"], "error")
        self.assertIn("remain saved", status["error"])
        self.assertEqual(self.store.read(), before)
        self.assertEqual(sorted(path.name for path in source.glob("*.mp4")), ["Student.mp4"])
        self.assertEqual(list(source.glob("*.partial.*")), [])

    def test_rendered_video_in_the_source_folder_is_not_imported_again(self):
        source = self.folder("Class A")
        (source / "Student.mp4").write_bytes(b"student source")
        self.configure(source)
        student = self.import_folder()["state"]["submissions"][0]["id"]
        self.add_feedback(student)
        self.store.ffmpeg = self.store.ffprobe = "ffmpeg"
        with patch("asl_review.video_export.render_video", side_effect=lambda store, submission, destination: destination.write_bytes(b"combined")):
            result = self.store.export(student)
        self.assertEqual(Path(result["saved_path"]).parent, source / "evaluated")
        self.assertEqual(Path(result["saved_path"]).name, "Student.mp4")
        again = self.import_folder()
        self.assertEqual(again["imported"], 0)
        self.assertEqual(len(again["state"]["submissions"]), 1)
        self.assertEqual((source / "Student.mp4").read_bytes(), b"student source")

    def test_repeat_video_export_keeps_the_original_name(self):
        source = self.folder("Class A")
        (source / "Student One.mp4").write_bytes(b"student source")
        self.configure(source)
        student = self.import_folder()["state"]["submissions"][0]["id"]
        self.add_feedback(student)
        self.store.ffmpeg = self.store.ffprobe = "ffmpeg"
        evaluated = source / "evaluated"

        def render(payload):
            def write(store, submission, destination):
                destination.write_bytes(payload)
            return write

        with patch("asl_review.video_export.render_video", side_effect=render(b"first")):
            first = self.store.export(student)
        self.assertEqual(first["filename"], "Student One.mp4")
        self.assertEqual(Path(first["saved_path"]), evaluated / "Student One.mp4")
        self.assertEqual((evaluated / "Student One.mp4").read_bytes(), b"first")
        self.assertEqual((source / "Student One.mp4").read_bytes(), b"student source")

        with patch("asl_review.video_export.render_video", side_effect=render(b"second")):
            second = self.store.export(student)
        self.assertEqual(second["filename"], "Student One.mp4")
        self.assertEqual((evaluated / "Student One.mp4").read_bytes(), b"second")
        self.assertEqual((evaluated / "Student One (1).mp4").read_bytes(), b"first")
        self.assertEqual(second["export_count"], 2)

        with patch("asl_review.video_export.render_video", side_effect=render(b"third")):
            third = self.store.export(student)
        self.assertEqual((evaluated / "Student One.mp4").read_bytes(), b"third")
        self.assertEqual((evaluated / "Student One (1).mp4").read_bytes(), b"first")
        self.assertEqual((evaluated / "Student One (2).mp4").read_bytes(), b"second")
        self.assertEqual(third["export_count"], 3)
        self.assertEqual(self.store.export_path("Student One.mp4").read_bytes(), b"third")
        self.assertEqual(self.store.export_path("Student One (1).mp4").read_bytes(), b"first")
        self.assertEqual(self.store.export_path("Student One (2).mp4").read_bytes(), b"second")
        self.assertEqual(sorted(path.name for path in source.glob("*.mp4")), ["Student One.mp4"])

        def boom(store, submission, destination):
            raise ReviewError("Combined video export failed. Original videos and feedback remain saved.")

        with patch("asl_review.video_export.render_video", side_effect=boom):
            self.store.start_export(student)
            status = self.wait_export(student)
        self.assertEqual(status["status"], "error")
        self.assertEqual((evaluated / "Student One.mp4").read_bytes(), b"third")
        self.assertFalse((evaluated / "Student One (3).mp4").exists())

    def test_repeat_export_uses_a_short_counted_name(self):
        student, _ = self.add_upload("A very long student name that should shrink.mp4")
        self.add_feedback(student)
        first = self.store.export(student, format="zip")
        second = self.store.export(student, format="zip")
        self.assertEqual(first["filename"], "A-very-long-s[1].zip")
        self.assertEqual(second["filename"], "A-very-long-s[2].zip")
        self.assertLessEqual(len(first["filename"]), 20)
        self.assertLessEqual(len(second["filename"]), 20)
        self.assertNotIn("_", first["filename"])
        saved = next(item for item in self.store.read()["state"]["submissions"] if item["id"] == student)
        self.assertEqual(saved["export_count"], 2)
        self.assertEqual(saved["last_export"]["filename"], second["filename"])

    def test_prior_export_advances_the_counter(self):
        student, _ = self.add_upload()
        self.add_feedback(student)
        workspace = self.store.read()
        submission = next(item for item in workspace["state"]["submissions"] if item["id"] == student)
        submission["last_export"] = {"id": "old", "time": 1, "filename": "Student_20260101_010101_000001.zip", "path": "x"}
        self.store.save(workspace["state"], workspace["revision"])
        result = self.store.export(student, format="zip")
        self.assertEqual(result["filename"], "Student[2].zip")
        self.assertEqual(result["export_count"], 2)

    def test_export_resolution_retains_legacy_files_and_rejects_traversal(self):
        legacy = self.store.exports / "previous-review.zip"
        legacy.write_bytes(b"legacy export")
        self.assertEqual(self.store.export_path(legacy.name), legacy)
        outside = self.root / "private.zip"
        outside.write_bytes(b"not an export")
        for invalid in ["../private.zip", str(outside), "missing.zip"]:
            with self.subTest(filename=invalid), self.assertRaises(ReviewError):
                self.store.export_path(invalid)


if __name__ == "__main__":
    unittest.main()
