"""Exercise interpreter discovery with stale environments and a minimal PATH."""
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest


@unittest.skipIf(os.name == 'nt', 'POSIX launcher')
class ShellLauncherTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='Still launcher ')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        shutil.copyfile(Path(__file__).resolve().parents[1] / 'start.sh', self.root / 'start.sh')
        (self.root / 'scripts').mkdir()
        (self.root / 'scripts/launch.py').write_text(
            'import json, sys; print(json.dumps(sys.argv[1:]))\n')
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        (self.bin / 'dirname').symlink_to(shutil.which('dirname'))
        self.env = dict(os.environ, PATH=str(self.bin))
        self.env.pop('ASL_PYTHON', None)

    def interpreter(self, path, supported=True):
        path = self.root / path
        path.parent.mkdir(parents=True, exist_ok=True)
        body = 'exec ' + shlex.quote(sys.executable) + ' "$@"' if supported else 'exit 1'
        path.write_text('#!/bin/sh\n' + body + '\n')
        path.chmod(0o755)
        return path

    def run_launcher(self):
        result = subprocess.run(
            ['/bin/sh', str(self.root / 'start.sh'), '--data', 'Class videos', '--no-demos'],
            cwd=self.root.parent, env=self.env, capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), ['--data', 'Class videos', '--no-demos'])

    def test_old_venv_falls_back_to_portable_python_with_minimal_path(self):
        self.interpreter('.venv/bin/python3', supported=False)
        self.interpreter('.tools/python/bin/python3')
        self.run_launcher()

    def test_supported_venv_takes_priority_over_portable_runtime(self):
        self.interpreter('.venv/bin/python3')
        self.interpreter('.tools/python/bin/python3', supported=False)
        self.run_launcher()

    def test_versioned_python_on_path_is_found_after_old_system_python(self):
        self.interpreter('bin/python3', supported=False)
        self.interpreter('bin/python', supported=False)
        self.interpreter('bin/python3.12')
        self.run_launcher()

    def test_explicit_interpreter_path_with_spaces(self):
        self.env['ASL_PYTHON'] = str(self.interpreter('custom Python/bin/python3'))
        self.run_launcher()
