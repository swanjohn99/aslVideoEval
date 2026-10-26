import os
import subprocess
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from asl_review import store


class MediaToolTests(unittest.TestCase):
    def test_conversion_ignores_all_audio_tracks(self):
        with tempfile.TemporaryDirectory() as directory:
            workspace = store.Store(directory, seed=False)
            workspace.ffmpeg = "ffmpeg"
            with patch.object(workspace, "command", return_value=subprocess.CompletedProcess([], 0, b"", b"")) as command:
                workspace.encode(Path("phone.mov"), Path("play.mp4"))
            args = command.call_args.args[0]
            self.assertIn("-an", args)
            self.assertEqual([args[index + 1] for index, arg in enumerate(args) if arg == "-map"], ["0:v:0"])
            self.assertNotIn("0:a?", args)
            self.assertNotIn("-c:a", args)

    @unittest.skipUnless(store.media_tool('ffmpeg') and store.media_tool('ffprobe'), 'Requires media tools')
    def test_mp4_audio_removed_without_reencoding_or_changing_original(self):
        with tempfile.TemporaryDirectory() as directory:
            workspace = store.Store(directory, seed=False)
            path = workspace.media / (store.identifier() + '.mp4')
            result = workspace.command([workspace.ffmpeg, '-nostdin', '-v', 'error', '-y',
                                        '-f', 'lavfi', '-i', 'color=s=32x32:r=10',
                                        '-f', 'lavfi', '-i', 'sine=frequency=440',
                                        '-t', '0.2', '-c:v', 'libx264', '-c:a', 'aac', str(path)])
            self.assertEqual(result.returncode, 0, result.stderr.decode())
            original = path.read_bytes()
            with patch.object(workspace, 'command', wraps=workspace.command) as command:
                asset = workspace.register(path, 'student.mp4')
            self.assertEqual(path.read_bytes(), original)
            self.assertFalse(workspace.probe(workspace.media_path(asset['id']))['has_audio'])
            conversion = next(call.args[0] for call in command.call_args_list if '-an' in call.args[0])
            self.assertEqual(conversion[conversion.index('-c:v') + 1], 'copy')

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
                    found = store.media_tool(name)
                    self.assertIsNotNone(found)
                    self.assertEqual(os.path.normcase(found), os.path.normcase(str(executable)))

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
