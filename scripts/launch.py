"""Shared local/LAN entry point for the Windows and macOS launchers."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import signal
import socket
import subprocess
import sys
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]


def lan_addresses():
    candidates = set()
    try:
        candidates.update(socket.gethostbyname_ex(socket.gethostname())[2])
    except OSError:
        pass
    # macOS hostname resolution may omit the active Wi-Fi/Ethernet interface.
    try:
        result = subprocess.run(['/sbin/ifconfig'], capture_output=True, text=True, timeout=5)
        candidates.update(re.findall(r'\binet (\d+\.\d+\.\d+\.\d+)\b', result.stdout))
    except (OSError, subprocess.TimeoutExpired):
        pass
    addresses = []
    for value in candidates:
        try:
            address = ipaddress.IPv4Address(value)
        except ipaddress.AddressValueError:
            continue
        if not (address.is_loopback or address.is_link_local or address.is_unspecified or address.is_multicast):
            addresses.append(str(address))
    return sorted(addresses)


def main(argv=None):
    parser = argparse.ArgumentParser(description='Start Still locally, or share it on your network with --lan.')
    parser.add_argument('--lan', action='store_true', help='Enable network access with a generated access code')
    parser.add_argument('--port', type=int, help='Local default: 8765; LAN default: 8000 (Windows LAN uses only 8000)')
    parser.add_argument('--data', type=Path, help='Workspace data directory')
    parser.add_argument('--no-demos', action='store_true')
    options = parser.parse_args(argv)
    port = options.port if options.port is not None else (8000 if options.lan else 8765)
    if not 1 <= port <= 65535:
        parser.error('--port must be between 1 and 65535')
    if options.lan and sys.platform == 'win32':
        if port != 8000 or options.data is not None or options.no_demos:
            parser.error('Windows LAN mode supports --lan only (port 8000 and the default workspace).')
        print('Starting private-network review. Approve the administrator prompt for the temporary firewall rule.', flush=True)
        return subprocess.run(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass',
                               '-File', str(ROOT / 'start-lan.ps1')], cwd=ROOT).returncode

    command = [sys.executable, str(ROOT / 'app.py'), '--port', str(port)]
    env = dict(os.environ)
    if options.data is not None:
        command.extend(['--data', str(options.data.resolve())])
    if options.no_demos:
        command.append('--no-demos')
    reclaim_port(port)
    if options.lan:
        command.append('--lan')
        env['ASL_LAN_PASSWORD'] = secrets.token_urlsafe(12)
        print('\nOpen on another computer on the same trusted network:', flush=True)
        addresses = lan_addresses()
        for address in addresses:
            print(f'  http://{address}:{port}/', flush=True)
        if not addresses:
            print(f'  http://<this computer\'s network IPv4 address>:{port}/', flush=True)
        print(f"Username: teacher\nAccess code: {env['ASL_LAN_PASSWORD']}\n", flush=True)
        print('HTTP is not encrypted. Use only a trusted private network.\n'
              'If the host firewall prompts, allow incoming connections for Python.\n'
              'This launcher does not change macOS firewall settings.', flush=True)
    print(f'Open on this computer: http://127.0.0.1:{port}/\n'
          'Use this local address for camera recording. Keep this terminal open; Ctrl+C stops the app.', flush=True)
    # Run in this process. A second Python process stays alive after cmd.exe
    # asks "Terminate batch job?" and the start.cmd window closes.
    return start_server(command, env)


def start_server(command, env):
    previous_argv = sys.argv[:]
    replaced = {}
    try:
        for key, value in env.items():
            if os.environ.get(key) != value:
                replaced[key] = os.environ.get(key)
                os.environ[key] = value
        sys.argv = list(command[1:])
        os.chdir(ROOT)
        if str(ROOT) not in sys.path:
            sys.path.insert(0, str(ROOT))
        from asl_review.server import main as serve
        try:
            serve()
        except KeyboardInterrupt:
            print('\nStopping.', flush=True)
            return 130
        return 0
    finally:
        sys.argv = previous_argv
        for key, previous in replaced.items():
            if previous is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = previous


if __name__ == '__main__':
    raise SystemExit(main())
