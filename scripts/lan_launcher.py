"""Elevated Windows LAN supervisor. Owns one narrow firewall rule per port."""
import argparse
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


def remove_rule(rule=RULE):
    # A missing -Name query sets PowerShell's failure status even when its error
    # is silenced. Enumerate successfully, then remove only an exact name match.
    powershell("$ownedRules = @(Get-NetFirewallRule -PolicyStore PersistentStore -ErrorAction Stop "
               "| Where-Object { $_.Name -eq '" + rule + "' }); "
               "if ($ownedRules.Count -gt 0) { $ownedRules | Remove-NetFirewallRule -ErrorAction Stop }")


def error_detail(error):
    return (error.stderr or error.stdout or str(error)).strip()


def main(argv=None):
    if sys.platform != 'win32' or not ctypes.windll.shell32.IsUserAnAdmin():
        raise SystemExit('Run start.cmd --lan and approve the Windows administrator prompt.')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port', type=int, default=8000)
    parser.add_argument('--data', type=Path)
    parser.add_argument('--no-demos', action='store_true')
    options = parser.parse_args(argv)
    port = options.port
    if not 1 <= port <= 65535:
        parser.error('--port must be between 1 and 65535')
    rule = f'Still-ASLReview-LAN-{port}'
    # Refuse to replace a rule while another process is already serving this port.
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            probe.bind(('0.0.0.0', port))
        except OSError:
            raise SystemExit(f'Port {port} is already in use. Stop that server or choose --port with a different port.')
    child = None
    exit_code = 0
    try:
        remove_rule(rule)  # Only this port's named rule; cleans up an interrupted launch.
        executable = sys.executable.replace("'", "''")
        powershell(f"New-NetFirewallRule -Name '{rule}' -DisplayName 'Still ASL review temporary LAN access' "
                   f"-Direction Inbound -Action Allow -Protocol TCP -LocalPort {port} -Profile Private "
                   f"-RemoteAddress LocalSubnet -Program '{executable}' | Out-Null")
        password = secrets.token_urlsafe(12)
        env = dict(os.environ, ASL_LAN_PASSWORD=password)
        addresses = powershell("Get-NetIPAddress -AddressFamily IPv4 | Where-Object { "
                               "$_.IPAddress -ne '127.0.0.1' -and $_.IPAddress -notlike '169.254.*' } "
                               "| Select-Object -ExpandProperty IPAddress").stdout.splitlines()
        print('\nOpen on the other computer (same trusted network):', flush=True)
        for address in addresses:
            print(f'  http://{address.strip()}:{port}/', flush=True)
        print(f'Username: teacher\nAccess code: {password}\n', flush=True)
        print('Private networks only. HTTP is not encrypted; do not use public Wi-Fi or router port forwarding.\n'
              f'Record corrections on the host laptop: http://127.0.0.1:{port}/\n'
              'Keep this window open. Ctrl+C stops the app and removes its firewall rule.', flush=True)
        command = [sys.executable, str(ROOT / 'app.py'), '--lan', '--port', str(port)]
        if options.data is not None:
            command.extend(['--data', str(options.data.resolve())])
        if options.no_demos:
            command.append('--no-demos')
        child = subprocess.Popen(command,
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
                remove_rule(rule)
                print('Temporary ASL firewall rule removed.', flush=True)
            except subprocess.CalledProcessError as error:
                print(f'Cleanup failed. Remove ONLY rule {rule} using Windows Firewall.\n{error_detail(error)}', file=sys.stderr)
                exit_code = 1
    return exit_code


if __name__ == '__main__':
    raise SystemExit(main())
