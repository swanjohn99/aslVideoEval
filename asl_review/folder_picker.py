from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PICK_SCRIPT = ROOT / "scripts" / "pick_folder.py"
DELETED_DIRECTORY = "deleted files"
DATA_FOLDER_ERROR = "Choose the folder containing the original videos. The data folder and its subfolders contain Still's working files and cannot be selected."


def path_in_data_directory(value: str) -> bool:
    """Reject working folders, including paths that reach them through a symlink."""
    if not isinstance(value, str) or not value.strip():
        return False
    path = Path(value).expanduser()
    if any(part.casefold() == "data" for part in path.parts):
        return True
    return any(part.casefold() == "data" for part in path.resolve().parts)


def path_in_deleted_files(value: str) -> bool:
    """True when a directory in the path is named deleted files."""
    if not isinstance(value, str) or not value.strip():
        return False
    try:
        path = Path(value)
        parts = path.parts
    except (TypeError, ValueError):
        return False
    if path.suffix and parts:
        parts = parts[:-1]
    return any(part.casefold() == DELETED_DIRECTORY for part in parts)


def _run_picker(command: list[str], failure: str) -> str | None:
    env = dict(os.environ)
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    try:
        completed = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=3600, cwd=ROOT, env=env)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise RuntimeError(failure) from error
    if completed.returncode != 0:
        detail = (completed.stderr or "").strip().splitlines()
        raise RuntimeError(detail[-1] if detail else failure)
    path = completed.stdout.strip()
    return path or None


def pick_folder(initial_dir: str | None = None) -> str | None:
    """Open a native folder picker on the computer running Still. Returns None if cancelled."""
    override = os.environ.get("ASL_TEST_SOURCE_FOLDER")
    if override is not None:
        path = override.strip() or None
        if path and path_in_data_directory(path):
            raise RuntimeError(DATA_FOLDER_ERROR)
        return path
    initial = (initial_dir or "").strip()
    if path_in_data_directory(initial):
        initial = ""
    command = [sys.executable, str(PICK_SCRIPT)]
    if initial and Path(initial).is_dir():
        command.append(initial)
    path = _run_picker(command, "The folder picker could not open.")
    if path and path_in_data_directory(path):
        raise RuntimeError(DATA_FOLDER_ERROR)
    return path


def pick_file(initial_dir: str | None = None) -> str | None:
    """Open a native video file picker. Returns None if cancelled."""
    override = os.environ.get("ASL_TEST_REFERENCE_FILE")
    if override is not None:
        return override.strip() or None
    initial = (initial_dir or "").strip()
    if path_in_deleted_files(initial):
        initial = ""
    command = [sys.executable, str(PICK_SCRIPT), "--file"]
    if initial and Path(initial).is_dir():
        command.append(initial)
    return _run_picker(command, "The file picker could not open.")
