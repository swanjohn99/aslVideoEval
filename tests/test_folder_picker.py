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

    def test_picker_prints_non_ascii_paths_as_utf8(self):
        path = "C:\\Class \u2013 October \u00e9"
        completed = subprocess.run(
            [sys.executable, "-c", "import sys; sys.path.insert(0, 'scripts'); from pick_folder import emit_path; emit_path(sys.argv[1])", path],
            capture_output=True, text=True, encoding="utf-8", cwd=ROOT, env={**os.environ, "PYTHONUTF8": "1"},
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(completed.stdout.strip(), path)
