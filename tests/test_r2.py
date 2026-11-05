import os
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from asl_review.r2 import R2Storage, folder_segment, upload_assignment_video
from asl_review.store import ReviewError


class R2Tests(unittest.TestCase):
    def test_folder_segments_reject_missing_names_and_remove_separators(self):
        self.assertEqual(folder_segment("ASL 1 / Fall"), "ASL-1-Fall")
        self.assertEqual(folder_segment("Lesson .. / Intro"), "Lesson-Intro")
        for value in (None, "", "../", "x" * 201):
            with self.assertRaises(ReviewError):
                folder_segment(value)

    def test_upload_uses_private_bucket_unique_keys_and_server_credentials(self):
        client = Mock()
        boto3 = types.SimpleNamespace(client=Mock(return_value=client))
        config = types.SimpleNamespace(Config=Mock())
        env = {"R2_ACCOUNT_ID": "a" * 32, "R2_ACCESS_KEY_ID": "access", "R2_SECRET_ACCESS_KEY": "secret"}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "Student One.mp4"
            path.write_bytes(b"video")
            with patch.dict(os.environ, env, clear=True), patch.dict("sys.modules", {"boto3": boto3, "botocore.config": config}):
                storage = R2Storage()
                first = storage.upload(path, ["ASL 1", "Lesson 2", "Introductions"], "evaluated", "submission-id")
                second = storage.upload(path, ["ASL 1", "Lesson 2", "Introductions"], "evaluated", "submission-id")
                self.assertNotEqual(first["key"], second["key"])
                self.assertEqual(first["bucket"], "asl-lms")
                self.assertTrue(first["key"].startswith("ASL-1/Lesson-2/Introductions/evaluated/submission-id/"))
                self.assertEqual(boto3.client.call_args.kwargs["endpoint_url"], "https://" + "a" * 32 + ".r2.cloudflarestorage.com")
                self.assertEqual(client.upload_file.call_args.kwargs["ExtraArgs"], {"ContentType": "video/mp4"})
                client.upload_file.side_effect = RuntimeError("secret details")
                with self.assertRaisesRegex(ReviewError, "local video is preserved") as caught:
                    storage.upload(path, ["Class", "Lesson", "Assignment"], "submissions", "id")
                self.assertNotIn("secret details", str(caught.exception))
                self.assertEqual(path.read_bytes(), b"video")

    def test_missing_credentials_give_actionable_error(self):
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaisesRegex(ReviewError, "R2_ACCOUNT_ID"):
                R2Storage().upload("video.mp4", ["Class", "Lesson", "Assignment"], "submissions", "id")

    def test_no_accounts_requires_existing_submission_and_registered_export(self):
        store, storage = Mock(), Mock()
        submission = {"id": "id", "asset_id": "asset", "last_export": {"filename": "review.mp4", "path": "/tmp/review.mp4"}}
        store.read.return_value = {"state": {"submissions": [submission]}}
        store.export_path.return_value = Path("/tmp/review.mp4")
        payload = {"submission_id": "id", "kind": "evaluated", "class_name": "Class", "lesson_name": "Lesson", "assignment_name": "Assignment"}
        upload_assignment_video(store, None, None, payload, storage)
        storage.upload.assert_called_once_with(Path("/tmp/review.mp4"), ["Class", "Lesson", "Assignment"], "evaluated", "id")
        store.export_path.return_value = Path("/tmp/another-review.mp4")
        with self.assertRaisesRegex(ReviewError, "moved or been replaced"):
            upload_assignment_video(store, None, None, payload, storage)
        with self.assertRaises(ReviewError):
            upload_assignment_video(store, None, None, {**payload, "submission_id": "missing"}, storage)
