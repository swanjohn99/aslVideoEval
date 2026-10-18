"""Download the three attributed local ASL references from the existing manifest.

Run: python scripts/download_demos.py
Requires yt-dlp and ffmpeg; no files are published or uploaded.
"""

import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--yt-dlp", help="Path to yt-dlp executable")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    destination = root / "student-assignments"
    entries = json.loads((destination / "manifest.json").read_text(encoding="utf-8"))
    installed = Path(r"C:\Program Files\yt-dlp\yt-dlp.exe")
    executable = args.yt_dlp or shutil.which("yt-dlp") or (
        str(installed) if sys.platform == "win32" and installed.is_file() else None
    )
    if not executable:
        parser.error("yt-dlp was not found; supply --yt-dlp PATH")
    if not shutil.which("ffmpeg"):
        parser.error("ffmpeg must be available in PATH")
    for entry in entries:
        filename = entry["filename"]
        if Path(filename).name != filename or not filename.endswith(".mp4"):
            raise ValueError(f"Invalid demo filename: {filename!r}")
        output = destination / filename
        if output.is_file() and output.stat().st_size:
            print(f"Already present: {output}", flush=True)
            continue
        command = [
            executable, "--no-simulate", "--no-playlist", "--no-progress",
            "--socket-timeout", "20", "--retries", "1", "--no-overwrites",
        ]
        if "youtube.com/" in entry["source_url"]:
            # This sentence source is video-only, matching the delivered artifact.
            command += ["-f", "bv[height<=720][vcodec^=avc1]"]
        command += ["-o", str(output), entry["source_url"]]
        print(f"Downloading: {entry['title']}", flush=True)
        subprocess.run(command, cwd=root, check=True)
        if not output.is_file() or not output.stat().st_size:
            raise RuntimeError(f"Downloader did not produce {output}")
    print("Three local references available. Preserve attribution; do not redistribute.")


if __name__ == "__main__":
    main()
