#!/usr/bin/env python3
"""Dispatch commit-and-push to .ps1 on Windows, .sh elsewhere. Fail open."""
from __future__ import annotations

import os
import subprocess
import sys


def _drain_stdin() -> None:
    try:
        sys.stdin.read()
    except Exception:
        pass


def _powershell() -> list[str]:
    # Prefer Windows PowerShell; fall back to pwsh if present.
    for exe in ("powershell", "pwsh"):
        try:
            subprocess.run(
                [exe, "-NoProfile", "-Command", "exit 0"],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )
            return [exe]
        except FileNotFoundError:
            continue
    return ["powershell"]


def _run_hook(hooks_dir: str, cwd: str | None = None) -> None:
    win = os.name == "nt" or sys.platform.startswith("win")
    if win:
        script = os.path.join(hooks_dir, "commit-and-push.ps1")
        cmd = _powershell() + [
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            script,
        ]
    else:
        script = os.path.join(hooks_dir, "commit-and-push.sh")
        cmd = ["bash", script]
    subprocess.run(cmd, cwd=cwd, stdin=subprocess.DEVNULL, check=False)


def main() -> int:
    _drain_stdin()
    here = os.path.dirname(os.path.abspath(__file__))
    try:
        _run_hook(here)
    except Exception:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
