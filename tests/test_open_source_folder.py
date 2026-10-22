import unittest
from pathlib import Path
from unittest.mock import patch

from asl_review.store import ReviewError, Store


class OpenSourceFolderTests(unittest.TestCase):
    def setUp(self):
        self.store = object.__new__(Store)
        self.folder = Path('/videos/class')

    def test_macos_opens_validated_folder_in_finder(self):
        with patch.object(Store, 'source_video_directory', return_value=self.folder) as validate, \
             patch('asl_review.store.sys.platform', 'darwin'), \
             patch('asl_review.store.subprocess.Popen') as launch:
            self.assertEqual(self.store.open_source_folder('/chosen'), {'opened': True})
        validate.assert_called_once_with('/chosen')
        self.assertEqual(launch.call_args.args[0], ['open', str(self.folder)])

    def test_windows_opens_validated_folder_in_explorer(self):
        with patch.object(Store, 'source_video_directory', return_value=self.folder), \
             patch('asl_review.store.sys.platform', 'win32'), \
             patch('asl_review.store.os.startfile', create=True) as launch:
            self.store.open_source_folder('/chosen')
        launch.assert_called_once_with(str(self.folder))

    def test_invalid_folder_is_not_opened(self):
        with patch.object(Store, 'source_video_directory', side_effect=ReviewError('Invalid folder')), \
             patch('asl_review.store.subprocess.Popen') as launch:
            with self.assertRaisesRegex(ReviewError, 'Invalid folder'):
                self.store.open_source_folder('/missing')
        launch.assert_not_called()


if __name__ == '__main__':
    unittest.main()
