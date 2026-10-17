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

    def run_launcher(self, interrupted=False, setup_failure=False):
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
        with patch.object(lan.os, 'name', 'nt'), patch.object(lan, 'ctypes', fake_ctypes), \
             patch.object(lan.socket, 'socket', return_value=MagicMock()), \
             patch.object(lan, 'powershell', side_effect=ps), \
             patch.object(lan.subprocess, 'Popen', return_value=child) as spawn, \
             patch.object(lan.signal, 'signal'), contextlib.redirect_stdout(io.StringIO()), \
             contextlib.redirect_stderr(io.StringIO()):
            result = lan.main()
        self.assertEqual(sum('Remove-NetFirewallRule' in c for c in commands), 2)
        rule = next(c for c in commands if 'New-NetFirewallRule' in c)
        for scope in ['-LocalPort 8000', '-Profile Private', '-RemoteAddress LocalSubnet', '-Program']:
            self.assertIn(scope, rule)
        if not setup_failure:
            self.assertTrue(spawn.call_args.kwargs['env']['ASL_LAN_PASSWORD'])
            self.assertIn('--lan', spawn.call_args.args[0])
        else:
            spawn.assert_not_called()
        return result

    def test_normal_exit_removes_rule(self):
        self.assertEqual(self.run_launcher(), 0)

    def test_ctrl_c_removes_rule(self):
        self.assertEqual(self.run_launcher(interrupted=True), 0)

    def test_setup_failure_still_cleans_up(self):
        self.assertEqual(self.run_launcher(setup_failure=True), 1)


if __name__ == '__main__':
    unittest.main()
