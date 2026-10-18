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
SIGTERM = getattr(signal, 'SIGTERM', 15)
SIGKILL = getattr(signal, 'SIGKILL', 9)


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
    if sys.version_info < (3, 10):
        print('Still requires Python 3.10 or newer. Select it with ASL_PYTHON or install a supported Python.', file=sys.stderr)
        return 1
    parser = argparse.ArgumentParser(description='Start Still locally, or share it on your network with --lan.')
    parser.add_argument('--lan', action='store_true', help='Enable network access with a generated access code')
    parser.add_argument('--port', type=int, help='Local default: 8765; LAN default: 8000')
    parser.add_argument('--data', type=Path, help='Workspace data directory')
    parser.add_argument('--no-demos', action='store_true')
    options = parser.parse_args(argv)
    port = options.port if options.port is not None else (8000 if options.lan else 8765)
    if not 1 <= port <= 65535:
        parser.error('--port must be between 1 and 65535')
    if options.lan and sys.platform == 'win32':
        print('Starting private-network review. Approve the administrator prompt for the temporary firewall rule.', flush=True)
        command = ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass',
                   '-File', str(ROOT / 'start-lan.ps1'), '-PythonExecutable', sys.executable, '-Port', str(port)]
        if options.data is not None:
            command.extend(['-DataDirectory', str(options.data.resolve())])
        if options.no_demos:
            command.append('-NoDemos')
        return subprocess.run(command, cwd=ROOT).returncode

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


def reclaim_port(port):
    """Stop a previous copy of this app so the new window owns the port."""
    pids = [pid for pid in listening_pids(port) if pid > 0 and pid != os.getpid()]
    if not pids:
        return
    if not (health_is_ours(port) or all(is_our_server(command_line(pid)) for pid in pids)):
        refuse_busy_port(port)
    print(f'Replacing the server already running on port {port}.', flush=True)
    for pid in pids:
        stop_listener(pid)
    if not wait_until_free(port):
        refuse_busy_port(port)


def refuse_busy_port(port):
    print(f'Cannot start on port {port}: address already in use\nTry --port 8766.\n', file=sys.stderr, end='')
    raise SystemExit(1)


def health_is_ours(port):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(f'http://127.0.0.1:{port}/api/health', timeout=2) as response:
            payload = json.loads(response.read().decode('utf-8'))
    except (OSError, ValueError):
        return False
    return isinstance(payload, dict) and payload.get('ok') is True and payload.get('app') == 'ASL Review'


def is_our_server(command):
    if not command:
        return False
    root = str(ROOT).replace('\\', '/').lower()
    # Preserve quoted script paths containing spaces on either platform.
    for match in re.finditer(r'''"([^"]*)"|'([^']*)'|(\S+)''', command.replace('\\', '/')):
        token = next(value for value in match.groups() if value is not None)
        token = token.strip('"').strip("'").lower()
        if not _is_server_script(token):
            continue
        if _is_absolute(token):
            if token.startswith(root + '/'):
                return True
            continue
        if token.removeprefix('./') in ('app.py', 'scripts/launch.py', 'scripts/lan_launcher.py'):
            return True
    return False


def _is_server_script(token):
    names = ('app.py', 'scripts/launch.py', 'scripts/lan_launcher.py')
    return token in names or any(token.endswith('/' + name) for name in names)


def _is_absolute(token):
    return token.startswith('/') or (len(token) > 2 and token[1] == ':')


def listening_pids(port):
    try:
        if sys.platform == 'win32':
            result = subprocess.run(['netstat', '-ano', '-p', 'tcp'], capture_output=True, text=True, timeout=5, check=False)
            return _pids_from_netstat(result.stdout or '', port)
        result = subprocess.run(['lsof', '-nP', f'-iTCP:{port}', '-sTCP:LISTEN', '-t'], capture_output=True, text=True, timeout=5, check=False)
        return _pids_from_lsof(result.stdout or '')
    except (OSError, subprocess.TimeoutExpired):
        return []


def _pids_from_netstat(output, port):
    pids = set()
    for line in output.splitlines():
        parts = line.split()
        if len(parts) < 5 or parts[0] != 'TCP' or parts[3] != 'LISTENING':
            continue
        if _local_port(parts[1]) != port:
            continue
        if parts[4].isdigit():
            pid = int(parts[4])
            if pid > 0:
                pids.add(pid)
    return sorted(pids)


def _local_port(address):
    if address.startswith('['):
        _, separator, suffix = address.rpartition(']:')
    else:
        _, separator, suffix = address.rpartition(':')
    if separator and suffix.isdigit():
        return int(suffix)
    return None


def _pids_from_lsof(output):
    pids = set()
    for line in output.splitlines():
        line = line.strip()
        if line.isdigit():
            pid = int(line)
            if pid > 0:
                pids.add(pid)
    return sorted(pids)


def command_line(pid):
    try:
        if sys.platform == 'win32':
            result = subprocess.run(
                ['powershell.exe', '-NoProfile', '-Command',
                 f'(Get-CimInstance Win32_Process -Filter "ProcessId={int(pid)}").CommandLine'],
                capture_output=True, text=True, timeout=10, check=False)
        else:
            result = subprocess.run(['ps', '-p', str(int(pid)), '-o', 'args='], capture_output=True, text=True, timeout=5, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return ''
    return (result.stdout or '').strip()


def stop_listener(pid, force=False):
    pid = int(pid)
    if pid <= 0 or pid == os.getpid():
        return
    if sys.platform == 'win32':
        subprocess.run(['taskkill', '/PID', str(pid), '/T', '/F'], capture_output=True, text=True, timeout=15, check=False)
        return
    try:
        os.kill(pid, SIGKILL if force else SIGTERM)
    except OSError:
        pass


def wait_until_free(port, timeout=5.0):
    deadline = time.monotonic() + timeout
    force_after = time.monotonic() + 0.5
    while True:
        pids = [pid for pid in listening_pids(port) if pid > 0 and pid != os.getpid()]
        if not pids:
            return True
        if sys.platform != 'win32' and time.monotonic() >= force_after:
            for pid in pids:
                stop_listener(pid, force=True)
            force_after = deadline + 1
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.1)


if __name__ == '__main__':
    raise SystemExit(main())
