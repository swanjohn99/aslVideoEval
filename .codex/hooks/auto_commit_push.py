#!/usr/bin/env python3
"""Commit and push files first changed during a Codex turn."""

import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


EMAIL = "michelle.boruah@gmail.com"
NAME = "swanjohn99"
BRANCH = "main"
REMOTE = "origin"
REMOTE_URL = "https://github.com/swanjohn99/aslvideoeval.git"


def git(root, *args, check=True, env=None):
    return subprocess.run(
        ["git", *args], cwd=root, env=env, capture_output=True, check=check
    )


def paths(output):
    return {os.fsdecode(item) for item in output.split(b"\0") if item}


def dirty_paths(root):
    changed = paths(git(root, "diff", "--name-only", "-z", "HEAD").stdout)
    untracked = paths(git(root, "ls-files", "--others", "--exclude-standard", "-z").stdout)
    return changed | untracked


def sensitive(path):
    name = Path(path).name.lower()
    return (
        name == ".env"
        or name.startswith(".env.")
        or name == "credentials.json"
        or name.endswith((".pem", ".key"))
        or "secret" in name
        or "credential" in name
    )


def state_file(root, session, turn):
    key = hashlib.sha256(f"{root}\0{session}\0{turn}".encode()).hexdigest()
    return Path(tempfile.gettempdir()) / f"codex-auto-commit-{key}.json"


def notify(message):
    print(json.dumps({"systemMessage": message}))


def main():
    event = sys.argv[1]
    payload = json.load(sys.stdin)
    root = Path(__file__).resolve().parents[2]
    cwd = Path(payload.get("cwd", ".")).resolve()
    if cwd != root and root not in cwd.parents:
        return
    session, turn = payload.get("session_id"), payload.get("turn_id")
    if not session or not turn:
        return
    state = state_file(root, session, turn)
    branch = git(root, "symbolic-ref", "--quiet", "--short", "HEAD", check=False).stdout.decode().strip()
    head = git(root, "rev-parse", "HEAD").stdout.decode().strip()
    remote_url = git(root, "remote", "get-url", REMOTE, check=False).stdout.decode().strip()
    if event == "start":
        if not state.exists():
            baseline = {"head": head, "branch": branch, "dirty": sorted(dirty_paths(root))}
            state.write_text(json.dumps(baseline))
        return
    if not state.exists():
        notify("Auto commit skipped: no start-of-turn snapshot was available.")
        return
    baseline = json.loads(state.read_text())
    state.unlink(missing_ok=True)
    if branch != BRANCH or branch != baseline["branch"] or head != baseline["head"]:
        notify("Auto commit skipped: branch or HEAD changed during the turn.")
        return
    if remote_url != REMOTE_URL:
        notify("Auto commit skipped: origin no longer points to the approved repository.")
        return
    if git(root, "diff", "--cached", "--quiet", check=False).returncode != 0:
        notify("Auto commit skipped: staged changes need a separate commit.")
        return
    candidates = sorted(dirty_paths(root) - set(baseline["dirty"]))
    candidates = [path for path in candidates if not sensitive(path)]
    if not candidates:
        return
    git(root, "add", "-A", "--", *candidates)
    if git(root, "diff", "--cached", "--quiet", check=False).returncode == 0:
        return
    env = dict(os.environ, GIT_AUTHOR_NAME=NAME, GIT_AUTHOR_EMAIL=EMAIL,
               GIT_COMMITTER_NAME=NAME, GIT_COMMITTER_EMAIL=EMAIL)
    git(root, "-c", f"user.name={NAME}", "-c", f"user.email={EMAIL}",
        "commit", "-m", "auto: save Codex changes", env=env)
    result = git(root, "push", REMOTE, "HEAD:refs/heads/main", check=False)
    if result.returncode:
        detail = result.stderr.decode(errors="replace").strip().splitlines()[-1:]
        notify("Codex changes committed locally, but push failed: " + (detail[0] if detail else "unknown error"))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        notify(f"Auto commit/push failed: {exc}")
