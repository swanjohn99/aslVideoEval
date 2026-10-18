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
        command = run.call_args.args[0]
        self.assertEqual(command[0], 'powershell.exe')
        self.assertEqual(command[command.index('-File') + 1], str(launch.ROOT / 'start-lan.ps1'))
        self.assertEqual(command[command.index('-PythonExecutable') + 1], launch.sys.executable)
        self.assertEqual(command[command.index('-Port') + 1], '8000')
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

    def test_windows_lan_forwards_custom_options_and_interpreter(self):
        result, run, _, _, _ = self.run_launcher(['--lan', '--port', '8767', '--data', 'Class videos', '--no-demos'], 'nt')
        command = run.call_args.args[0]
        self.assertEqual(result, 7)
        self.assertEqual(command[command.index('-Port') + 1], '8767')
        self.assertEqual(command[command.index('-DataDirectory') + 1], str((launch.ROOT / 'Class videos').resolve()))
        self.assertIn('-NoDemos', command)

    def test_invalid_ports_rejected_before_launch(self):
        with patch.object(launch.sys, 'platform', 'win32'), patch.object(launch.subprocess, 'run') as run, \
             patch.object(launch, 'start_server') as server, \
             contextlib.redirect_stderr(io.StringIO()):
            for args in [['--port', '0'], ['--port', '65536'], ['--lan', '--port', '-1']]:
                with self.assertRaises(SystemExit) as raised:
                    launch.main(args)
                self.assertEqual(raised.exception.code, 2)
            run.assert_not_called()
            server.assert_not_called()

    def test_unsupported_python_exits_before_launch(self):
        with patch.object(launch.sys, 'version_info', (3, 9)), patch.object(launch, 'start_server') as server, \
             contextlib.redirect_stderr(io.StringIO()) as output:
            self.assertEqual(launch.main([]), 1)
        self.assertIn('Python 3.10', output.getvalue())
        server.assert_not_called()

    def test_server_command_paths_with_spaces_on_both_platforms(self):
        for root in [launch.ROOT / 'Class videos', launch.Path('C:/Class videos/Still')]:
            with self.subTest(root=str(root)), patch.object(launch, 'ROOT', root):
                self.assertTrue(launch.is_our_server(f'python "{root}/app.py"'))
                self.assertTrue(launch.is_our_server(f'python "{root}/scripts/launch.py"'.replace('/', '\\')))
                self.assertFalse(launch.is_our_server('python other/app.py'))
                self.assertFalse(launch.is_our_server('python "C:/Other class/app.py"'))

    def test_interface_addresses_exclude_loopback_and_duplicates(self):
        interfaces = 'inet 127.0.0.1 netmask x\ninet 192.168.1.20 netmask x\ninet 169.254.1.2 netmask x'
        with patch.object(launch.socket, 'gethostbyname_ex', return_value=('host', [], ['192.168.1.20', '10.0.0.2'])), \
             patch.object(launch.subprocess, 'run', return_value=SimpleNamespace(stdout=interfaces)):
            self.assertEqual(launch.lan_addresses(), ['10.0.0.2', '192.168.1.20'])

    def launch_with_listener(self, pids, health, command):
        seen = {'n': 0}

        def listening(port):
            seen['n'] += 1
            self.assertEqual(port, 8765)
            if seen['n'] == 1:
                return list(pids)
            return []

        stdout = io.StringIO()
        stderr = io.StringIO()
        with patch.object(launch.sys, 'platform', 'win32'), \
             patch.object(launch, 'listening_pids', side_effect=listening), \
             patch.object(launch, 'health_is_ours', return_value=health), \
             patch.object(launch, 'command_line', return_value=command) as command_line, \
             patch.object(launch, 'stop_listener') as stop, \
             patch.object(launch, 'start_server', return_value=0) as server, \
             contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            result = launch.main([])
        return result, stop, server, command_line, stdout.getvalue(), stderr.getvalue()

    def test_free_port_starts_without_stopping_anything(self):
        result, stop, server, command_line, output, _ = self.launch_with_listener([], False, '')
        self.assertEqual(result, 0)
        stop.assert_not_called()
        command_line.assert_not_called()
        server.assert_called_once()
        self.assertNotIn('Replacing', output)

    def test_replaces_listener_identified_by_health(self):
        result, stop, server, command_line, output, _ = self.launch_with_listener([555], True, '')
        self.assertEqual(result, 0)
        command_line.assert_not_called()
        stop.assert_called_once_with(555)
        server.assert_called_once()
        self.assertIn('Replacing the server already running on port 8765.', output)

    def test_replaces_listener_identified_by_command_line(self):
        result, stop, server, _, output, _ = self.launch_with_listener([555], False, 'python scripts\\launch.py')
        self.assertEqual(result, 0)
        stop.assert_called_once_with(555)
        server.assert_called_once()
        self.assertIn('Replacing the server already running on port 8765.', output)
        self.assertTrue(launch.is_our_server('python scripts\\launch.py'))
        self.assertTrue(launch.is_our_server('python "' + str(launch.ROOT / 'app.py') + '"'))
        self.assertFalse(launch.is_our_server('python C:/other/app.py'))

    def test_listening_pid_parsers_match_only_the_requested_port(self):
        netstat = '\n'.join([
            '  Proto  Local Address          Foreign Address        State           PID',
            '  TCP    127.0.0.1:8765         0.0.0.0:0              LISTENING       42',
            '  TCP    0.0.0.0:80             0.0.0.0:0              LISTENING       7',
            '  TCP    [::1]:8765             [::]:0                 LISTENING       42',
            '  TCP    127.0.0.1:87650        0.0.0.0:0              LISTENING       9',
            '  TCP    127.0.0.1:8765         127.0.0.1:50000        ESTABLISHED     42',
        ])
        self.assertEqual(launch._pids_from_netstat(netstat, 8765), [42])
        self.assertEqual(launch._pids_from_lsof('42\n\n42\n'), [42])

    def test_posix_stop_sends_term_then_kill_if_the_port_stays_busy(self):
        clock = {'now': 0.0}
        kills = []

        def monotonic():
            return clock['now']

        def sleep(seconds):
            clock['now'] += seconds

        def kill(pid, sig):
            kills.append((pid, sig))

        def listening(port):
            return [] if any(sig == launch.SIGKILL for _, sig in kills) else [321]

        with patch.object(launch.sys, 'platform', 'darwin'), \
             patch.object(launch.os, 'kill', side_effect=kill), \
             patch.object(launch.time, 'monotonic', side_effect=monotonic), \
             patch.object(launch.time, 'sleep', side_effect=sleep), \
             patch.object(launch, 'listening_pids', side_effect=listening):
            launch.stop_listener(321)
            self.assertTrue(launch.wait_until_free(8765))
        self.assertEqual(kills, [(321, launch.SIGTERM), (321, launch.SIGKILL)])

    def test_foreign_listener_exits_without_stopping_or_starting(self):
        stdout = io.StringIO()
        stderr = io.StringIO()
        with patch.object(launch.sys, 'platform', 'win32'), \
             patch.object(launch, 'listening_pids', return_value=[99]), \
             patch.object(launch, 'health_is_ours', return_value=False), \
             patch.object(launch, 'command_line', return_value='python C:/other/app.py'), \
             patch.object(launch, 'stop_listener') as stop, \
             patch.object(launch, 'start_server') as server, \
             contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            with self.assertRaises(SystemExit) as raised:
                launch.main([])
        self.assertEqual(raised.exception.code, 1)
        stop.assert_not_called()
        server.assert_not_called()
        self.assertNotIn('Replacing', stdout.getvalue())
        self.assertIn('Cannot start on port 8765: address already in use', stderr.getvalue())
        self.assertIn('Try --port 8766.', stderr.getvalue())


if __name__ == '__main__':
    unittest.main()
