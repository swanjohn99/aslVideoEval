import os
import unittest
from unittest.mock import patch

from asl_review.folder_picker import pick_folder


class FolderPickerTests(unittest.TestCase):
    def test_env_override_returns_path(self):
        with patch.dict(os.environ, {"ASL_TEST_SOURCE_FOLDER": r"C:\Videos\Week 1"}):
            self.assertEqual(pick_folder(), r"C:\Videos\Week 1")

    def test_empty_env_override_means_cancel(self):
        with patch.dict(os.environ, {"ASL_TEST_SOURCE_FOLDER": ""}):
            self.assertIsNone(pick_folder())
