"""Exercise supervisor cleanup without modifying Windows Firewall or launching a server."""
import contextlib
import io
import os
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch
from scripts import lan_launcher as lan


class LanLauncherTests(unittest.TestCase):
    @unittest.skipUnless(os.name == 'nt', 'Requires Windows PowerShell')
    def test_real_powershell_missing_rule_is_success(self):
        # Run the real shell with fake cmdlets: no actual firewall access/change.
        original = lan.powershell
        prelude = "function Get-NetFirewallRule { param($PolicyStore, $ErrorAction) }; " \
                  "function Remove-NetFirewallRule { throw 'Must not remove absent rules' }; "
        with patch.object(lan, 'powershell', side_effect=lambda command: original(prelude + command)):
            lan.remove_rule()

    @unittest.skipUnless(os.name == 'nt', 'Requires Windows PowerShell')
    def test_real_powershell_removes_only_owned_rule(self):
        original = lan.powershell
        prelude = "function Get-NetFirewallRule { param($PolicyStore, $ErrorAction) " \
                  "[pscustomobject]@{Name='Unrelated-rule'}; " \
                  "[pscustomobject]@{Name='" + lan.RULE + "'} }; " \
                  "function Remove-NetFirewallRule { param([Parameter(ValueFromPipeline=$true)]$InputObject) " \
                  "process { if ($InputObject.Name -ne '" + lan.RULE + "') { throw 'Wrong rule' }; 'removed-owned' } }; "
        with patch.object(lan, 'powershell', side_effect=lambda command: original(prelude + command)) as call:
            lan.remove_rule()
        self.assertEqual(call.call_count, 1)

    def run_launcher(self, interrupted=False, setup_failure=False, args=(), port=8000):
        child = MagicMock()
        child.wait.side_effect = KeyboardInterrupt() if interrupted else None
        child.wait.return_value = 0
        child.poll.return_value = 0
        commands = []
        def ps(command):
            commands.append(command)
            if setup_failure and 'New-NetFirewallRule' in command:
                raise lan.subprocess.CalledProcessError(1, 'powershell', stderr='test failure')
            return SimpleNamespace(stdout='192.168.1.20\n')
        fake_ctypes = SimpleNamespace(windll=SimpleNamespace(shell32=SimpleNamespace(IsUserAnAdmin=lambda: True)))
        with patch.object(lan.sys, 'platform', 'win32'), patch.object(lan, 'ctypes', fake_ctypes), \
             patch.object(lan.socket, 'socket', return_value=MagicMock()), \
             patch.object(lan.socket, 'SO_EXCLUSIVEADDRUSE', 0x100, create=True), \
             patch.object(lan, 'powershell', side_effect=ps), \
             patch.object(lan.subprocess, 'Popen', return_value=child) as spawn, \
             patch.object(lan.signal, 'signal'), contextlib.redirect_stdout(io.StringIO()), \
             contextlib.redirect_stderr(io.StringIO()):
            result = lan.main(list(args))
        self.assertEqual(sum('Remove-NetFirewallRule' in c for c in commands), 2)
        rule = next(c for c in commands if 'New-NetFirewallRule' in c)
        for scope in [f'-LocalPort {port}', '-Profile Private', '-RemoteAddress LocalSubnet', '-Program', f"-Name 'Still-ASLReview-LAN-{port}'"]:
            self.assertIn(scope, rule)
        cleanup = [command for command in commands if 'Remove-NetFirewallRule' in command]
        self.assertTrue(all(f"$_.Name -eq 'Still-ASLReview-LAN-{port}'" in command for command in cleanup))
        if not setup_failure:
            self.assertTrue(spawn.call_args.kwargs['env']['ASL_LAN_PASSWORD'])
            self.assertIn('--lan', spawn.call_args.args[0])
            command = spawn.call_args.args[0]
            self.assertEqual(command[command.index('--port') + 1], str(port))
            if '--data' in args:
                self.assertEqual(command[command.index('--data') + 1], str(lan.Path(args[args.index('--data') + 1]).resolve()))
            if '--no-demos' in args:
                self.assertIn('--no-demos', command)
        else:
            spawn.assert_not_called()
        return result

    def test_normal_exit_removes_rule(self):
        self.assertEqual(self.run_launcher(), 0)

    def test_ctrl_c_removes_rule(self):
        self.assertEqual(self.run_launcher(interrupted=True), 0)

    def test_setup_failure_still_cleans_up(self):
        self.assertEqual(self.run_launcher(setup_failure=True), 1)

    def test_custom_port_and_workspace_keep_firewall_scope(self):
        self.assertEqual(self.run_launcher(args=('--port', '8767', '--data', 'Class videos', '--no-demos'), port=8767), 0)

    def test_non_windows_does_not_access_windows_apis(self):
        with patch.object(lan.sys, 'platform', 'darwin'), patch.object(lan, 'ctypes', None):
            with self.assertRaisesRegex(SystemExit, 'start.cmd --lan'):
                lan.main([])


if __name__ == '__main__':
    unittest.main()
