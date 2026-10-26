import io
import json
from pathlib import Path
import tempfile
import threading
import unittest
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from asl_review.server import Server
from asl_review.store import Conflict, ReviewError, Store, identifier


class WindowViewTests(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[1] / "test-results" / "window-views"
        root.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(dir=root)
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.source = self.root / "Class videos"
        self.source.mkdir()
        self.evaluated = self.source / "evaluated"
        self.evaluated.mkdir()
        self.store = Store(self.root / "workspace", seed=False)
        self.store.ffmpeg = self.store.ffprobe = None
        self.assignment = identifier()
        workspace = self.store.read()
        workspace["state"]["assignments"] = [{"id": self.assignment, "title": "Class"}]
        self.store.save(workspace["state"], workspace["revision"])

    def test_evaluated_view_detects_new_replaced_and_renamed_files_without_writing(self):
        before = self.store.read()
        self.assertEqual(self.store.folder_view(str(self.evaluated))["assets"], [])
        video = self.evaluated / "Student.mp4"
        video.write_bytes(b"first evaluated video")
        first = self.store.folder_view(str(self.evaluated))
        self.assertFalse(first["state"]["submissions"][0]["evaluated_uploaded"])
        (self.evaluated / "unfinished.partial.mp4").write_bytes(b"partial")
        (self.evaluated / "empty.mp4").touch()
        video.rename(self.evaluated / "Student (1).mp4")
        video.write_bytes(b"replacement evaluated video")
        second = self.store.folder_view(str(self.evaluated))
        self.assertEqual(len(second["assets"]), 2)
        replacement = next(asset for asset in second["assets"] if asset["name"] == "Student.mp4")
        self.assertEqual(first["assets"][0]["id"], replacement["id"])
        self.assertNotEqual(first["assets"][0]["evaluated_version"], replacement["evaluated_version"])
        video.rename(self.evaluated / "Student_uploaded.mp4")
        uploaded = self.store.folder_view(str(self.evaluated))
        statuses = {item["name"]: item["evaluated_uploaded"] for item in uploaded["state"]["submissions"]}
        self.assertEqual(statuses, {"Student (1)": False, "Student_uploaded": True})
        video = self.evaluated / "Student_uploaded.mp4"
        self.assertEqual(self.store.read(), before)
        self.assertFalse((self.evaluated / "data").exists())
        self.assertEqual(video.read_bytes(), b"replacement evaluated video")

    def test_local_import_and_save_preserve_shared_navigation_and_conflicts(self):
        (self.source / "Student.mp4").write_bytes(b"student")
        before = self.store.read()
        view = self.store.folder_view(str(self.source), self.assignment, before["revision"])
        self.assertEqual(view["state"]["session"]["source_folder"], str(self.source.resolve()))
        self.assertEqual(self.store.read()["state"]["session"], before["state"]["session"])
        view["state"]["session"]["submission_id"] = view["state"]["submissions"][0]["id"]
        view["state"]["submissions"][0]["name"] = "Edited in main window"
        self.store.save(view["state"], view["revision"], preserve_view=True)
        saved = self.store.read()
        self.assertEqual(saved["state"]["session"], before["state"]["session"])
        self.assertEqual(saved["state"]["submissions"][0]["name"], "Edited in main window")
        with self.assertRaises(Conflict):
            self.store.save(view["state"], view["revision"], preserve_view=True)

    def test_evaluated_polling_does_not_conflict_with_editor_saves(self):
        workspace = self.store.read()
        failures = []

        def watch():
            try:
                for _ in range(10):
                    self.store.folder_view(str(self.evaluated))
            except Exception as error:
                failures.append(error)

        watcher = threading.Thread(target=watch)
        watcher.start()
        try:
            for index in range(10):
                workspace["state"]["assignments"][0]["title"] = f"Edit {index}"
                workspace["revision"] = self.store.save(workspace["state"], workspace["revision"], preserve_view=True)
        finally:
            watcher.join(timeout=10)
        self.assertFalse(watcher.is_alive())
        self.assertEqual(failures, [])

    def test_upload_uses_window_folder_for_submissions_and_corrections(self):
        for kind in ("submission", "correction"):
            asset = self.store.upload(io.BytesIO(b"video"), 5, "clip.mp4", kind, source_folder=str(self.source))
            self.assertEqual(Path(asset["media_directory"]), self.source.resolve() / "data" / "media")
        self.assertEqual(self.store.read()["source_folder"], "")

    def test_legacy_video_export_and_counts_use_window_folder(self):
        asset = self.store.upload(io.BytesIO(b"video"), 5, "Student.mp4", "submission", source_folder="")
        workspace = self.store.read()
        submission_id = identifier()
        workspace["state"]["submissions"].append({
            "id": submission_id, "asset_id": asset["id"], "assignment_id": self.assignment,
            "name": "Student", "status": "In progress", "position": 0,
            "feedback": [{"id": identifier(), "start": 0, "end": 0, "purpose": "Correction",
                          "category": "General feedback", "note": "Practice", "clips": []}],
        })
        self.store.save(workspace["state"], workspace["revision"])
        prepared = self.store._prepare_export(submission_id, "zip", source_folder=str(self.source))
        self.assertEqual(Path(prepared["saved_directory"]), self.source.resolve())
        (self.evaluated / "Student.mp4").write_bytes(b"evaluated")
        self.assertEqual(self.store.read(source_folder=str(self.source))["state"]["submissions"][0]["evaluated_export_count"], 1)
        self.assertEqual(self.store.read()["state"]["submissions"][0]["evaluated_export_count"], 0)
        self.assertEqual(self.store.read()["source_folder"], "")

    def test_http_folder_listing_and_range_playback_do_not_change_workspace(self):
        video = self.evaluated / "Student with spaces.mp4"
        video.write_bytes(b"0123456789")
        before = self.store.read()
        server = Server(("127.0.0.1", 0), self.store)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            base = f"http://127.0.0.1:{server.server_port}"
            request = Request(base + "/api/folder-view", data=json.dumps({"path": str(self.evaluated)}).encode(),
                              headers={"Content-Type": "application/json"})
            with urlopen(request) as response:
                self.assertTrue(json.load(response)["read_only_folder"])
            request = Request(base + "/evaluated-media?" + urlencode({"path": str(video)}), headers={"Range": "bytes=2-5"})
            with urlopen(request) as response:
                self.assertEqual(response.status, 206)
                self.assertEqual(response.read(), b"2345")
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)
        self.assertEqual(self.store.read(), before)
        outside = self.source / "Original.mp4"
        outside.write_bytes(b"original")
        with self.assertRaises(ReviewError):
            self.store.evaluated_media_path(str(outside))
