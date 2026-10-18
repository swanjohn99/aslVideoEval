import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from asl_review import store


class MediaToolTests(unittest.TestCase):
    def test_portable_tools_are_found_without_path(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            folder = root / '.tools' / 'bin'
            folder.mkdir(parents=True)
            for name in ('ffmpeg', 'ffprobe'):
                executable = folder / (name + '.exe' if os.name == 'nt' else name)
                executable.write_bytes(b'portable tool')
                executable.chmod(0o755)
                with self.subTest(name=name), patch.object(store, 'ROOT', root), patch.dict(os.environ, {'PATH': ''}):
                    self.assertEqual(store.media_tool(name), str(executable))

    def test_system_installation_takes_precedence(self):
        with patch.object(store.shutil, 'which', return_value='/system/ffmpeg') as which:
            self.assertEqual(store.media_tool('ffmpeg'), '/system/ffmpeg')
        which.assert_called_once_with('ffmpeg')

    @unittest.skipIf(os.name == 'nt', 'Windows executability is determined by the extension')
    def test_nonexecutable_portable_file_is_not_used(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            folder = root / '.tools' / 'bin'
            folder.mkdir(parents=True)
            (folder / 'ffmpeg').write_bytes(b'not executable')
            with patch.object(store, 'ROOT', root), patch.dict(os.environ, {'PATH': ''}):
                self.assertIsNone(store.media_tool('ffmpeg'))


if __name__ == '__main__':
    unittest.main()
