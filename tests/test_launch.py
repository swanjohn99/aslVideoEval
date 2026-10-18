"""Check launcher routing without starting servers or changing firewalls."""
import contextlib
import io
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from scripts import launch


class LaunchTests(unittest.TestCase):
    def run_launcher(self, args, platform):
        with patch.object(launch.sys, 'platform', 'win32' if platform == 'nt' else 'darwin'), \
             patch.object(launch.subprocess, 'run', return_value=SimpleNamespace(returncode=7)) as run, \
             patch.object(launch, 'start_server', return_value=0) as server, \
             patch.object(launch, 'reclaim_port') as reclaim, \
             patch.object(launch, 'lan_addresses', return_value=['192.168.1.20']), \
             patch.object(launch.secrets, 'token_urlsafe', return_value='test-code'), \
             contextlib.redirect_stdout(io.StringIO()) as output:
            result = launch.main(args)
        return result, run, server, reclaim, output.getvalue()

    def test_local_default_on_both_platforms(self):
        for platform in ['nt', 'posix']:
            result, run, server, reclaim, output = self.run_launcher([], platform)
            self.assertEqual(result, 0)
            command = server.call_args.args[0]
            self.assertIn('8765', command)
            self.assertNotIn('--lan', command)
            self.assertNotIn('powershell.exe', command)
            self.assertIn('127.0.0.1:8765', output)
            reclaim.assert_called_once_with(8765)
            run.assert_not_called()

    def test_mac_lan_generates_code_and_network_address(self):
        result, run, server, reclaim, output = self.run_launcher(['--lan'], 'posix')
        self.assertEqual(result, 0)
        command, env = server.call_args.args
        self.assertIn('--lan', command)
        self.assertIn('8000', command)
        self.assertEqual(env['ASL_LAN_PASSWORD'], 'test-code')
        self.assertIn('http://192.168.1.20:8000/', output)
        self.assertIn('Access code: test-code', output)
        reclaim.assert_called_once_with(8000)
        run.assert_not_called()

    def test_windows_lan_uses_existing_firewall_supervisor(self):
        _, run, server, reclaim, _ = self.run_launcher(['--lan'], 'nt')
        self.assertEqual(run.call_args.args[0][0], 'powershell.exe')
        self.assertEqual(run.call_args.args[0][-1], str(launch.ROOT / 'start-lan.ps1'))
        server.assert_not_called()
        reclaim.assert_not_called()

    def test_mac_custom_port_and_workspace_arguments(self):
        _, run, server, reclaim, output = self.run_launcher(['--lan', '--port', '8767', '--data', 'test-results', '--no-demos'], 'posix')
        command = server.call_args.args[0]
        self.assertIn('8767', command)
        self.assertIn('--data', command)
        self.assertIn('--no-demos', command)
        self.assertIn('192.168.1.20:8767', output)
        reclaim.assert_called_once_with(8767)
        run.assert_not_called()

    def test_invalid_or_unsupported_ports_rejected_before_launch(self):
        with patch.object(launch.sys, 'platform', 'win32'), patch.object(launch.subprocess, 'run') as run, \
             patch.object(launch, 'start_server') as server, \
             contextlib.redirect_stderr(io.StringIO()):
            for args in [['--port', '0'], ['--port', '65536'], ['--lan', '--port', '8767']]:
                with self.assertRaises(SystemExit) as raised:
                    launch.main(args)
                self.assertEqual(raised.exception.code, 2)
            run.assert_not_called()
            server.assert_not_called()

    def test_interface_addresses_exclude_loopback_and_duplicates(self):
        interfaces = 'inet 127.0.0.1 netmask x\ninet 192.168.1.20 netmask x\ninet 169.254.1.2 netmask x'
        with patch.object(launch.socket, 'gethostbyname_ex', return_value=('host', [], ['192.168.1.20', '10.0.0.2'])), \
             patch.object(launch.subprocess, 'run', return_value=SimpleNamespace(stdout=interfaces)):
            self.assertEqual(launch.lan_addresses(), ['10.0.0.2', '192.168.1.20'])


if __name__ == '__main__':
    unittest.main()
