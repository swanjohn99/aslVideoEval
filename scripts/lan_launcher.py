"""Elevated Windows LAN supervisor. Owns one narrow firewall rule, never the firewall itself."""
import ctypes
import os
from pathlib import Path
import secrets
import signal
import socket
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
RULE = 'Still-ASLReview-LAN-8000'


def powershell(command):
    return subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
                           "$ErrorActionPreference='Stop'; " + command], check=True,
                          capture_output=True, text=True)


def remove_rule():
    # A missing -Name query sets PowerShell's failure status even when its error
    # is silenced. Enumerate successfully, then remove only an exact name match.
    powershell("$ownedRules = @(Get-NetFirewallRule -PolicyStore PersistentStore -ErrorAction Stop "
               "| Where-Object { $_.Name -eq '" + RULE + "' }); "
               "if ($ownedRules.Count -gt 0) { $ownedRules | Remove-NetFirewallRule -ErrorAction Stop }")


def error_detail(error):
    return (error.stderr or error.stdout or str(error)).strip()


def main():
    if os.name != 'nt' or not ctypes.windll.shell32.IsUserAnAdmin():
        raise SystemExit('Run start.cmd --lan and approve the Windows administrator prompt.')
    # Refuse to replace a rule while another process is already serving this port.
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            probe.bind(('0.0.0.0', 8000))
        except OSError:
            raise SystemExit('Port 8000 is already in use. Stop that server before launching LAN review.')
    child = None
    exit_code = 0
    try:
        remove_rule()  # Only our named rule; cleans up a previous interrupted launch.
        executable = sys.executable.replace("'", "''")
        powershell(f"New-NetFirewallRule -Name '{RULE}' -DisplayName 'Still ASL review temporary LAN access' "
                   f"-Direction Inbound -Action Allow -Protocol TCP -LocalPort 8000 -Profile Private "
                   f"-RemoteAddress LocalSubnet -Program '{executable}' | Out-Null")
        password = secrets.token_urlsafe(12)
        env = dict(os.environ, ASL_LAN_PASSWORD=password)
        addresses = powershell("Get-NetIPAddress -AddressFamily IPv4 | Where-Object { "
                               "$_.IPAddress -ne '127.0.0.1' -and $_.IPAddress -notlike '169.254.*' } "
                               "| Select-Object -ExpandProperty IPAddress").stdout.splitlines()
        print('\nOpen on the other computer (same trusted network):', flush=True)
        for address in addresses:
            print(f'  http://{address.strip()}:8000/', flush=True)
        print(f'Username: teacher\nAccess code: {password}\n', flush=True)
        print('Private networks only. HTTP is not encrypted; do not use public Wi-Fi or router port forwarding.\n'
              'Record corrections on the host laptop: http://127.0.0.1:8000/\n'
              'Keep this window open. Ctrl+C stops the app and removes its firewall rule.', flush=True)
        child = subprocess.Popen([sys.executable, str(ROOT / 'app.py'), '--lan', '--port', '8000'],
                                 cwd=ROOT, env=env)
        exit_code = child.wait()
    except KeyboardInterrupt:
        print('\nStopping LAN review...', flush=True)
    except subprocess.CalledProcessError as error:
        print('Windows setup failed: ' + error_detail(error), file=sys.stderr)
        exit_code = 1
    finally:
        # Further Ctrl+C presses must not interrupt firewall cleanup.
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        try:
            if child and child.poll() is None:
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.terminate()
                    child.wait(timeout=10)
        finally:
            try:
                remove_rule()
                print('Temporary ASL firewall rule removed.', flush=True)
            except subprocess.CalledProcessError as error:
                print(f'Cleanup failed. Remove ONLY rule {RULE} using Windows Firewall.\n{error_detail(error)}', file=sys.stderr)
                exit_code = 1
    return exit_code


if __name__ == '__main__':
    raise SystemExit(main())
