import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
from types import SimpleNamespace

from asl_review.folder_picker import path_in_deleted_files, pick_file, pick_folder
from scripts import pick_folder as picker

ROOT = Path(__file__).resolve().parents[1]


class FolderPickerTests(unittest.TestCase):
    def test_env_override_returns_path(self):
        with patch.dict(os.environ, {"ASL_TEST_SOURCE_FOLDER": r"C:\Videos\Week 1"}):
            self.assertEqual(pick_folder(), r"C:\Videos\Week 1")

    def test_empty_env_override_means_cancel(self):
        with patch.dict(os.environ, {"ASL_TEST_SOURCE_FOLDER": ""}):
            self.assertIsNone(pick_folder())

    def test_folder_picker_rejects_data_and_nested_working_folders(self):
        for folder in (ROOT / "data", ROOT / "Data" / "media", ROOT / "data" / "temp"):
            with self.subTest(folder=folder), patch.dict(os.environ, {"ASL_TEST_SOURCE_FOLDER": str(folder)}):
                with self.assertRaisesRegex(RuntimeError, 'working files'):
                    pick_folder()

    def test_native_folder_result_is_checked_before_accepting(self):
        with patch.dict(os.environ), patch('asl_review.folder_picker._run_picker', return_value=str(ROOT / 'data' / 'media')):
            os.environ.pop('ASL_TEST_SOURCE_FOLDER', None)
            with self.assertRaisesRegex(RuntimeError, 'working files'):
                pick_folder()

    def test_reference_file_override_returns_path(self):
        with patch.dict(os.environ, {"ASL_TEST_REFERENCE_FILE": r"C:\Clips\Palm.mp4"}):
            self.assertEqual(pick_file(), r"C:\Clips\Palm.mp4")

    def test_empty_reference_file_override_means_cancel(self):
        with patch.dict(os.environ, {"ASL_TEST_REFERENCE_FILE": ""}):
            self.assertIsNone(pick_file())

    def test_deleted_files_directory_blocks_library_import_paths(self):
        clips = Path(ROOT.anchor) / "Clips"
        self.assertTrue(path_in_deleted_files(str(clips / "deleted files" / "Palm.mp4")))
        self.assertTrue(path_in_deleted_files(str(clips / "Deleted Files")))
        self.assertTrue(path_in_deleted_files(str(clips / "Deleted Files" / "nested" / "clip.mov")))
        self.assertFalse(path_in_deleted_files(str(clips / "deleted files.mp4")))
        self.assertFalse(path_in_deleted_files(str(clips / "Palm.mp4")))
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

    def test_native_picker_routes_on_each_platform(self):
        for platform, name in [('darwin', 'pick_macos'), ('win32', 'pick_folder_windows'), ('linux', 'pick_folder_tk')]:
            with self.subTest(platform=platform), patch.object(picker.sys, 'platform', platform), \
                 patch.object(picker.sys, 'argv', ['pick_folder.py']), patch.object(picker, name, return_value=None) as choose:
                self.assertEqual(picker.main(), 0)
                choose.assert_called_once()
        for platform, name in [('darwin', 'pick_macos'), ('win32', 'pick_folder_windows'), ('linux', 'pick_file_tk')]:
            with self.subTest(platform=platform), patch.object(picker.sys, 'platform', platform), \
                 patch.object(picker.sys, 'argv', ['pick_folder.py', '--file']), patch.object(picker, name, return_value=None) as choose:
                self.assertEqual(picker.main(), 0)
                choose.assert_called_once()

    def test_macos_picker_handles_unicode_cancellation_and_errors(self):
        chosen = str(ROOT / "Class – October é" / "Student.mp4")
        with patch.object(picker.subprocess, 'run', return_value=SimpleNamespace(returncode=0, stdout=chosen + '\n')) as run:
            self.assertEqual(picker.pick_macos(str(ROOT), True), chosen)
        self.assertEqual(run.call_args.args[0], ['/usr/bin/osascript', '-', str(ROOT), 'file'])
        self.assertNotIn(str(ROOT), run.call_args.kwargs['input'])
        with patch.object(picker.subprocess, 'run', return_value=SimpleNamespace(returncode=0, stdout='\n')):
            self.assertIsNone(picker.pick_macos(None))
        with patch.object(picker.subprocess, 'run', return_value=SimpleNamespace(returncode=1, stderr='Picker unavailable')):
            with self.assertRaisesRegex(ValueError, 'Picker unavailable'):
                picker.pick_macos(None)

    def test_macos_picker_rejects_deleted_files(self):
        chosen = str(ROOT / 'deleted files' / 'Student.mp4')
        with patch.object(picker.subprocess, 'run', return_value=SimpleNamespace(returncode=0, stdout=chosen)):
            with self.assertRaisesRegex(ValueError, 'Deleted files'):
                picker.pick_macos(None, True)

    def test_picker_prints_non_ascii_paths_as_utf8(self):
        path = "C:\\Class \u2013 October \u00e9"
        completed = subprocess.run(
            [sys.executable, "-c", "import sys; sys.path.insert(0, 'scripts'); from pick_folder import emit_path; emit_path(sys.argv[1])", path],
            capture_output=True, text=True, encoding="utf-8", cwd=ROOT, env={**os.environ, "PYTHONUTF8": "1"},
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(completed.stdout.strip(), path)
