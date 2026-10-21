from __future__ import annotations

import copy
import html
import hashlib
import json
import math
import mimetypes
import os
import re
import shutil
import sqlite3
import subprocess
import tempfile
import threading
import time
import unicodedata
import uuid
import zipfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from .folder_picker import path_in_deleted_files
from .tracking import TrackingJobs, tracking_installed

ROOT = Path(__file__).resolve().parents[1]
CATEGORIES = ["General feedback", "Handshape", "Orientation", "Location", "Movement", "Facial marker", "Grammar", "Use of space", "Sentence meaning", "Fluency"]
PURPOSES = ["Correction", "Practice suggestion", "Question", "Strength"]
VIDEO_SUFFIXES = {".mp4", ".mov", ".webm", ".m4v", ".mkv", ".avi"}


class ReviewError(ValueError):
    pass


class Conflict(ReviewError):
    pass


def feedback_key(feedback):
    return json.dumps(feedback, sort_keys=True, ensure_ascii=False)


def cleanup_key(submission, library):
    """Identify the saved feedback and subtitle text represented by an export."""
    used = {clip.get("library_id") for item in submission.get("feedback", []) for clip in item.get("clips", [])}
    used.add((submission.get("correction") or {}).get("library_id"))
    payload = {"asset_id": submission["asset_id"], "feedback": submission.get("feedback", []),
               "correction": submission.get("correction"),
               "subtitles": {entry["id"]: entry.get("description", "") for entry in library if entry["id"] in used}}
    return hashlib.sha256(feedback_key(payload).encode("utf-8")).hexdigest()


EVALUATED_FOLDER = "evaluated"
ERROR_LOG = "errors.log"


def safe_export_name(filename):
    if not isinstance(filename, str) or not filename or filename in {".", ".."}:
        return False
    if Path(filename).name != filename:
        return False
    return not any(ord(char) < 32 or char in "/\\" for char in filename)


def video_export_filename(asset):
    """Use the source video's file name. Non-MP4 sources keep that stem and use .mp4."""
    source = asset.get("source_path") or ""
    if isinstance(source, str) and source.strip():
        raw = Path(source).name
    else:
        named = str(asset.get("name") or "")
        original = str(asset.get("original") or "")
        if Path(named).suffix.lower() in VIDEO_SUFFIXES:
            raw = Path(named).name
        elif Path(original).suffix.lower() in VIDEO_SUFFIXES:
            raw = Path(original).name
        else:
            raw = Path(named).name or Path(original).name or "export"
    raw = Path(str(raw)).name
    if not safe_export_name(raw):
        raw = "export.mp4"
    if Path(raw).suffix.lower() == ".mp4" and Path(raw).stem not in {"", ".", ".."}:
        return raw
    stem = Path(raw).stem
    if stem in {"", ".", ".."}:
        stem = "export"
    return f"{stem}.mp4"


def displaced_export_path(destination):
    stem, suffix = destination.stem, destination.suffix
    for index in range(1, 10000):
        candidate = destination.with_name(f"{stem} ({index}){suffix}")
        if not candidate.exists():
            return candidate
    raise ReviewError("Could not rename the previous export.")


def displace_existing_export(destination):
    if not destination.exists():
        return None
    if not destination.is_file():
        raise ReviewError(f"Could not save the export in {destination.parent}. A folder is using the video name.")
    target = displaced_export_path(destination)
    try:
        destination.rename(target)
    except OSError as error:
        raise ReviewError(f"Could not rename the previous export in {destination.parent}.") from error
    return target


def restore_displaced_export(displaced, destination):
    if displaced and displaced.is_file() and not destination.exists():
        try:
            displaced.rename(destination)
        except OSError:
            pass


def export_filename(name, count, extension):
    suffix = f"[{count}].{extension}"
    if count > 9999 or len(suffix) >= 20:
        raise ReviewError("Export number is too large to fit in the file name.")
    room = 20 - len(suffix)
    slug = re.sub(r"[^A-Za-z0-9_-]+", "-", str(name)).strip("-_")[:room].strip("-_")
    if not slug:
        slug = "export"[:room]
    return f"{slug}{suffix}"


def completed_export_count(submission):
    number = submission.get("export_count")
    count = number if isinstance(number, int) and not isinstance(number, bool) and 0 <= number <= 9999 else 0
    last = submission.get("last_export")
    filename = str(last.get("filename") or "") if isinstance(last, dict) else ""
    match = re.search(r"\[(\d{1,4})\]\.(?:mp4|zip)$", filename)
    if match:
        return max(count, int(match.group(1)))
    if filename:
        return max(count, 1)
    return count


class ExportJobs:
    def __init__(self):
        self.lock = threading.Lock()
        self.jobs = {}
        self.queue = []
        self.running = False

    def view(self, job):
        return {"status": job.get("status", "idle"), "submission_id": job.get("submission_id", ""),
                "filename": job.get("filename", ""), "saved_directory": job.get("saved_directory", ""),
                "saved_path": job.get("saved_path", ""), "error": job.get("error", ""),
                "revision": job.get("revision"), "last_export": job.get("last_export"),
                "submission_status": job.get("submission_status"), "export_count": job.get("export_count")}

    def status(self, submission_id):
        with self.lock:
            job = self.jobs.get(submission_id)
            if not job:
                return {"status": "idle", "submission_id": submission_id, "filename": "", "saved_directory": "",
                        "saved_path": "", "error": ""}
            return self.view(job)

    def enqueue(self, store, prepared):
        submission_id = prepared["submission_id"]
        with self.lock:
            active = self.jobs.get(submission_id)
            if active and active.get("status") == "running":
                return self.view(active)
            record = {"status": "running", "error": "", "submission_id": submission_id, "filename": prepared["filename"],
                      "saved_directory": prepared["saved_directory"], "saved_path": prepared["saved_path"], "prepared": prepared}
            self.jobs[submission_id] = record
            self.queue.append(submission_id)
            if not self.running:
                self.running = True
                threading.Thread(target=self._worker, args=(store,), name="export", daemon=True).start()
            return self.view(record)

    def _worker(self, store):
        while True:
            with self.lock:
                if not self.queue:
                    self.running = False
                    if not self.queue:
                        return
                    self.running = True
                    continue
                submission_id = self.queue.pop(0)
                prepared = self.jobs[submission_id]["prepared"]
            label = prepared.get("label") or submission_id[:8]
            print(f"Export {label}: started", flush=True)
            try:
                result = store._execute_export(prepared)
            except Exception as error:
                if isinstance(error, ReviewError):
                    message = str(error)
                else:
                    print(f"Export failed: {type(error).__name__}: {error}", flush=True)
                    message = "Combined video export failed. Original videos and feedback remain saved."
                with self.lock:
                    record = self.jobs.get(submission_id)
                    if record and record.get("prepared") is prepared:
                        record["status"] = "error"
                        record["error"] = message
                print(f"Export {label}: failed - {message}", flush=True)
                continue
            with self.lock:
                record = self.jobs.get(submission_id)
                if record and record.get("prepared") is prepared:
                    record.update({"status": "ready", "error": "", "revision": result["revision"],
                                   "last_export": result["last_export"], "submission_status": result["submission_status"],
                                   "export_count": result["export_count"], "filename": result["filename"],
                                   "saved_directory": result["saved_directory"], "saved_path": result["saved_path"]})
            print(f"Export {label}: ready", flush=True)


def identifier():
    return uuid.uuid4().hex


def stamp():
    return time.time()


def media_tool(name):
    """Find a system installation or the project's portable media tools."""
    return shutil.which(name) or shutil.which(name, path=str(ROOT / ".tools" / "bin"))


def finite(value, low=0, high=86400):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and low <= value <= high


def text(value, limit=10000):
    if not isinstance(value, str) or len(value) > limit:
        raise ReviewError("A text field is invalid or too long.")
    return value


CORRECTION_KEYS = ("asset_id", "title", "library_id", "note")


def normalize_correction(correction):
    if correction is None:
        return None
    if not isinstance(correction, dict):
        raise ReviewError("A correction recording is invalid.")
    cleaned = {}
    for key in CORRECTION_KEYS:
        if key not in correction:
            continue
        value = correction[key]
        if key == "library_id" and not isinstance(value, str):
            continue
        cleaned[key] = value
    if not cleaned.get("asset_id"):
        return None
    return cleaned


def sole_clips(clips):
    if not isinstance(clips, list) or not clips:
        return []
    return [clips[-1]]


def normalize_state(state):
    for submission in state.get("submissions") or []:
        if not isinstance(submission, dict):
            continue
        for item in submission.get("feedback") or []:
            if isinstance(item, dict) and isinstance(item.get("clips"), list) and len(item["clips"]) > 1:
                item["clips"] = sole_clips(item["clips"])
        if "correction" not in submission:
            continue
        normalized = normalize_correction(submission.get("correction"))
        if normalized is None:
            submission.pop("correction", None)
        else:
            submission["correction"] = normalized


class Store:
    def __init__(self, directory, seed=True):
        self.directory = Path(directory).resolve()
        self.media = self.directory / "media"
        self.exports = self.directory / "exports"
        self.deleted = self.directory / "deleted files"
        self.media.mkdir(parents=True, exist_ok=True)
        self.exports.mkdir(parents=True, exist_ok=True)
        self.deleted.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.tracking_jobs = TrackingJobs()
        self.export_jobs = ExportJobs()
        self.ffmpeg = media_tool("ffmpeg")
        self.ffprobe = media_tool("ffprobe")
        if self.ffmpeg and not self.ffprobe:
            candidate = Path(self.ffmpeg).with_name("ffprobe.exe" if os.name == "nt" else "ffprobe")
            self.ffprobe = str(candidate) if candidate.is_file() else None
        with self.connection() as db:
            db.execute("CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, metadata TEXT NOT NULL)")
            db.execute("CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, state TEXT NOT NULL)")
            db.execute("CREATE TABLE IF NOT EXISTS export_files (filename TEXT PRIMARY KEY, path TEXT NOT NULL)")
            db.execute("CREATE TABLE IF NOT EXISTS cleanup_exports (submission_id TEXT PRIMARY KEY, path TEXT NOT NULL, fingerprint TEXT NOT NULL)")
            initial = {"assignments": [], "submissions": [], "library": [], "session": {"sofa": True, "scale": 1, "countdown": 3, "submission_id": None, "assignment_id": None, "feedback_id": None, "gamepad": {}, "shortcuts": {}}}
            db.execute("INSERT OR IGNORE INTO workspace VALUES (1, 0, ?)", (json.dumps(initial),))
        if seed:
            self.seed_demos()

    @contextmanager
    def connection(self):
        db = sqlite3.connect(self.directory / "review.sqlite3", timeout=20)
        try:
            db.execute("PRAGMA journal_mode=WAL")
            with db:
                yield db
        finally:
            db.close()

    def read(self):
        with self.lock, self.connection() as db:
            revision, document = db.execute("SELECT revision, state FROM workspace WHERE id=1").fetchone()
            state = json.loads(document)
            assets = [json.loads(row[0]) for row in db.execute("SELECT metadata FROM assets")]
        source_folder = state["session"].get("source_folder", "")
        asset_map = {asset["id"]: asset for asset in assets}
        evaluated_files = {}
        for submission in state["submissions"]:
            asset = asset_map.get(submission["asset_id"])
            submission["evaluated_export_count"] = self.evaluated_export_count(asset, source_folder, evaluated_files) if asset else 0
        output_folder = self.output_directory(source_folder)
        return {"revision": revision, "state": state, "assets": assets, "capabilities": {"ffmpeg": bool(self.ffmpeg), "ffprobe": bool(self.ffprobe), "tracking": tracking_installed()}, "categories": CATEGORIES, "purposes": PURPOSES, "source_folder": source_folder, "output_folder": str(output_folder)}

    def source_directory(self, value, must_exist=False, allow_root=False):
        value = text(value, 32768).strip()
        try:
            directory = Path(value).expanduser()
            if not value or not directory.is_absolute():
                raise ReviewError("Enter the full path to a source folder on the computer running Still.")
            directory = directory.resolve() if must_exist else Path(os.path.abspath(directory))
            if not allow_root and directory == directory.parent:
                raise ReviewError("Choose a named source folder, rather than a drive or filesystem root.")
            if must_exist and not directory.is_dir():
                raise ReviewError("The source folder is unavailable. Choose an existing folder on the computer running Still.")
        except (OSError, ValueError) as error:
            if isinstance(error, ReviewError):
                raise
            raise ReviewError("The folder path is invalid or unavailable.") from error
        return directory

    def output_directory(self, source_folder):
        if not source_folder:
            return self.exports
        return self.source_directory(source_folder)

    def export_directory(self, asset, source_folder=""):
        source_path = asset.get("source_path") or ""
        if isinstance(source_path, str) and source_path.strip():
            return Path(source_path).expanduser().parent
        folder = asset.get("source_folder") or source_folder
        if folder:
            return self.source_directory(folder, must_exist=True)
        return self.exports

    def exported_paths(self):
        with self.connection() as db:
            found = set()
            for (value,) in db.execute("SELECT path FROM export_files"):
                try:
                    found.add(str(Path(value).resolve()))
                except OSError:
                    found.add(str(value))
            return found

    def evaluated_export_count(self, asset, source_folder="", files=None):
        """Derive the export indicator from evaluated videos currently on disk."""
        files = {} if files is None else files
        try:
            folder = self.export_directory(asset, source_folder) / EVALUATED_FOLDER
            if folder not in files:
                files[folder] = [path.name for path in folder.iterdir() if path.is_file()]
            stem = Path(video_export_filename(asset)).stem
            pattern = re.compile(re.escape(stem) + r"(?: \([1-9]\d*\))?(?:_uploaded)?\.mp4", re.IGNORECASE)
            return sum(bool(pattern.fullmatch(name)) for name in files[folder])
        except (OSError, ReviewError):
            return 0

    def browse_folders(self, path=""):
        if not path:
            configured = self.read()["source_folder"]
            path = str(ROOT)
            try:
                if configured and Path(configured).is_dir():
                    path = configured
            except OSError:
                pass
        directory = self.source_directory(path, must_exist=True, allow_root=True)
        try:
            folders, videos = [], []
            for child in directory.iterdir():
                try:
                    if child.is_dir():
                        folders.append(child)
                    elif child.is_file() and child.suffix.lower() in VIDEO_SUFFIXES:
                        videos.append(child)
                except OSError:
                    continue
            folders.sort(key=lambda child: child.name.casefold())
            videos.sort(key=lambda child: child.name.casefold())
        except OSError as error:
            raise ReviewError("This folder cannot be opened. Check its permissions or choose another folder.") from error
        drives = []
        if os.name == "nt":
            for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
                try:
                    if Path(f"{letter}:\\").is_dir():
                        drives.append({"name": f"{letter}:", "path": f"{letter}:\\"})
                except OSError:
                    continue
        shown = videos[:200]
        return {"path": str(directory), "parent": str(directory.parent) if directory.parent != directory else None,
                "root": directory.anchor, "folders": [{"name": child.name, "path": str(child)} for child in folders], "drives": drives,
                "videos": [{"name": child.name} for child in shown], "video_count": len(videos),
                "output_folder": str(self.output_directory(str(directory))) if directory.parent != directory else None}

    def configure_source_folder(self, path, revision):
        path = text(path, 32768).strip()
        source = str(self.source_directory(path, must_exist=True)) if path else ""
        with self.lock:
            workspace = self.read()
            workspace["state"]["session"]["source_folder"] = source
            self.save(workspace["state"], revision)
            return self.read()

    def import_source_folder(self, assignment_id, revision):
        with self.lock:
            workspace = self.read()
            if workspace["revision"] != revision:
                raise Conflict("This workspace changed in another window. Reload before importing videos.")
            state = workspace["state"]
            if not any(item["id"] == assignment_id for item in state["assignments"]):
                raise ReviewError("Create or select an assignment before loading source videos.")
            source = self.source_directory(workspace["source_folder"], must_exist=True)
            try:
                videos = sorted((child for child in source.iterdir() if child.is_file() and child.suffix.lower() in VIDEO_SUFFIXES), key=lambda child: child.name.casefold())
            except OSError as error:
                raise ReviewError("The source folder cannot be read. Check its permissions.") from error
            if not videos:
                raise ReviewError("No supported videos were found directly inside this source folder.")
            asset_paths = {asset["id"]: asset.get("source_path") for asset in workspace["assets"]}
            known = {asset_paths.get(item["asset_id"]) for item in state["submissions"] if item["assignment_id"] == assignment_id}
            exported = self.exported_paths()
            imported, skipped, errors = 0, 0, []
            for video in videos:
                if ".partial." in video.name:
                    continue
                source_path = str(video.resolve())
                if source_path in known or source_path in exported:
                    skipped += 1
                    continue
                try:
                    with video.open("rb") as stream:
                        asset = self.upload(stream, video.stat().st_size, video.name, "submission", source_path=source_path)
                except (ReviewError, OSError, subprocess.TimeoutExpired) as error:
                    logged = self.log_load_error(video.name, str(error), source_path=source_path)
                    errors.append(f"Failed to load {video.name}: {error}")
                    if logged.get("log_error") and logged["log_error"] not in errors:
                        errors.append(logged["log_error"])
                    continue
                state["submissions"].append({"id": identifier(), "assignment_id": assignment_id, "asset_id": asset["id"],
                                             "name": video.stem[:200], "status": "Unreviewed", "position": 0, "feedback": []})
                known.add(source_path)
                imported += 1
            if imported:
                self.save(state, revision)
            return {**self.read(), "imported": imported, "skipped": skipped, "errors": errors}

    def log_load_error(self, filename, reason, source_path=None, source_folder=None):
        """Keep the latest failure per file, using atomic replacement under the store lock."""
        folder = Path(source_path).parent if source_path else Path(source_folder) if source_folder else self.media
        destination = folder / ERROR_LOG
        temporary = None
        try:
            with self.lock:
                entries = json.loads(destination.read_text(encoding="utf-8")) if destination.exists() else {}
                if not isinstance(entries, dict):
                    raise ValueError("expected a JSON object")
                name = Path(filename).name
                entries[name] = {"timestamp": datetime.now(timezone.utc).isoformat(timespec="microseconds"),
                                 "message": f"Failed to load {name}", "reason": str(reason)}
                with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=folder, prefix=".errors-", suffix=".tmp", delete=False) as output:
                    temporary = Path(output.name)
                    json.dump(entries, output, ensure_ascii=False, indent=2)
                    output.write("\n")
                temporary.replace(destination)
            return {"error_log": str(destination)}
        except (OSError, ValueError) as error:
            message = f"Could not update {destination}: {error}"
            print(message, flush=True)
            return {"log_error": message}
        finally:
            if temporary:
                try:
                    temporary.unlink(missing_ok=True)
                except OSError:
                    pass

    def report_playback_error(self, asset_id, reason):
        asset = self.asset(asset_id)
        reason = text(reason, 2000)
        name = Path(asset["source_path"]).name if asset.get("source_path") else asset["name"]
        return self.log_load_error(name, reason, source_path=asset.get("source_path"),
                                   source_folder=asset.get("source_folder"))

    def pick_and_import_source_folder(self, assignment_id, revision, initial=""):
        from .folder_picker import pick_folder

        workspace = self.read()
        if workspace["revision"] != revision:
            raise Conflict("This workspace changed in another window. Reload before importing videos.")
        initial_path = (initial or workspace.get("source_folder") or "").strip()
        try:
            path = pick_folder(initial_path or None)
        except RuntimeError as error:
            raise ReviewError(str(error)) from error
        if not path:
            return {"cancelled": True}
        configured = self.configure_source_folder(path, revision)
        return {**self.import_source_folder(assignment_id, configured["revision"]), "cancelled": False}

    def import_reference(self, path):
        if not isinstance(path, str) or not path.strip():
            raise ReviewError("Choose a video file.")
        try:
            source = Path(path).expanduser().resolve()
        except OSError as error:
            raise ReviewError("The selected video is unavailable.") from error
        if path_in_deleted_files(path) or path_in_deleted_files(str(source)):
            raise ReviewError("Deleted files cannot be added to the teacher response library.")
        if not source.is_file():
            raise ReviewError("The selected video is unavailable.")
        if source.suffix.lower() not in VIDEO_SUFFIXES:
            raise ReviewError("Choose an MP4, MOV, WebM, M4V, MKV, or AVI video.")
        try:
            size = source.stat().st_size
        except OSError as error:
            raise ReviewError("The selected video is unavailable.") from error
        with source.open("rb") as stream:
            return self.upload(stream, size, source.name, "reference", source_path=str(source))

    def pick_and_import_reference(self, initial=""):
        from .folder_picker import pick_file

        initial_path = initial.strip() if isinstance(initial, str) else ""
        if path_in_deleted_files(initial_path):
            initial_path = ""
        try:
            path = pick_file(initial_path or None)
        except RuntimeError as error:
            raise ReviewError(str(error)) from error
        if not path:
            return {"cancelled": True}
        return {"cancelled": False, "asset": self.import_reference(path)}

    def delete_library_clip(self, entry_id, revision):
        if not isinstance(entry_id, str) or not entry_id:
            raise ReviewError("That library clip could not be found.")
        with self.lock:
            workspace = self.read()
            if workspace["revision"] != revision:
                raise Conflict("This workspace changed in another window. Reload before editing so saved work is not overwritten.")
            state = workspace["state"]
            entry = next((item for item in state["library"] if isinstance(item, dict) and item.get("id") == entry_id), None)
            if not entry or not isinstance(entry.get("asset_id"), str):
                raise ReviewError("That library clip could not be found.")
            asset_id = entry["asset_id"]
            if any(isinstance(item, dict) and item.get("asset_id") == asset_id for item in state["submissions"]):
                raise ReviewError("This video belongs to a student submission and was not moved.")
            removed_ids = {item["id"] for item in state["library"] if isinstance(item, dict) and item.get("asset_id") == asset_id and isinstance(item.get("id"), str)}
            state["library"] = [item for item in state["library"] if not (isinstance(item, dict) and item.get("asset_id") == asset_id)]
            self._detach_deleted_clip(state, asset_id, removed_ids)
            self.save(state, revision)
            try:
                for path in self._asset_media_files(asset_id):
                    self._move_to_deleted(path)
            except OSError as error:
                raise ReviewError("The clip was removed from the shelf, but its video could not be moved to deleted files.") from error
            with self.connection() as db:
                db.execute("DELETE FROM assets WHERE id=?", (asset_id,))
            return self.read()

    def _detach_deleted_clip(self, state, asset_id, library_ids):
        remaining = set()
        for submission in state["submissions"]:
            if not isinstance(submission, dict):
                continue
            kept = []
            for item in submission.get("feedback") or []:
                if not isinstance(item, dict):
                    continue
                clips = item.get("clips") if isinstance(item.get("clips"), list) else []
                # An older library version uses a different asset and keeps playing.
                item["clips"] = [clip for clip in clips if not isinstance(clip, dict) or clip.get("asset_id") != asset_id]
                note = item.get("note") if isinstance(item.get("note"), str) else ""
                if note.strip() or item["clips"]:
                    kept.append(item)
                    if isinstance(item.get("id"), str):
                        remaining.add(item["id"])
            submission["feedback"] = kept
            correction = submission.get("correction")
            if isinstance(correction, dict) and (correction.get("asset_id") == asset_id or correction.get("library_id") in library_ids):
                if correction.get("asset_id") != asset_id:
                    correction.pop("library_id", None)
                else:
                    submission.pop("correction", None)
        session = state.get("session")
        if isinstance(session, dict) and session.get("feedback_id") not in remaining:
            session["feedback_id"] = None

    def _asset_media_files(self, asset_id):
        if not isinstance(asset_id, str) or not re.fullmatch(r"[a-f0-9]{32}", asset_id):
            return []
        root = self.media.resolve()
        found = []
        try:
            children = list(self.media.iterdir())
        except OSError as error:
            raise ReviewError("The saved video could not be moved.") from error
        for child in children:
            if not (child.name.startswith(asset_id + ".") or child.name.startswith(asset_id + "-")):
                continue
            try:
                if child.is_file() and child.resolve().parent == root:
                    found.append(child)
            except OSError:
                continue
        return found

    def _move_to_deleted(self, path):
        self.deleted.mkdir(parents=True, exist_ok=True)
        name = Path(path.name).name
        if not name or name in (".", ".."):
            raise OSError("The saved video could not be moved.")
        destination = self.deleted / name
        if destination.exists():
            stem, suffix = Path(name).stem, Path(name).suffix
            index = 2
            while True:
                destination = self.deleted / f"{stem}-{index}{suffix}"
                if not destination.exists():
                    break
                index += 1
                if index > 10000:
                    raise OSError("The saved video could not be moved.")
        shutil.move(str(path), str(destination))
        if destination.resolve().parent != self.deleted.resolve():
            raise OSError("The saved video could not be moved.")
        return destination

    def export_path(self, filename):
        if not safe_export_name(filename):
            raise ReviewError("The exported file could not be found.")
        with self.connection() as db:
            row = db.execute("SELECT path FROM export_files WHERE filename=?", (filename,)).fetchone()
        path = Path(row[0]) if row else self.exports / filename
        try:
            available = path.is_file()
        except OSError:
            available = False
        if not available:
            raise ReviewError("The exported file is unavailable. Check that its output folder is still connected.")
        return path

    def asset(self, asset_id):
        with self.connection() as db:
            row = db.execute("SELECT metadata FROM assets WHERE id=?", (asset_id,)).fetchone()
        if not row:
            raise ReviewError("The video asset could not be found.")
        return json.loads(row[0])

    def media_path(self, asset_id, thumbnail=False, tracking=False):
        if tracking:
            if not isinstance(asset_id, str) or not re.fullmatch(r"[a-f0-9]{32}", asset_id):
                raise ReviewError("The tracking video is not ready.")
            self.asset(asset_id)
            name = f"{asset_id}-tracking-points.mp4" if tracking == "points" else f"{asset_id}-tracking.mp4"
            path = (self.media / name).resolve()
            if path.parent != self.media.resolve() or not path.is_file():
                raise ReviewError("The points video is not ready." if tracking == "points" else "The tracking video is not ready.")
            return path
        asset = self.asset(asset_id)
        name = asset.get("thumbnail") if thumbnail else asset["filename"]
        if not name:
            raise ReviewError("A thumbnail is unavailable.")
        path = (self.media / name).resolve()
        if path.parent != self.media.resolve() or not path.is_file():
            raise ReviewError("The saved video is unavailable.")
        return path

    def validate(self, state):
        if not isinstance(state, dict) or set(state) != {"assignments", "submissions", "library", "session"}:
            raise ReviewError("Workspace structure is invalid.")
        for collection in ("assignments", "submissions", "library"):
            if not isinstance(state[collection], list) or len(state[collection]) > 10000:
                raise ReviewError("Workspace collection is invalid.")
            ids = [item.get("id") for item in state[collection] if isinstance(item, dict)]
            if len(ids) != len(state[collection]) or len(set(ids)) != len(ids) or any(not isinstance(key, str) or not key or len(key) > 100 for key in ids):
                raise ReviewError("Workspace identifiers must be unique.")
        assets = {asset["id"]: asset for asset in self.read()["assets"]}
        assignment_ids = {item["id"] for item in state["assignments"]}
        for assignment in state["assignments"]:
            if not text(assignment.get("title", ""), 200).strip():
                raise ReviewError("An assignment needs a title.")
            text(assignment.get("instructions", ""))
            text(assignment.get("target", ""))
        for entry in state["library"]:
            if entry.get("asset_id") not in assets:
                raise ReviewError("A library clip references unavailable media.")
            if path_in_deleted_files(assets[entry["asset_id"]].get("source_path") or ""):
                raise ReviewError("Deleted files cannot be added to the teacher response library.")
            if not entry.get("inbox") and not text(entry.get("title", ""), 200).strip():
                raise ReviewError("A searchable library clip needs a title.")
            for key in ("title", "description", "category"):
                text(entry.get(key, ""))
            for key in ("tags", "aliases"):
                if not isinstance(entry.get(key, []), list) or len(entry.get(key, [])) > 100:
                    raise ReviewError("Clip tags are invalid.")
                for tag in entry.get(key, []):
                    text(tag, 200)
        library_ids = {entry["id"] for entry in state["library"]}
        for submission in state["submissions"]:
            if submission.get("assignment_id") not in assignment_ids or submission.get("asset_id") not in assets:
                raise ReviewError("A submission references an unavailable assignment or video.")
            text(submission.get("name", ""), 200)
            if submission.get("status") not in ("Unreviewed", "In progress", "Ready", "Exported"):
                raise ReviewError("Review status is invalid.")
            duration = assets[submission["asset_id"]]["duration"]
            if not finite(submission.get("position", 0), high=max(duration, 86400)):
                raise ReviewError("Playback position is invalid.")
            feedback = submission.get("feedback", [])
            if not isinstance(feedback, list) or len(feedback) > 1000:
                raise ReviewError("Feedback collection is invalid.")
            ids = set()
            for item in feedback:
                if not isinstance(item.get("id"), str) or item["id"] in ids:
                    raise ReviewError("Feedback identifiers are invalid.")
                ids.add(item["id"])
                if not finite(item.get("start")) or not finite(item.get("end")) or item["end"] < item["start"] or (duration and item["end"] > duration + .2):
                    raise ReviewError("Feedback range is outside the student video.")
                if item.get("purpose") not in PURPOSES or item.get("category") not in CATEGORIES:
                    raise ReviewError("Feedback category or purpose is invalid.")
                for key in ("note", "label", "private_note"):
                    text(item.get(key, ""))
                clips = item.get("clips", [])
                if not isinstance(clips, list):
                    raise ReviewError("Feedback attachments are invalid.")
                if len(clips) > 1:
                    raise ReviewError("A feedback section can contain only one clip.")
                for clip in clips:
                    if clip.get("asset_id") not in assets:
                        raise ReviewError("A correction recording is unavailable.")
                    text(clip.get("title", ""), 200)
                    if "overlay" in clip:
                        overlay = clip["overlay"]
                        if (not isinstance(overlay, dict) or set(overlay) != {"x", "y", "size"}
                                or not finite(overlay["x"], 0, 1) or not finite(overlay["y"], 0, 1)
                                or not finite(overlay["size"], .1, .8)):
                            raise ReviewError("Teacher video position or size is invalid.")
                if submission["status"] in ("Ready", "Exported") and not submission.get("cleaned_at"):
                    if not item.get("note", "").strip() and not clips:
                        raise ReviewError("Finish or remove empty feedback before marking this review ready.")
                    for clip in clips:
                        self.media_path(clip["asset_id"])
            correction = submission.get("correction")
            if correction is not None:
                allowed = {"asset_id", "title", "library_id", "note"}
                if not isinstance(correction, dict) or not set(correction) or set(correction) - allowed or "asset_id" not in correction:
                    raise ReviewError("A correction recording is invalid.")
                if correction.get("asset_id") not in assets:
                    raise ReviewError("A correction recording is unavailable.")
                text(correction.get("title", ""), 200)
                if "note" in correction:
                    text(correction["note"])
                if "library_id" in correction and (not isinstance(correction.get("library_id"), str) or correction["library_id"] not in library_ids):
                    raise ReviewError("A correction recording is unavailable.")
            if submission["status"] in ("Ready", "Exported") and not submission.get("cleaned_at"):
                self.media_path(submission["asset_id"])
                if isinstance(correction, dict):
                    self.media_path(correction["asset_id"])
        if not isinstance(state["session"], dict):
            raise ReviewError("Session preferences are invalid.")
        if not finite(state["session"].get("scale", 1), .8, 2):
            raise ReviewError("Display scale is invalid.")
        if not finite(state["session"].get("countdown", 3), 0, 10):
            raise ReviewError("Recording countdown is invalid.")
        source_folder = state["session"].get("source_folder", "")
        if not isinstance(source_folder, str):
            raise ReviewError("The source folder preference is invalid.")
        if source_folder:
            self.source_directory(source_folder)

    def save(self, state, revision):
        with self.lock:
            previous = {item["id"]: item for item in self.read()["state"]["submissions"]}
            for item in state.get("submissions", []):
                old = previous.get(item.get("id"), {})
                if item.get("cleaned_at") != old.get("cleaned_at"):
                    raise ReviewError("Use Clean up to remove working media.")
                if old.get("cleaned_at"):
                    mutable = {"position", "evaluated_export_count"}
                    if {k: v for k, v in item.items() if k not in mutable} != {k: v for k, v in old.items() if k not in mutable}:
                        raise ReviewError("Cleaned reviews keep read-only timestamps and subtitles.")
            normalize_state(state)
            self.validate(state)
            with self.connection() as db:
                current = db.execute("SELECT revision FROM workspace WHERE id=1").fetchone()[0]
                if current != revision:
                    raise Conflict("This workspace changed in another window. Reload before editing so saved work is not overwritten.")
                db.execute("UPDATE workspace SET state=?, revision=? WHERE id=1", (json.dumps(state, ensure_ascii=False), current + 1))
        return current + 1

    def command(self, arguments, timeout=180):
        return subprocess.run(arguments, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout, creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)

    def probe(self, path):
        if not self.ffprobe:
            return {"duration": 0, "codec": "", "width": 0, "height": 0}
        result = self.command([self.ffprobe, "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)], 30)
        if result.returncode:
            raise ReviewError("This file is not a readable video. Its source has been preserved.")
        info = json.loads(result.stdout)
        streams = [stream for stream in info.get("streams", []) if stream.get("codec_type") == "video"]
        if not streams:
            raise ReviewError("This file has no video track.")
        stream = streams[0]
        duration = float(info.get("format", {}).get("duration", 0) or 0)
        return {"duration": duration, "codec": stream.get("codec_name", ""), "width": stream.get("width", 0), "height": stream.get("height", 0),
                "has_audio": any(stream.get("codec_type") == "audio" for stream in info.get("streams", []))}

    def encode(self, source, destination, start=None, end=None, copy_video=False):
        if not self.ffmpeg:
            raise ReviewError("FFmpeg is needed for trimming or converting this video. Install it and restart the app.")
        args = [self.ffmpeg, "-nostdin", "-v", "error", "-y"]
        if start is not None:
            args += ["-ss", str(start)]
        args += ["-i", str(source)]
        if end is not None:
            args += ["-t", str(end - (start or 0))]
        # ASL playback copies need only video. Do not decode any audio tracks.
        args += ["-map", "0:v:0", "-an"]
        if copy_video:
            args += ["-c:v", "copy"]
        else:
            args += ["-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2"]
        args += ["-movflags", "+faststart", "-threads", "2", str(destination)]
        result = self.command(args, 600)
        if result.returncode:
            detail = result.stderr.decode(errors="replace").strip()[-2000:]
            raise ReviewError("Video conversion failed. The original recording is retained." + (f" {detail}" if detail else ""))

    def register(self, path, name, kind="submission", attribution=None, parent=None, source_folder=None, source_path=None):
        info = self.probe(path)
        asset_id = path.stem
        original = path.name
        warning = None
        compatible_video = path.suffix.lower() == ".mp4" and info["codec"] == "h264"
        if self.ffmpeg and (not compatible_video or info.get("has_audio")):
            converted = self.media / f"{asset_id}-play.mp4"
            self.encode(path, converted, copy_video=compatible_video)
            path = converted
            info = self.probe(path)
        elif not self.ffmpeg and path.suffix.lower() == ".mov":
            warning = "MOV playback depends on its codec. Install FFmpeg to convert unsupported videos."
        thumbnail = None
        if self.ffmpeg:
            image = self.media / f"{asset_id}.jpg"
            result = self.command([self.ffmpeg, "-nostdin", "-v", "error", "-y", "-ss", str(min(1, info["duration"] / 3)), "-i", str(path), "-frames:v", "1", "-vf", "scale=360:-1", str(image)], 30)
            if result.returncode == 0 and image.is_file():
                thumbnail = image.name
        metadata = {"id": asset_id, "filename": path.name, "original": original, "name": name, "kind": kind, **info, "thumbnail": thumbnail, "created_at": stamp(), "parent_id": parent, "attribution": attribution or {}, "warning": warning}
        if source_folder:
            metadata["source_folder"] = source_folder
        if source_path:
            metadata["source_path"] = source_path
        with self.connection() as db:
            db.execute("INSERT INTO assets VALUES (?, ?)", (asset_id, json.dumps(metadata)))
        return metadata

    def upload(self, stream, length, filename, kind, source_path=None):
        try:
            return self._upload(stream, length, filename, kind, source_path)
        except (ReviewError, OSError, subprocess.TimeoutExpired) as error:
            # Folder imports also catch errors opening the source, and log there.
            if not source_path:
                folder = self.read()["source_folder"] if kind == "submission" else None
                logged = self.log_load_error(filename, str(error), source_folder=folder)
                if logged.get("log_error"):
                    raise ReviewError(f"{error} {logged['log_error']}") from error
            raise

    def _upload(self, stream, length, filename, kind, source_path=None):
        suffix = Path(filename).suffix.lower()
        if suffix not in VIDEO_SUFFIXES:
            raise ReviewError("Choose an MP4, MOV, WebM, M4V, MKV, or AVI video.")
        if kind == "reference" and path_in_deleted_files(source_path or ""):
            raise ReviewError("Deleted files cannot be added to the teacher response library.")
        if not 0 < length <= 1024 * 1024 * 1024:
            raise ReviewError("Choose a video smaller than 1 GB.")
        path = self.media / f"{identifier()}{suffix}"
        with path.open("xb") as output:
            remaining = length
            while remaining:
                block = stream.read(min(1024 * 1024, remaining))
                if not block:
                    raise ReviewError("Video upload was interrupted. Retry with the original file.")
                output.write(block)
                remaining -= len(block)
        source_folder = self.read()["source_folder"] if kind == "submission" else None
        return self.register(path, Path(filename).name[:200], kind, source_folder=source_folder, source_path=source_path)

    def start_tracking(self, asset_id):
        if not isinstance(asset_id, str) or not re.fullmatch(r"[a-f0-9]{32}", asset_id):
            raise ReviewError("Choose a student video before tracking.")
        if not tracking_installed():
            raise ReviewError("Finger and mouth tracking needs MediaPipe and OpenCV. From the project folder run: pip install -r requirements.txt")
        asset = self.asset(asset_id)
        if (asset.get("duration") or 0) > 15 * 60:
            raise ReviewError("Tracking covers videos up to 15 minutes.")
        return self.tracking_jobs.start(self, asset_id)

    def tracking_status(self, asset_id):
        if not isinstance(asset_id, str) or not re.fullmatch(r"[a-f0-9]{32}", asset_id):
            raise ReviewError("The tracking video is not ready.")
        return self.tracking_jobs.status(self, asset_id)

    def trim(self, asset_id, start, end):
        asset = self.asset(asset_id)
        if not finite(start) or not finite(end) or end <= start or end > asset["duration"] + .1:
            raise ReviewError("Choose a valid start and end within the recording.")
        destination = self.media / f"{identifier()}.mp4"
        self.encode(self.media_path(asset_id), destination, start, end)
        return self.register(destination, asset["name"], "correction", asset["attribution"], asset_id)

    def seed_demos(self):
        manifest = ROOT / "student-assignments" / "manifest.json"
        if not manifest.is_file():
            return
        entries = json.loads(manifest.read_text(encoding="utf-8"))
        if isinstance(entries, dict):
            entries = entries.get("videos", [])
        workspace = self.read()
        state = workspace["state"]
        assignment = next((item for item in state["assignments"] if item.get("demo")), None)
        known = {asset.get("attribution", {}).get("demo_filename"): asset for asset in workspace["assets"]}
        changed = False
        instructions = "Practice reviewing these demo videos as student assignments. Watch each submission and add your own teacher feedback."
        if assignment and assignment.get("instructions") == "Public practice and instructional examples for trying the manual review workflow. These are not your students' submissions.":
            assignment["instructions"] = instructions
            changed = True
        for entry in entries:
            name = entry.get("filename", "")
            source = (ROOT / "student-assignments" / name).resolve()
            if source.parent != (ROOT / "student-assignments").resolve():
                continue
            asset = known.get(name)
            if not asset:
                if not source.is_file():
                    continue
                destination = self.media / f"{identifier()}{source.suffix}"
                shutil.copyfile(source, destination)
                attribution = {**entry, "demo_filename": name}
                asset = self.register(destination, entry.get("title", name), "reference" if entry.get("role") == "reference" else "submission", attribution)
                known[name] = asset
            if entry.get("role") == "reference":
                if not any(item["asset_id"] == asset["id"] for item in state["library"]):
                    state["library"].append({"id": identifier(), "asset_id": asset["id"], "title": entry.get("title", source.stem)[:200], "description": entry.get("description", "Public instructional example"), "tags": entry.get("tags", []), "aliases": [], "category": "General feedback", "favorite": False, "archived": False, "inbox": False, "version": 1, "used_at": 0, "demo": True})
                    changed = True
            else:
                # Older demo loaders also put student practice videos on the teacher shelf.
                # Remove only those seeded entries; retained media keeps feedback playable.
                library = [item for item in state["library"] if not (item.get("demo") and item["asset_id"] == asset["id"])]
                if len(library) != len(state["library"]):
                    state["library"] = library
                    changed = True
                if not any(item["asset_id"] == asset["id"] for item in state["submissions"]):
                    if not assignment:
                        assignment = {"id": identifier(), "title": "ASL practice · demo collection", "instructions": instructions, "target": "", "demo": True}
                        state["assignments"].append(assignment)
                    state["submissions"].append({"id": identifier(), "assignment_id": assignment["id"], "asset_id": asset["id"], "name": "Demo · " + entry.get("title", source.stem)[:180], "status": "Unreviewed", "position": 0, "feedback": [], "demo": True})
                    changed = True
        if changed:
            self.save(state, workspace["revision"])

    def _prepare_export(self, submission_id, format="video"):
        if format not in ("video", "zip"):
            raise ReviewError("Unknown export format.")
        if format == "video" and (not self.ffmpeg or not self.ffprobe):
            raise ReviewError("FFmpeg and FFprobe are needed to export a combined video. Install them and restart the app.")
        with self.lock:
            workspace = self.read()
            state = workspace["state"]
            submission = next((item for item in state["submissions"] if item["id"] == submission_id), None)
            if not submission:
                raise ReviewError("Submission not found.")
            if submission.get("cleaned_at"):
                raise ReviewError("Working media was cleaned up. Use the saved evaluated video.")
            completed = [item for item in submission["feedback"] if item.get("note", "").strip() or item.get("clips")]
            correction = submission.get("correction") or {}
            has_correction = isinstance(correction, dict) and bool(correction.get("asset_id"))
            if not completed and not has_correction:
                raise ReviewError("Add a correction clip or written note before exporting feedback.")
            normalize_state(state)
            self.validate(state)
            assignment = next(item for item in state["assignments"] if item["id"] == submission["assignment_id"])
            snapshot = {"student": submission["name"], "assignment": assignment["title"], "original": "media/" + self.media_path(submission["asset_id"]).name, "feedback": []}
            media_files = []
            selected = {submission["asset_id"]}
            durations = {asset["id"]: asset["duration"] for asset in workspace["assets"]}
            for item in sorted(completed, key=lambda item: item["start"]):
                public = {key: item.get(key, "") for key in ("start", "end", "purpose", "category", "label", "note")}
                public["clips"] = []
                for clip in sole_clips(item.get("clips")):
                    selected.add(clip["asset_id"])
                    public["clips"].append({"title": clip.get("title", "Signed feedback"), "url": "media/" + self.media_path(clip["asset_id"]).name, "duration": durations[clip["asset_id"]]})
                    if "overlay" in clip:
                        public["clips"][-1]["overlay"] = copy.deepcopy(clip["overlay"])
                snapshot["feedback"].append(public)
            for asset_id in selected:
                path = self.media_path(asset_id)
                media_files.append((str(path), "media/" + path.name))
            template = (ROOT / "web" / "student.html").read_text(encoding="utf-8")
            document = template.replace("__FEEDBACK_DATA__", json.dumps(snapshot, ensure_ascii=False).replace("<", "\\u003c").replace("&", "\\u0026"))
            extension = "mp4" if format == "video" else "zip"
            asset = self.asset(submission["asset_id"])
            folder = self.export_directory(asset, workspace["source_folder"])
            if format == "video":
                folder = folder / EVALUATED_FOLDER
                filename = video_export_filename(asset)
                count = completed_export_count(submission) + 1
                if count > 9999:
                    raise ReviewError("Could not choose an export file name.")
            else:
                count = completed_export_count(submission)
                filename = ""
                while True:
                    count += 1
                    if count > 9999:
                        raise ReviewError("Could not choose an export file name.")
                    filename = export_filename(submission["name"], count, extension)
                    if not (folder / filename).exists():
                        break
        try:
            folder.mkdir(parents=True, exist_ok=True)
        except OSError as error:
            raise ReviewError(f"Could not save the export in {folder}. Check that the folder is connected and writable.") from error
        destination = (folder / filename).resolve()
        return {"submission_id": submission_id, "format": format, "filename": filename, "saved_directory": str(destination.parent),
                "saved_path": str(destination), "export_count": count, "export_id": identifier(), "submission": copy.deepcopy(submission),
                "document": document, "media_files": media_files, "feedback_key": feedback_key(submission["feedback"]),
                "mark_exported": len(completed) == len(submission["feedback"]), "label": submission["name"][:80],
                "cleanup_key": cleanup_key(submission, state["library"])}

    def _execute_export(self, job):
        destination = Path(job["saved_path"])
        partial = destination.with_name(destination.stem + ".partial" + destination.suffix)
        displaced = None
        try:
            partial.unlink(missing_ok=True)
            if job["format"] == "video":
                from .video_export import render_video
                render_video(self, job["submission"], partial)
            else:
                with zipfile.ZipFile(partial, "x", zipfile.ZIP_STORED) as package:
                    package.writestr("index.html", job["document"])
                    package.writestr("README.txt", "Extract this entire ZIP, then open index.html in a modern browser. Keep the media folder beside it.\n")
                    for source, arcname in job["media_files"]:
                        package.write(source, arcname)
            displaced = displace_existing_export(destination)
            if displaced:
                job["renamed_path"] = str(displaced.resolve())
            partial.replace(destination)
        except OSError as error:
            partial.unlink(missing_ok=True)
            restore_displaced_export(displaced, destination)
            raise ReviewError(f"Could not save the export in {destination.parent}. Check that the folder is connected and writable.") from error
        except Exception:
            partial.unlink(missing_ok=True)
            restore_displaced_export(displaced, destination)
            raise
        try:
            return self._commit_export(job)
        except Exception:
            if not destination.exists():
                restore_displaced_export(displaced, destination)
            raise

    def _commit_export(self, job):
        destination = Path(job["saved_path"])
        with self.lock:
            workspace = self.read()
            state = workspace["state"]
            submission = next((item for item in state["submissions"] if item["id"] == job["submission_id"]), None)
            last_export = {"id": job["export_id"], "time": stamp(), "filename": job["filename"], "path": job["saved_path"]}
            export_count = job.get("export_count")
            if not isinstance(export_count, int) or isinstance(export_count, bool):
                counted = re.search(r"\[(\d{1,4})\]", job["filename"])
                export_count = int(counted.group(1)) if counted else 0
            status_value = None
            if submission:
                normalize_state(state)
                if feedback_key(submission.get("feedback", [])) == job["feedback_key"]:
                    submission["status"] = "Exported" if job["mark_exported"] else "In progress"
                submission["last_export"] = last_export
                submission["export_count"] = export_count
                status_value = submission["status"]
                try:
                    revision = self.save(state, workspace["revision"])
                except Exception:
                    destination.unlink(missing_ok=True)
                    raise
            else:
                revision = workspace["revision"]
            with self.connection() as db:
                renamed = job.get("renamed_path") or ""
                if renamed:
                    try:
                        db.execute("UPDATE export_files SET filename=?, path=? WHERE path=?", (Path(renamed).name, renamed, job["saved_path"]))
                    except sqlite3.IntegrityError:
                        pass
                db.execute("INSERT OR REPLACE INTO export_files VALUES (?, ?)", (job["filename"], job["saved_path"]))
                if renamed:
                    db.execute("UPDATE cleanup_exports SET path=? WHERE path=?", (renamed, job["saved_path"]))
                if job["format"] == "video" and job.get("cleanup_key"):
                    db.execute("INSERT OR REPLACE INTO cleanup_exports VALUES (?, ?, ?)",
                               (job["submission_id"], job["saved_path"], job["cleanup_key"]))
        return {"url": f"/exports/{job['filename']}", "filename": job["filename"], "revision": revision, "state": state,
                "saved_directory": job["saved_directory"], "saved_path": job["saved_path"], "submission_id": job["submission_id"],
                "last_export": last_export, "submission_status": status_value, "export_count": export_count}

    def export(self, submission_id, format="video"):
        return self._execute_export(self._prepare_export(submission_id, format))

    def start_export(self, submission_id, format="video"):
        if format not in ("video", "zip"):
            raise ReviewError("Unknown export format.")
        with self.export_jobs.lock:
            active = self.export_jobs.jobs.get(submission_id)
            if active and active.get("status") == "running":
                return self.export_jobs.view(active)
        return self.export_jobs.enqueue(self, self._prepare_export(submission_id, format))

    def export_status(self, submission_id):
        if not isinstance(submission_id, str) or not re.fullmatch(r"[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}", submission_id):
            raise ReviewError("Submission not found.")
        status = self.export_jobs.status(submission_id)
        if status["status"] == "idle":
            workspace = self.read()
            if not any(item["id"] == submission_id for item in workspace["state"]["submissions"]):
                raise ReviewError("Submission not found.")
        return status

    def preview(self, submission_id):
        workspace = self.read()
        state = workspace["state"]
        submission = next((item for item in state["submissions"] if item["id"] == submission_id), None)
        if not submission:
            raise ReviewError("Submission not found.")
        assignment = next(item for item in state["assignments"] if item["id"] == submission["assignment_id"])
        snapshot = {"student": submission["name"], "assignment": assignment["title"], "original": "/media/" + submission["asset_id"], "feedback": []}
        for item in sorted(submission["feedback"], key=lambda item: item["start"]):
            public = {key: item.get(key, "") for key in ("start", "end", "purpose", "category", "label", "note")}
            public["id"] = item["id"]
            public["clips"] = [{"id": clip.get("id", str(index)), "title": clip.get("title", "Signed feedback"), "url": "/media/" + clip["asset_id"], "duration": next(asset["duration"] for asset in workspace["assets"] if asset["id"] == clip["asset_id"]), **({"overlay": copy.deepcopy(clip["overlay"])} if "overlay" in clip else {})} for index, clip in enumerate(sole_clips(item.get("clips")))]
            snapshot["feedback"].append(public)
        template = (ROOT / "web" / "student.html").read_text(encoding="utf-8")
        return template.replace("__FEEDBACK_DATA__", json.dumps(snapshot, ensure_ascii=False).replace("<", "\\u003c").replace("&", "\\u0026"))
