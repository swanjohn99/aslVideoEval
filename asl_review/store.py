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
import sys
import tempfile
import threading
import time
import unicodedata
import uuid
import zipfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from .folder_picker import DATA_FOLDER_ERROR, path_in_data_directory, path_in_deleted_files
from .tracking import TrackingJobs, tracking_installed

ROOT = Path(__file__).resolve().parents[1]
CATEGORIES = ["General feedback", "Handshape", "Orientation", "Location", "Movement", "Facial marker", "Grammar", "Use of space", "Sentence meaning", "Fluency"]
PURPOSES = ["Correction", "Practice suggestion", "Question", "Strength"]
VIDEO_SUFFIXES = {".mp4", ".mov", ".webm", ".m4v", ".mkv", ".avi"}
VIEW_SESSION_KEYS = ("source_folder", "assignment_id", "submission_id", "feedback_id", "marked_in", "marked_out")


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


def path_in_evaluated_directory(path):
    return any(part.casefold() == EVALUATED_FOLDER for part in Path(path).parts)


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
        self.library_media = self.directory / "library" / "media"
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
            initial = {"assignments": [], "submissions": [], "library": [], "session": {"scale": 1, "countdown": 3, "submission_id": None, "assignment_id": None, "feedback_id": None, "gamepad": {}, "shortcuts": {}}}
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

    def read(self, source_folder=None):
        with self.lock, self.connection() as db:
            revision, document = db.execute("SELECT revision, state FROM workspace WHERE id=1").fetchone()
            state = json.loads(document)
            assets = [json.loads(row[0]) for row in db.execute("SELECT metadata FROM assets")]
        source_folder = state["session"].get("source_folder", "") if source_folder is None else source_folder
        asset_map = {asset["id"]: asset for asset in assets}
        for asset in assets:
            if asset.get("source_path") and asset.get("kind") == "submission":
                asset["source_missing"] = not Path(asset["source_path"]).is_file()
        evaluated_files = {}
        for submission in state["submissions"]:
            asset = asset_map.get(submission["asset_id"])
            submission["evaluated_export_count"] = self.evaluated_export_count(asset, source_folder, evaluated_files) if asset else 0
            submission["evaluated_uploaded"] = bool(asset and self.evaluated_export_count(asset, source_folder, evaluated_files, uploaded_only=True))
        output_folder = self.output_directory(source_folder)
        return {"revision": revision, "state": state, "assets": assets, "not_submitted": self.not_submitted_students(source_folder), "capabilities": {"ffmpeg": bool(self.ffmpeg), "ffprobe": bool(self.ffprobe), "tracking": tracking_installed()}, "categories": CATEGORIES, "purposes": PURPOSES, "source_folder": source_folder, "output_folder": str(output_folder)}

    def not_submitted_students(self, source_folder):
        """Read the downloader's optional roster without creating review records."""
        if source_folder and path_in_evaluated_directory(Path(source_folder)):
            return []
        directory = Path(source_folder) / "data" if source_folder else self.directory
        try:
            log = json.loads((directory / "student_submission_log.json").read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            # A missing, incomplete, or invalid external log must not block reviews.
            return []
        if not isinstance(log, dict):
            return []
        # Embedded/LTI videos can arrive after the downloader wrote its roster.
        # A local video takes precedence over that stale no-attachments flag.
        submitted_ids = set()
        submitted_names = set()
        try:
            source = Path(source_folder) if source_folder else directory
            for video in source.iterdir():
                if not video.is_file() or video.suffix.lower() not in VIDEO_SUFFIXES or ".partial." in video.name:
                    continue
                match = re.fullmatch(r".+?_(\d+)_.+", video.stem)
                if match:
                    submitted_ids.add(match.group(1))
                else:
                    submitted_names.add(video.stem.strip().casefold())
        except OSError:
            pass
        students = []
        seen = set()
        for key, entry in log.items():
            if not isinstance(entry, dict) or entry.get("hasAttachments") is not False:
                continue
            if entry.get("downloaded") is True:
                continue
            name = entry.get("studentName")
            if not isinstance(name, str) or not name.strip():
                continue
            student_id = str(entry.get("studentId") or key)
            if student_id in submitted_ids or name.strip().casefold() in submitted_names:
                continue
            if student_id in seen:
                continue
            seen.add(student_id)
            students.append({"id": student_id, "name": name.strip(), "status": "Not Submitted"})
        return students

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

    def source_data_directory(self, source_folder):
        source = self.source_directory(str(source_folder), must_exist=True)
        if path_in_evaluated_directory(source):
            # Evaluated folders are for playback. Keep any app-owned cache or
            # error log in the shared workspace instead of creating data there.
            return self.directory
        directory = source / "data"
        if directory.resolve().parent != source.resolve():
            raise ReviewError("The source folder's data directory must stay inside that source folder.")
        directory.mkdir(exist_ok=True)
        return directory.resolve()

    def asset_media_directory(self, asset_id):
        # This is the directory for app-owned derivatives, not necessarily the
        # student's playable video. direct_source assets play source_path instead.
        # Missing media_directory identifies legacy assets in the shared media root.
        asset = self.asset(asset_id)
        return Path(asset.get("media_directory") or self.media).resolve()

    def upload_media_directory(self, kind, source_path=None, source_folder=None):
        if kind == "reference":
            directory = self.library_media
        else:
            workspace = self.read()
            local_folder = source_folder is not None
            source_folder = workspace["source_folder"] if source_folder is None else source_folder
            if kind == "submission" and source_path:
                source_folder = str(Path(source_path).parent)
            elif kind == "correction" and not local_folder:
                selected = next((item for item in workspace["state"]["submissions"]
                                 if item["id"] == workspace["state"]["session"].get("submission_id")), None)
                if selected:
                    asset = self.asset(selected["asset_id"])
                    source_folder = str(Path(asset["source_path"]).parent) if asset.get("source_path") else asset.get("source_folder") or source_folder
            directory = self.source_data_directory(source_folder) / "media" if source_folder else self.media
        directory.mkdir(parents=True, exist_ok=True)
        return directory.resolve()

    def asset_temp_directory(self, asset_id):
        asset = self.asset(asset_id)
        folder = str(Path(asset["source_path"]).parent) if asset.get("source_path") else asset.get("source_folder")
        directory = (self.source_data_directory(folder) if folder else self.asset_media_directory(asset_id).parent) / "temp"
        directory.mkdir(parents=True, exist_ok=True)
        return directory

    def _relocate_asset(self, asset_id, destination):
        """Move an asset and its derivatives, restoring them if the move fails."""
        asset = self.asset(asset_id)
        source = self.asset_media_directory(asset_id)
        destination = Path(destination).resolve()
        if source == destination:
            return
        destination.mkdir(parents=True, exist_ok=True)
        files = self._asset_media_files(asset_id)
        moved = []
        try:
            for path in files:
                target = destination / path.name
                if target.exists():
                    raise ReviewError("A working-media file already exists at the new location.")
                shutil.move(str(path), str(target))
                moved.append((path, target))
            asset["media_directory"] = str(destination)
            with self.connection() as db:
                db.execute("UPDATE assets SET metadata=? WHERE id=?", (json.dumps(asset), asset_id))
        except Exception:
            for original, target in reversed(moved):
                shutil.move(str(target), str(original))
            raise

    def migrate_source_media(self, source_folder):
        """Move legacy app-local working files when their source folder is opened."""
        if not source_folder or path_in_evaluated_directory(Path(source_folder).resolve()):
            return True
        with self.lock, self.export_jobs.lock, self.tracking_jobs.lock:
            if (any(job.get("status") == "running" for job in self.export_jobs.jobs.values())
                    or any(job.get("status") == "running" for job in self.tracking_jobs.jobs.values())):
                return False
            workspace = self.read()
            source = self.source_directory(source_folder, must_exist=True)
            asset_map = {asset["id"]: asset for asset in workspace["assets"]}
            wanted = set()
            for item in workspace["state"]["submissions"]:
                asset = asset_map.get(item["asset_id"], {})
                owner = Path(asset["source_path"]).parent if asset.get("source_path") else Path(asset["source_folder"]) if asset.get("source_folder") else None
                if owner is None or owner.resolve() != source or item.get("cleaned_at"):
                    continue
                wanted.add(item["asset_id"])
                wanted.update(clip["asset_id"] for section in item.get("feedback", []) for clip in section.get("clips", []))
                if item.get("correction"):
                    wanted.add(item["correction"]["asset_id"])
            pending = list(wanted)
            while pending:
                parent = asset_map.get(pending.pop(), {}).get("parent_id")
                if parent and parent not in wanted:
                    wanted.add(parent)
                    pending.append(parent)
            library_assets = {entry["asset_id"] for entry in workspace["state"]["library"]}
            for key in library_assets:
                if key in asset_map and not asset_map[key].get("media_directory"):
                    self._relocate_asset(key, self.library_media)
            for key in wanted:
                asset = asset_map.get(key)
                if not asset or key in library_assets or self.asset_media_directory(key) != self.media.resolve():
                    continue
                destination = self.library_media if key in library_assets else self.source_data_directory(source) / "media"
                self._relocate_asset(key, destination)
            old_log = source / ERROR_LOG
            new_log = self.source_data_directory(source) / ERROR_LOG
            if old_log.is_file() and not new_log.exists():
                old_log.rename(new_log)
            self.write_source_records(workspace["state"])
            return True

    def write_source_records(self, state):
        """Keep lightweight feedback records alongside each source's working files."""
        # SQLite remains the authoritative shared index. These atomic JSON records
        # keep readable feedback with each class folder; they are not an automatic
        # database restore mechanism. A disconnected folder must not roll back an
        # otherwise successful SQLite save.
        workspace_assets = self.read()["assets"]
        asset_map = {asset["id"]: asset for asset in workspace_assets}
        groups = {}
        for item in state["submissions"]:
            asset = asset_map.get(item["asset_id"], {})
            folder = str(Path(asset["source_path"]).parent) if asset.get("source_path") else asset.get("source_folder")
            if folder and not path_in_evaluated_directory(Path(folder).resolve()):
                groups.setdefault(folder, []).append(item)
        for folder, submissions in groups.items():
            temporary = None
            try:
                data = self.source_data_directory(folder)
                assignment_ids = {item["assignment_id"] for item in submissions}
                asset_ids = {item["asset_id"] for item in submissions}
                asset_ids.update(clip["asset_id"] for item in submissions for section in item.get("feedback", []) for clip in section.get("clips", []))
                asset_ids.update(item["correction"]["asset_id"] for item in submissions if item.get("correction"))
                record = {"assignments": [item for item in state["assignments"] if item["id"] in assignment_ids],
                          "submissions": submissions, "assets": [asset_map[key] for key in asset_ids if key in asset_map]}
                with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=data, prefix=".review-", suffix=".tmp", delete=False) as output:
                    temporary = Path(output.name)
                    json.dump(record, output, ensure_ascii=False, indent=2)
                temporary.replace(data / "review.json")
            except (OSError, ReviewError) as error:
                print(f"Could not save source-folder records in {folder}: {error}", flush=True)
            finally:
                if temporary:
                    try:
                        temporary.unlink(missing_ok=True)
                    except OSError:
                        pass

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

    def evaluated_export_count(self, asset, source_folder="", files=None, uploaded_only=False):
        """Derive the export indicator from evaluated videos currently on disk."""
        files = {} if files is None else files
        try:
            folder = self.export_directory(asset, source_folder) / EVALUATED_FOLDER
            if folder not in files:
                files[folder] = [path.name for path in folder.iterdir() if path.is_file()]
            stem = Path(video_export_filename(asset)).stem
            pattern = re.compile(re.escape(stem) + r"(?: \([1-9]\d*\))?(?:_uploaded)?\.mp4", re.IGNORECASE)
            return sum(bool(pattern.fullmatch(name)) and (not uploaded_only or Path(name).stem.lower().endswith("_uploaded"))
                       for name in files[folder])
        except (OSError, ReviewError):
            return 0

    def source_video_directory(self, path, allow_root=False):
        directory = self.source_directory(path, must_exist=True, allow_root=allow_root)
        if path_in_data_directory(path) or path_in_data_directory(str(directory)):
            raise ReviewError(DATA_FOLDER_ERROR)
        return directory

    def open_source_folder(self, path):
        directory = self.source_video_directory(path)
        try:
            if sys.platform == "win32":
                os.startfile(str(directory))
            elif sys.platform == "darwin":
                subprocess.Popen(["open", str(directory)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            else:
                subprocess.Popen(["xdg-open", str(directory)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except OSError as error:
            raise ReviewError("Could not open this folder in the file manager.") from error
        return {"opened": True}

    def browse_folders(self, path=""):
        if not path:
            configured = self.read()["source_folder"]
            path = str(ROOT)
            try:
                if configured and Path(configured).is_dir():
                    path = configured
            except OSError:
                pass
        directory = self.source_video_directory(path, allow_root=True)
        try:
            folders, videos = [], []
            for child in directory.iterdir():
                try:
                    if child.is_dir():
                        if not path_in_data_directory(str(child)):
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
        source = str(self.source_video_directory(path)) if path else ""
        with self.lock:
            workspace = self.read()
            workspace["state"]["session"]["source_folder"] = source
            self.save(workspace["state"], revision)
            migrated = self.migrate_source_media(source)
            return {**self.read(), "storage_migration_deferred": migrated is False}

    def import_source_folder(self, assignment_id, revision, source_folder=None):
        with self.lock:
            workspace = self.read()
            if workspace["revision"] != revision:
                raise Conflict("This workspace changed in another window. Reload before importing videos.")
            state = workspace["state"]
            if not any(item["id"] == assignment_id for item in state["assignments"]):
                raise ReviewError("Create or select an assignment before loading source videos.")
            source = self.source_video_directory(workspace["source_folder"] if source_folder is None else source_folder)
            try:
                videos = sorted((child for child in source.iterdir() if child.is_file() and child.suffix.lower() in VIDEO_SUFFIXES), key=lambda child: child.name.casefold())
            except OSError as error:
                raise ReviewError("The source folder cannot be read. Check its permissions.") from error
            if not videos and not self.not_submitted_students(str(source)):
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
                    asset = self.import_student_source(video)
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

    def folder_view(self, path, assignment_id=None, revision=None):
        """Open a window's folder without changing shared navigation settings."""
        source = self.source_video_directory(path)
        if path_in_evaluated_directory(source):
            workspace = self.read()
            assignment_id = hashlib.sha256(str(source).encode()).hexdigest()[:32]
            assets, submissions = [], []
            try:
                for child in sorted(source.iterdir(), key=lambda entry: entry.name.casefold()):
                    if not child.is_file() or child.suffix.lower() not in VIDEO_SUFFIXES or ".partial." in child.name:
                        continue
                    resolved = self.evaluated_media_path(str(child))
                    info = resolved.stat()
                    if not info.st_size:
                        continue
                    asset_id = hashlib.sha256(str(resolved).encode()).hexdigest()[:32]
                    assets.append({"id": asset_id, "name": child.name, "source_path": str(resolved),
                                   "source_folder": str(source), "duration": 0, "kind": "submission",
                                   "evaluated_version": f"{info.st_mtime_ns}-{info.st_size}"})
                    submissions.append({"id": asset_id, "asset_id": asset_id, "assignment_id": assignment_id,
                                        "name": child.stem, "status": "Exported", "position": 0, "feedback": [],
                                        "evaluated_uploaded": child.stem.lower().endswith("_uploaded")})
            except OSError as error:
                raise ReviewError("The evaluated folder is unavailable. Check that it is connected.") from error
            workspace["state"]["assignments"] = [{"id": assignment_id, "title": "Evaluated videos"}]
            workspace["state"]["submissions"] = submissions
            workspace["assets"] = assets
            workspace.update(imported=len(submissions), skipped=0, errors=[], read_only_folder=True)
        else:
            with self.lock:
                workspace = self.read()
                if revision is not None and workspace["revision"] != revision:
                    raise Conflict("This workspace changed in another window. Reload before importing videos.")
                if not any(item["id"] == assignment_id for item in workspace["state"]["assignments"]):
                    assignment_id = next((item["id"] for item in workspace["state"]["assignments"] if not item.get("demo")), None)
                if not assignment_id:
                    assignment_id = identifier()
                    workspace["state"]["assignments"].append({"id": assignment_id, "title": "My ASL class", "instructions": "", "target": ""})
                    self.save(workspace["state"], workspace["revision"])
                    workspace = self.read()
                workspace = self.import_source_folder(assignment_id, workspace["revision"], str(source))
                migrated = self.migrate_source_media(str(source))
                workspace.update(self.read(source_folder=str(source)))
                workspace["storage_migration_deferred"] = migrated is False
        workspace["source_folder"] = str(source)
        workspace["output_folder"] = str(source)
        workspace["state"]["session"].update(source_folder=str(source), assignment_id=assignment_id,
                                             submission_id=None, feedback_id=None, marked_in=None, marked_out=None)
        return workspace

    def evaluated_media_path(self, path):
        source = Path(text(path, 32768)).resolve()
        self.source_video_directory(str(source.parent))
        if not path_in_evaluated_directory(source.parent) or source.suffix.lower() not in VIDEO_SUFFIXES or ".partial." in source.name:
            raise ReviewError("Choose a video in an evaluated folder.")
        if not source.is_file():
            raise ReviewError("The evaluated video is unavailable.")
        return source

    def evaluated_thumbnail_path(self, path):
        source = self.evaluated_media_path(path)
        evaluated = next(parent for parent in source.parents if parent.name.lower() == EVALUATED_FOLDER)
        media = self.source_data_directory(evaluated.parent) / "media"
        # Imported originals use asset IDs for thumbnails. Share that cache
        # with their numbered exports and the downloader's _uploaded renames.
        with self.connection() as db:
            originals = [json.loads(row[0]) for row in db.execute("SELECT metadata FROM assets")]
        for asset in originals:
            folder = str(Path(asset["source_path"]).parent) if asset.get("source_path") else asset.get("source_folder")
            if asset.get("kind") != "submission" or not folder or Path(folder).resolve() != evaluated.parent:
                continue
            stem = Path(video_export_filename(asset)).stem
            if not re.fullmatch(re.escape(stem) + r"(?: \([1-9]\d*\))?(?:_uploaded)?\.mp4", source.name, re.IGNORECASE):
                continue
            image = (media / (asset.get("thumbnail") or f"{asset['id']}.jpg")).resolve()
            if image.parent == media.resolve():
                return self.ensure_thumbnail(source, image, asset.get("duration", 0))
        info = source.stat()
        key = hashlib.sha256(f"{source}:{info.st_mtime_ns}:{info.st_size}".encode()).hexdigest()
        return self.ensure_thumbnail(source, media / f"{key}.jpg")

    def ensure_thumbnail(self, source, image, duration=0):
        """Reuse a cached image, or atomically generate a missing derivative."""
        with self.lock:
            if image.is_file() and image.stat().st_size:
                return image
            if not self.ffmpeg:
                raise ReviewError("Install FFmpeg to generate video thumbnails.")
            image.parent.mkdir(parents=True, exist_ok=True)
            temporary = image.with_name(f"{image.stem}-{identifier()}.jpg")
            try:
                result = self.command([self.ffmpeg, "-nostdin", "-v", "error", "-y", "-ss", str(min(1, duration / 3)),
                                       "-i", str(source), "-frames:v", "1", "-vf", "scale=360:-1", str(temporary)], 30)
                if result.returncode or not temporary.is_file() or not temporary.stat().st_size:
                    raise ReviewError("The video thumbnail could not be generated.")
                temporary.replace(image)
            except (OSError, subprocess.TimeoutExpired) as error:
                raise ReviewError("The video thumbnail could not be generated.") from error
            finally:
                temporary.unlink(missing_ok=True)
            return image

    def log_load_error(self, filename, reason, source_path=None, source_folder=None):
        """Keep the latest failure per file, using atomic replacement under the store lock."""
        folder = Path(source_path).parent if source_path else Path(source_folder) if source_folder else self.media
        if source_path or source_folder:
            try:
                folder = self.source_data_directory(folder)
            except (OSError, ReviewError) as error:
                message = f"Could not save the load-error log in {folder}: {error}"
                print(message, flush=True)
                return {"log_error": message}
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

    def pick_and_import_source_folder(self, assignment_id, revision, initial="", local_view=False):
        from .folder_picker import pick_folder

        workspace = self.read()
        if not local_view and workspace["revision"] != revision:
            raise Conflict("This workspace changed in another window. Reload before importing videos.")
        initial_path = (initial or workspace.get("source_folder") or "").strip()
        try:
            path = pick_folder(initial_path or None)
        except RuntimeError as error:
            raise ReviewError(str(error)) from error
        if not path:
            return {"cancelled": True}
        if local_view:
            return {**self.folder_view(path, assignment_id, revision), "cancelled": False}
        configured = self.configure_source_folder(path, revision)
        return {**self.import_source_folder(assignment_id, configured["revision"]), "cancelled": False,
                "storage_migration_deferred": configured.get("storage_migration_deferred", False)}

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
            if submission.get("cleaned_at"):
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
        # Cleanup and relocation are deliberately limited to UUID-owned files in
        # the derivative directory. Never enumerate source_path here: in-place
        # imports refer to the student's original, which cleanup must never remove.
        if not isinstance(asset_id, str) or not re.fullmatch(r"[a-f0-9]{32}", asset_id):
            return []
        root = self.asset_media_directory(asset_id)
        found = []
        try:
            children = list(root.iterdir())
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

    def _cleanup_reason(self, submission, state, exports):
        # Exported status alone is insufficient: feedback or a linked library
        # caption may have changed since rendering. Only a server-recorded export
        # fingerprint plus an existing nonempty MP4 authorizes media removal.
        if submission.get("cleaned_at"):
            return "Already cleaned up."
        if submission.get("status") != "Exported":
            return "Finish and export this review first."
        saved = exports.get(submission["id"])
        if not saved or saved[1] != cleanup_key(submission, state["library"]):
            return "Export this review again to verify its current feedback before cleanup."
        try:
            path = Path(saved[0])
            if path.suffix.lower() != ".mp4" or not path.is_file() or path.stat().st_size == 0:
                return "The evaluated MP4 is missing or empty."
        except OSError:
            return "The evaluated MP4 is unavailable."
        return ""

    def cleanup_plan(self):
        with self.lock:
            workspace = self.read()
            with self.connection() as db:
                exports = {key: (path, fingerprint) for key, path, fingerprint in db.execute("SELECT * FROM cleanup_exports")}
            state = workspace["state"]
            return {"revision": workspace["revision"], "reviews": [
                {"id": item["id"], "name": item["name"], "reason": self._cleanup_reason(item, state, exports)}
                for item in state["submissions"] if not item.get("cleaned_at")]}

    def cleanup_reviews(self, submission_ids, revision):
        if (not isinstance(submission_ids, list) or not submission_ids
                or any(not isinstance(key, str) for key in submission_ids)):
            raise ReviewError("Select completed reviews to clean up.")
        # Serialize cleanup with new jobs and protect queued/running jobs' inputs.
        with self.lock, self.export_jobs.lock, self.tracking_jobs.lock:
            workspace = self.read()
            if workspace["revision"] != revision:
                raise Conflict("This workspace changed. Reload the cleanup list before removing media.")
            if (any(job.get("status") == "running" for job in self.export_jobs.jobs.values())
                    or any(job.get("status") == "running" for job in self.tracking_jobs.jobs.values())):
                raise ReviewError("Wait for exports and tracking to finish before cleanup.")
            state = workspace["state"]
            with self.connection() as db:
                exports = {key: (path, fingerprint) for key, path, fingerprint in db.execute("SELECT * FROM cleanup_exports")}
            wanted = set(submission_ids)
            selected = [item for item in state["submissions"] if item["id"] in wanted]
            if len(selected) != len(wanted):
                raise ReviewError("A selected review could not be found.")
            for item in selected:
                reason = self._cleanup_reason(item, state, exports)
                if reason:
                    raise ReviewError(f"{item['name']}: {reason}")
            self.validate(state)
            subtitles = {entry["id"]: entry.get("description", "").strip() for entry in state["library"]}
            candidates = set()
            cleaned_at = stamp()
            for item in selected:
                candidates.add(item["asset_id"])
                for section in item["feedback"]:
                    clips = section.get("clips", [])
                    candidates.update(clip["asset_id"] for clip in clips)
                    clip_text = subtitles.get(clips[-1].get("library_id"), "") if clips else ""
                    # Preserve both the written note and the clip's displayed caption.
                    if clip_text:
                        section["clip_subtitle"] = clip_text
                    section["note"] = section.get("note", "") or clip_text
                    section["clips"] = []
                    section.pop("private_note", None)
                correction = item.pop("correction", None)
                if correction:
                    candidates.add(correction["asset_id"])
                    item["correction_subtitle"] = correction.get("note", "").strip() or subtitles.get(correction.get("library_id"), "")
                item["cleaned_at"] = cleaned_at
                item["position"] = 0
            protected = {entry["asset_id"] for entry in state["library"]}
            for item in state["submissions"]:
                if item.get("cleaned_at"):
                    continue
                protected.add(item["asset_id"])
                protected.update(clip["asset_id"] for section in item.get("feedback", []) for clip in section.get("clips", []))
                if item.get("correction"):
                    protected.add(item["correction"]["asset_id"])
            asset_map = {asset["id"]: asset for asset in workspace["assets"]}
            # Trimming retains a raw parent recording; reclaim it when unused too.
            pending = list(candidates)
            while pending:
                parent = asset_map.get(pending.pop(), {}).get("parent_id")
                if parent and parent not in candidates:
                    candidates.add(parent)
                    pending.append(parent)
            candidates -= protected
            files = [path for key in candidates for path in self._asset_media_files(key)]
            export_paths = {str(Path(value[0]).resolve()) for value in exports.values()}
            if any(str(path.resolve()) in export_paths for path in files):
                raise ReviewError("An evaluated video overlaps working media and cannot be cleaned up.")
            keep_metadata = {item["asset_id"] for item in state["submissions"]}
            staging_directories = {}
            moved = []
            removed_bytes = 0
            try:
                for path in files:
                    removed_bytes += path.stat().st_size
                    if path.parent not in staging_directories:
                        temporary_root = path.parent.parent / "temp"
                        temporary_root.mkdir(exist_ok=True)
                        staging_directories[path.parent] = Path(tempfile.mkdtemp(prefix=".cleanup-", dir=temporary_root))
                    staging = staging_directories[path.parent]
                    destination = staging / path.name
                    path.rename(destination)
                    moved.append((path, destination))
                # Stage on each media directory's own filesystem so rename stays
                # atomic even when class folders live on different mounted drives.
                # Commit text-only records before permanently deleting staged files;
                # a staging/SQLite failure restores every file to its original path.
                with self.connection() as db:
                    updated = db.execute("UPDATE workspace SET state=?, revision=? WHERE id=1 AND revision=?",
                                         (json.dumps(state, ensure_ascii=False), revision + 1, revision))
                    if updated.rowcount != 1:
                        raise Conflict("This workspace changed during cleanup.")
                    for key in candidates - keep_metadata:
                        db.execute("DELETE FROM assets WHERE id=?", (key,))
            except Exception as error:
                for original, staged in reversed(moved):
                    staged.rename(original)
                for staging in staging_directories.values():
                    staging.rmdir()
                raise ReviewError("Cleanup could not finish. Working media was restored.") from error
            try:
                for staging in staging_directories.values():
                    shutil.rmtree(staging)
            except OSError as error:
                raise ReviewError(f"Review records were cleaned, but temporary media remains in {staging}. Remove that folder to reclaim the space.") from error
            self.write_source_records(state)
            return {**self.read(), "cleaned_reviews": len(selected), "removed_files": len(files), "removed_bytes": removed_bytes}

    def cleaned_video_path(self, submission_id):
        with self.connection() as db:
            row = db.execute("SELECT path FROM cleanup_exports WHERE submission_id=?", (submission_id,)).fetchone()
        if not row or not Path(row[0]).is_file():
            raise ReviewError("The evaluated video is unavailable.")
        return Path(row[0])

    def _move_to_deleted(self, path):
        deleted = path.parent.parent / "deleted files" if path.parent != self.media else self.deleted
        deleted.mkdir(parents=True, exist_ok=True)
        name = Path(path.name).name
        if not name or name in (".", ".."):
            raise OSError("The saved video could not be moved.")
        destination = deleted / name
        if destination.exists():
            stem, suffix = Path(name).stem, Path(name).suffix
            index = 2
            while True:
                destination = deleted / f"{stem}-{index}{suffix}"
                if not destination.exists():
                    break
                index += 1
                if index > 10000:
                    raise OSError("The saved video could not be moved.")
        shutil.move(str(path), str(destination))
        if destination.resolve().parent != deleted.resolve():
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
        media = self.asset_media_directory(asset_id)
        if tracking:
            if not isinstance(asset_id, str) or not re.fullmatch(r"[a-f0-9]{32}", asset_id):
                raise ReviewError("The tracking video is not ready.")
            self.asset(asset_id)
            name = f"{asset_id}-tracking-points.mp4" if tracking == "points" else f"{asset_id}-tracking.mp4"
            path = (media / name).resolve()
            if path.parent != media or not path.is_file():
                raise ReviewError("The points video is not ready." if tracking == "points" else "The tracking video is not ready.")
            return path
        asset = self.asset(asset_id)
        if thumbnail:
            image = (media / (asset.get("thumbnail") or f"{asset_id}.jpg")).resolve()
            if image.parent != media:
                raise ReviewError("A thumbnail is unavailable.")
            if image.is_file() and image.stat().st_size:
                return image
            return self.ensure_thumbnail(self.media_path(asset_id), image, asset.get("duration", 0))
        if not thumbnail and asset.get("direct_source"):
            source = Path(asset["source_path"])
            if not source.is_file():
                raise ReviewError("The source video is unavailable. Reconnect its original folder.")
            return source
        name = asset.get("thumbnail") if thumbnail else asset["filename"]
        if not name:
            raise ReviewError("A thumbnail is unavailable.")
        path = (media / name).resolve()
        if path.parent != media or not path.is_file():
            # Older folder imports stored a managed copy. If that working file
            # was removed, the recorded original can still serve the submission.
            # Never substitute originals for thumbnails or edited/teacher clips.
            if (path.parent == media and not thumbnail and asset.get("kind") == "submission" and not asset.get("parent_id")
                    and asset.get("source_path")):
                source = Path(asset["source_path"])
                if source.is_file():
                    return source
            raise ReviewError("The saved video is unavailable.")
        return path

    def validate(self, state, media_review_ids=None):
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
            check_media = media_review_ids is None or submission.get("id") in media_review_ids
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
                    if check_media:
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
            if check_media and submission["status"] in ("Ready", "Exported") and not submission.get("cleaned_at"):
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

    def save(self, state, revision, preserve_view=False):
        with self.lock:
            workspace = self.read()
            if workspace["revision"] != revision:
                raise Conflict("This workspace changed in another window. Reload before editing so saved work is not overwritten.")
            if preserve_view:
                state = copy.deepcopy(state)
                for key in VIEW_SESSION_KEYS:
                    state["session"].pop(key, None)
                    if key in workspace["state"]["session"]:
                        state["session"][key] = workspace["state"]["session"][key]
            previous = {item["id"]: item for item in workspace["state"]["submissions"]}
            for item in state.get("submissions", []):
                old = previous.get(item.get("id"), {})
                if item.get("cleaned_at") != old.get("cleaned_at"):
                    raise ReviewError("Use Clean up to remove working media.")
                if old.get("cleaned_at"):
                    mutable = {"position", "evaluated_export_count", "evaluated_uploaded"}
                    if {k: v for k, v in item.items() if k not in mutable} != {k: v for k, v in old.items() if k not in mutable}:
                        raise ReviewError("Cleaned reviews keep read-only timestamps and subtitles.")
            normalize_state(state)
            # Folder selection and navigation must not depend on media from an
            # unrelated, unchanged review still being connected. Check media
            # whenever the review content or readiness changes; structural
            # validation still applies to the entire workspace on every save.
            review_keys = ("asset_id", "status", "feedback", "correction")
            changed_reviews = {item.get("id") for item in state.get("submissions", [])
                               if any(item.get(key) != previous.get(item.get("id"), {}).get(key)
                                      for key in review_keys)}
            self.validate(state, media_review_ids=changed_reviews)
            media_busy = (any(job.get("status") == "running" for job in self.export_jobs.jobs.values())
                          or any(job.get("status") == "running" for job in self.tracking_jobs.jobs.values()))
            if not media_busy:
                for entry in state["library"]:
                    asset = self.asset(entry["asset_id"])
                    if asset.get("media_directory") and Path(asset["media_directory"]) != self.library_media:
                        self._relocate_asset(asset["id"], self.library_media)
            with self.connection() as db:
                current = db.execute("SELECT revision FROM workspace WHERE id=1").fetchone()[0]
                if current != revision:
                    raise Conflict("This workspace changed in another window. Reload before editing so saved work is not overwritten.")
                db.execute("UPDATE workspace SET state=?, revision=? WHERE id=1", (json.dumps(state, ensure_ascii=False), current + 1))
            self.write_source_records(state)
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
        format_info = info.get("format", {})
        tags = format_info.get("tags", {})
        comment = next((value for key, value in tags.items() if key.casefold() == "comment"), "") if isinstance(tags, dict) else ""
        return {"duration": duration, "codec": stream.get("codec_name", ""), "width": stream.get("width", 0), "height": stream.get("height", 0),
                "has_audio": any(stream.get("codec_type") == "audio" for stream in info.get("streams", [])),
                "comment": comment if isinstance(comment, str) else ""}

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
        # Before restoring audio, see README's Apple spatial-audio note:
        # mapping all audio can fail the whole import on unsupported apple_apac.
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

    def register(self, path, name, kind="submission", attribution=None, parent=None, source_folder=None, source_path=None,
                 asset_id=None):
        media = path.parent.resolve()
        info = self.probe(path)
        asset_id = asset_id or path.stem
        original = path.name
        warning = None
        compatible_video = path.suffix.lower() == ".mp4" and info["codec"] == "h264"
        if self.ffmpeg and (not compatible_video or info.get("has_audio")):
            converted = media / f"{asset_id}-play.mp4"
            self.encode(path, converted, copy_video=compatible_video)
            path = converted
            info = self.probe(path)
        elif not self.ffmpeg and path.suffix.lower() == ".mov":
            warning = "MOV playback depends on its codec. Install FFmpeg to convert unsupported videos."
        thumbnail = None
        if self.ffmpeg:
            image = media / f"{asset_id}.jpg"
            result = self.command([self.ffmpeg, "-nostdin", "-v", "error", "-y", "-ss", str(min(1, info["duration"] / 3)), "-i", str(path), "-frames:v", "1", "-vf", "scale=360:-1", str(image)], 30)
            if result.returncode == 0 and image.is_file():
                thumbnail = image.name
        metadata = {"id": asset_id, "filename": path.name, "original": original, "name": name, "kind": kind, **info, "thumbnail": thumbnail, "created_at": stamp(), "parent_id": parent, "attribution": attribution or {}, "warning": warning}
        if media != self.media:
            metadata["media_directory"] = str(media)
        if source_folder:
            metadata["source_folder"] = source_folder
        if source_path:
            metadata["source_path"] = source_path
        with self.connection() as db:
            db.execute("INSERT INTO assets VALUES (?, ?)", (asset_id, json.dumps(metadata)))
        return metadata

    def import_student_source(self, source):
        """Reference a local student file, preparing MP4/MOV audio in place."""
        # Folder selection supplies a real server-side path, unlike a browser
        # upload. Keep a UUID for metadata/derivatives while playback uses that
        # path directly. MP4/MOV preparation intentionally removes SOURCE audio;
        # it is not the non-destructive teacher-library conversion in register().
        source = Path(source).resolve()
        if not source.is_file() or source.suffix.lower() not in VIDEO_SUFFIXES:
            raise ReviewError("Choose a supported student video file.")
        if not 0 < source.stat().st_size <= 1024 * 1024 * 1024:
            raise ReviewError("Choose a video smaller than 1 GB.")
        info = self.probe(source)
        source_comment = info.get("comment", "")
        asset_id = identifier()
        data = self.source_data_directory(source.parent)
        media = data / "media"
        media.mkdir(exist_ok=True)
        playback = source
        direct = True
        warning = None
        needs_preparation = info.get("has_audio") or info.get("codec") != "h264"
        read_only = path_in_evaluated_directory(source.parent)
        if read_only:
            warning = "Evaluated videos are read-only and are used without changing their audio or video."
        elif self.ffmpeg and self.ffprobe and needs_preparation:
            temporary_root = data / "temp"
            temporary_root.mkdir(exist_ok=True)
            # H.264 is supported in these source containers; keep their names.
            replace_source = source.suffix.lower() in {".mp4", ".mov", ".m4v"}
            temporary = temporary_root / (asset_id + (source.suffix.lower() if replace_source else ".mp4"))
            try:
                before = source.stat()
                self.encode(source, temporary, copy_video=info.get("codec") == "h264")
                prepared = self.probe(temporary)
                if (not temporary.is_file() or temporary.stat().st_size == 0 or prepared.get("duration", 0) <= 0
                        or prepared.get("width", 0) < 2 or prepared.get("height", 0) < 2 or prepared.get("has_audio")):
                    raise ReviewError("The prepared video could not be verified. The source was not replaced.")
                if replace_source:
                    # Do not replace a file another program changed while FFmpeg
                    # was running. The verified temporary shares the source's
                    # filesystem, so replace is atomic and encoding failures leave
                    # the original intact. No persistent audio backup is created.
                    current = source.stat()
                    if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) != (current.st_dev, current.st_ino, current.st_size, current.st_mtime_ns):
                        raise ReviewError("The source video changed during preparation. Import it again; it was not replaced.")
                    shutil.copymode(source, temporary)
                    temporary.replace(source)
                else:
                    # Other containers need one compatible file, without a raw copy.
                    playback = media / (asset_id + ".mp4")
                    temporary.replace(playback)
                    direct = False
                info = prepared
            except OSError as error:
                raise ReviewError("Could not prepare the source video. Close it in other players and check folder permissions; the source was not replaced.") from error
            finally:
                temporary.unlink(missing_ok=True)
        elif needs_preparation and (not self.ffmpeg or not self.ffprobe):
            warning = "Using the source directly. Install FFmpeg and FFprobe to remove audio and prepare unsupported video codecs."
        info["comment"] = source_comment
        thumbnail = None
        if self.ffmpeg:
            image = media / (asset_id + ".jpg")
            result = self.command([self.ffmpeg, "-nostdin", "-v", "error", "-y", "-ss", str(min(1, info["duration"] / 3)),
                                   "-i", str(playback), "-frames:v", "1", "-vf", "scale=360:-1", str(image)], 30)
            if result.returncode == 0 and image.is_file():
                thumbnail = image.name
        metadata = {"id": asset_id, "filename": playback.name, "original": source.name, "name": source.name,
                    "kind": "submission", **info, "thumbnail": thumbnail, "created_at": stamp(), "parent_id": None,
                    "attribution": {}, "warning": warning, "source_path": str(source), "source_folder": str(source.parent),
                    "media_directory": str(media), "direct_source": direct}
        with self.connection() as db:
            db.execute("INSERT INTO assets VALUES (?, ?)", (asset_id, json.dumps(metadata)))
        return metadata

    def upload(self, stream, length, filename, kind, source_path=None, source_folder=None, storage_filename=None):
        try:
            return self._upload(stream, length, filename, kind, source_path, source_folder, storage_filename)
        except (ReviewError, OSError, subprocess.TimeoutExpired) as error:
            # Folder imports also catch errors opening the source, and log there.
            if not source_path:
                folder = (self.read()["source_folder"] if source_folder is None else source_folder) if kind == "submission" else None
                logged = self.log_load_error(filename, str(error), source_folder=folder)
                if logged.get("log_error"):
                    raise ReviewError(f"{error} {logged['log_error']}") from error
            raise

    def _upload(self, stream, length, filename, kind, source_path=None, source_folder=None, storage_filename=None):
        suffix = Path(filename).suffix.lower()
        if suffix not in VIDEO_SUFFIXES:
            raise ReviewError("Choose an MP4, MOV, WebM, M4V, MKV, or AVI video.")
        if kind == "reference" and path_in_deleted_files(source_path or ""):
            raise ReviewError("Deleted files cannot be added to the teacher response library.")
        if not 0 < length <= 1024 * 1024 * 1024:
            raise ReviewError("Choose a video smaller than 1 GB.")
        asset_id = identifier()
        media = self.upload_media_directory(kind, source_path, source_folder)
        if storage_filename is not None:
            storage_filename = Path(str(storage_filename)).name
            if (not safe_export_name(storage_filename) or Path(storage_filename).suffix.lower() != suffix
                    or len(storage_filename) > 255):
                raise ReviewError("The saved video filename is invalid.")
            path = media / storage_filename
            if path.exists():
                stem = Path(storage_filename).stem
                for index in range(1, 10000):
                    candidate = media / f"{stem} ({index}){suffix}"
                    if not candidate.exists():
                        path = candidate
                        break
                else:
                    raise ReviewError("A unique saved video filename could not be created.")
        else:
            path = media / f"{asset_id}{suffix}"
        try:
            with path.open("xb") as output:
                remaining = length
                while remaining:
                    block = stream.read(min(1024 * 1024, remaining))
                    if not block:
                        raise ReviewError("Video upload was interrupted. Retry with the original file.")
                    output.write(block)
                    remaining -= len(block)
        except Exception:
            path.unlink(missing_ok=True)
            raise
        source_folder = (self.read()["source_folder"] if source_folder is None else source_folder) if kind == "submission" else None
        return self.register(path, Path(filename).name[:200], kind, source_folder=source_folder,
                             source_path=source_path, asset_id=asset_id)

    def start_tracking(self, asset_id):
        if not isinstance(asset_id, str) or not re.fullmatch(r"[a-f0-9]{32}", asset_id):
            raise ReviewError("Choose a student video before tracking.")
        if not tracking_installed():
            raise ReviewError("Finger and mouth tracking needs MediaPipe and OpenCV. From the project folder run: pip install -r requirements.txt")
        asset = self.asset(asset_id)
        if (asset.get("duration") or 0) > 15 * 60:
            raise ReviewError("Tracking covers videos up to 15 minutes.")
        with self.lock:
            if any(item.get("cleaned_at") and item["asset_id"] == asset_id for item in self.read()["state"]["submissions"]):
                raise ReviewError("Working media was cleaned up.")
            return self.tracking_jobs.start(self, asset_id)

    def tracking_status(self, asset_id):
        if not isinstance(asset_id, str) or not re.fullmatch(r"[a-f0-9]{32}", asset_id):
            raise ReviewError("The tracking video is not ready.")
        return self.tracking_jobs.status(self, asset_id)

    def trim(self, asset_id, start, end):
        with self.lock:
            asset = self.asset(asset_id)
            if not finite(start) or not finite(end) or end <= start or end > asset["duration"] + .1:
                raise ReviewError("Choose a valid start and end within the recording.")
            destination = self.asset_media_directory(asset_id) / f"{identifier()}.mp4"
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

    def _prepare_export(self, submission_id, format="video", source_folder=None, browser_rendered=False):
        if format not in ("video", "zip"):
            raise ReviewError("Unknown export format.")
        if format == "video" and not browser_rendered and (not self.ffmpeg or not self.ffprobe):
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
            folder = self.export_directory(asset, workspace["source_folder"] if source_folder is None else source_folder)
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

    def save_rendered_export(self, stream, length, submission_id, revision, source_folder=None):
        """Save an already rendered browser MP4; no media tools are invoked."""
        from .rendered_export import receive_mp4
        if not 0 < length <= 2 * 1024 ** 3:
            raise ReviewError("Rendered video size must be between 1 byte and 2 GB.")
        with self.lock:
            if self.read()["revision"] != revision:
                raise Conflict("Feedback changed while rendering. Export again to use the latest saved review.")
            job = self._prepare_export(submission_id, source_folder=source_folder, browser_rendered=True)
        partial = self.asset_temp_directory(job["submission"]["asset_id"]) / (job["export_id"] + ".browser.mp4")
        displaced = None
        destination = Path(job["saved_path"])
        try:
            receive_mp4(stream, length, partial)
            with self.lock, self.export_jobs.lock:
                if self.read()["revision"] != revision:
                    raise Conflict("Feedback changed while rendering. Export again to use the latest saved review.")
                if any(row.get("status") == "running" for row in self.export_jobs.jobs.values()):
                    raise ReviewError("Wait for the active export to finish before saving this video.")
                displaced = displace_existing_export(destination)
                if displaced:
                    job["renamed_path"] = str(displaced.resolve())
                partial.replace(destination)
                try:
                    return self._commit_export(job)
                except Exception:
                    destination.unlink(missing_ok=True)
                    raise
        except OSError as error:
            restore_displaced_export(displaced, destination)
            raise ReviewError(f"Could not save the export in {destination.parent}. Check that the folder is connected and writable.") from error
        except Exception:
            restore_displaced_export(displaced, destination)
            raise
        finally:
            partial.unlink(missing_ok=True)

    def _execute_export(self, job):
        destination = Path(job["saved_path"])
        temporary_root = self.asset_temp_directory(job["submission"]["asset_id"])
        partial = temporary_root / (job["export_id"] + ".partial" + destination.suffix)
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

    def export(self, submission_id, format="video", source_folder=None):
        with self.lock:
            return self._execute_export(self._prepare_export(submission_id, format, source_folder))

    def start_export(self, submission_id, format="video", source_folder=None):
        if format not in ("video", "zip"):
            raise ReviewError("Unknown export format.")
        with self.export_jobs.lock:
            active = self.export_jobs.jobs.get(submission_id)
            if active and active.get("status") == "running":
                return self.export_jobs.view(active)
        with self.lock:
            return self.export_jobs.enqueue(self, self._prepare_export(submission_id, format, source_folder))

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
