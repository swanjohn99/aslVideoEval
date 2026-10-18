import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from asl_review.folder_picker import path_in_deleted_files, pick_file, pick_folder

ROOT = Path(__file__).resolve().parents[1]


class FolderPickerTests(unittest.TestCase):
    def test_env_override_returns_path(self):
        with patch.dict(os.environ, {"ASL_TEST_SOURCE_FOLDER": r"C:\Videos\Week 1"}):
            self.assertEqual(pick_folder(), r"C:\Videos\Week 1")

    def test_empty_env_override_means_cancel(self):
        with patch.dict(os.environ, {"ASL_TEST_SOURCE_FOLDER": ""}):
            self.assertIsNone(pick_folder())

    def test_reference_file_override_returns_path(self):
        with patch.dict(os.environ, {"ASL_TEST_REFERENCE_FILE": r"C:\Clips\Palm.mp4"}):
            self.assertEqual(pick_file(), r"C:\Clips\Palm.mp4")

    def test_empty_reference_file_override_means_cancel(self):
        with patch.dict(os.environ, {"ASL_TEST_REFERENCE_FILE": ""}):
            self.assertIsNone(pick_file())

    def test_deleted_files_directory_blocks_library_import_paths(self):
        self.assertTrue(path_in_deleted_files(r"C:\Clips\deleted files\Palm.mp4"))
        self.assertTrue(path_in_deleted_files(r"C:\Clips\Deleted Files"))
        self.assertTrue(path_in_deleted_files(r"D:\Deleted Files\nested\clip.mov"))
        self.assertFalse(path_in_deleted_files(r"C:\Clips\deleted files.mp4"))
        self.assertFalse(path_in_deleted_files(r"C:\Clips\Palm.mp4"))
        self.assertFalse(path_in_deleted_files(""))

    def test_windows_import_dialog_events_can_be_built(self):
        if sys.platform != "win32":
            self.skipTest("windows file dialog")
        sys.path.insert(0, str(ROOT / "scripts"))
        from pick_folder import FileDialogEvents

        events = FileDialogEvents()
        self.assertGreater(events.pointer, 0)
        self.assertEqual(len(events._callbacks), 10)
        with patch.dict(os.environ, {"ASL_TEST_SKIP_DIALOG": "1"}):
            from pick_folder import pick_folder_windows
            self.assertIsNone(pick_folder_windows(None, True))

    def test_picker_prints_non_ascii_paths_as_utf8(self):
        path = "C:\\Class \u2013 October \u00e9"
        completed = subprocess.run(
            [sys.executable, "-c", "import sys; sys.path.insert(0, 'scripts'); from pick_folder import emit_path; emit_path(sys.argv[1])", path],
            capture_output=True, text=True, encoding="utf-8", cwd=ROOT, env={**os.environ, "PYTHONUTF8": "1"},
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(completed.stdout.strip(), path)
