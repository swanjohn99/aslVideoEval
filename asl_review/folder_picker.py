from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PICK_SCRIPT = ROOT / "scripts" / "pick_folder.py"


def pick_folder(initial_dir: str | None = None) -> str | None:
    """Open a native folder picker on the computer running Still. Returns None if cancelled."""
    override = os.environ.get("ASL_TEST_SOURCE_FOLDER")
    if override is not None:
        return override.strip() or None
    initial = (initial_dir or "").strip()
    command = [sys.executable, str(PICK_SCRIPT)]
    if initial and Path(initial).is_dir():
        command.append(initial)
    env = dict(os.environ)
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    try:
        completed = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=3600, cwd=ROOT, env=env)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise RuntimeError("The folder picker could not open.") from error
    if completed.returncode != 0:
        detail = (completed.stderr or "").strip().splitlines()
        raise RuntimeError(detail[-1] if detail else "The folder picker could not open.")
    path = completed.stdout.strip()
    return path or None
