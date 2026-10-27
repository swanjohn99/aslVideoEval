"""Small, isolated store for the hosted teacher clip shelf.

Student work is deliberately absent from this API and from this directory.
"""

from __future__ import annotations

import json
import os
import re
import threading
import uuid
from pathlib import Path

from .store import Conflict, ReviewError

ASSET_ID = re.compile(r"[a-f0-9]{32}")
MEDIA_EXTENSIONS = {".mp4", ".mov", ".m4v", ".webm", ".mkv"}
MAX_MEDIA = 2 * 1024 * 1024 * 1024


class HostedLibrary:
    def __init__(self, directory: Path):
        self.directory = Path(directory).resolve()
        self.media = self.directory / "media"
        self.media.mkdir(parents=True, exist_ok=True)
        self.catalog_file = self.directory / "catalog.json"
        self.lock = threading.RLock()
        if not self.catalog_file.exists():
            self._write({"schema_version": 1, "revision": 0, "entries": [], "assets": []})

    def _read(self):
        data = json.loads(self.catalog_file.read_text(encoding="utf-8"))
        if data.get("schema_version") != 1:
            raise ReviewError("Unsupported library catalog version.")
        return data

    def _write(self, data):
        temporary = self.catalog_file.with_name("." + uuid.uuid4().hex + ".tmp")
        try:
            with temporary.open("w", encoding="utf-8") as target:
                json.dump(data, target, ensure_ascii=False, indent=2)
                target.flush()
                os.fsync(target.fileno())
            temporary.replace(self.catalog_file)
        finally:
            temporary.unlink(missing_ok=True)

    def read(self):
        with self.lock:
            return self._read()

    def save(self, proposed):
        with self.lock:
            current = self._read()
            if proposed.get("revision") != current["revision"]:
                raise Conflict("The library changed in another window. Reload its catalog before saving.")
            entries = proposed.get("entries")
            if not isinstance(entries, list) or len(entries) > 10000:
                raise ReviewError("Invalid library entries.")
            known = {asset["id"] for asset in current["assets"]}
            ids = set()
            for entry in entries:
                if not isinstance(entry, dict) or not isinstance(entry.get("id"), str) or entry["id"] in ids:
                    raise ReviewError("Invalid or duplicate library entry ID.")
                ids.add(entry["id"])
                if entry.get("asset_id") not in known:
                    raise ReviewError("A library entry references unavailable media.")
                if len(json.dumps(entry)) > 20000:
                    raise ReviewError("A library entry is too large.")
            result = {**current, "revision": current["revision"] + 1, "entries": entries}
            self._write(result)
            return result

    def upload(self, stream, length, filename, asset_id=None, metadata=None):
        if not 0 < length <= MAX_MEDIA:
            raise ReviewError("Library clip size is invalid or exceeds 2 GB.")
        extension = Path(filename).suffix.lower()
        if extension not in MEDIA_EXTENSIONS:
            raise ReviewError("Use an MP4, MOV, M4V, WebM, or MKV library clip.")
        if asset_id is None:
            asset_id = uuid.uuid4().hex
        if not ASSET_ID.fullmatch(asset_id):
            raise ReviewError("Invalid library asset ID.")
        metadata = metadata or {}
        safe = {key: metadata[key] for key in ("duration", "width", "height", "codec", "trim_start", "trim_end") if key in metadata}
        for key in ("duration", "width", "height", "trim_start", "trim_end"):
            if key in safe and (not isinstance(safe[key], (int, float)) or not 0 <= safe[key] <= 86400):
                raise ReviewError("Invalid library media metadata.")
        with self.lock:
            current = self._read()
            if any(asset["id"] == asset_id for asset in current["assets"]):
                raise Conflict("This immutable library asset ID already exists.")
            destination = self.media / (asset_id + extension)
            partial = self.media / ("." + uuid.uuid4().hex + ".partial")
            try:
                with partial.open("xb") as target:
                    remaining = length
                    while remaining:
                        block = stream.read(min(1024 * 1024, remaining))
                        if not block:
                            raise ReviewError("The library upload ended early.")
                        target.write(block)
                        remaining -= len(block)
                    target.flush()
                    os.fsync(target.fileno())
                partial.replace(destination)
                asset = {"id": asset_id, "filename": destination.name, **safe}
                current["assets"].append(asset)
                current["revision"] += 1
                self._write(current)
                return {"asset": asset, "revision": current["revision"]}
            except Exception:
                destination.unlink(missing_ok=True)
                raise
            finally:
                partial.unlink(missing_ok=True)

    def media_path(self, asset_id):
        if not ASSET_ID.fullmatch(asset_id):
            raise ReviewError("Invalid library asset ID.")
        with self.lock:
            asset = next((row for row in self._read()["assets"] if row["id"] == asset_id), None)
        if not asset:
            raise ReviewError("Library clip not found.")
        path = (self.media / asset["filename"]).resolve()
        if path.parent != self.media or not path.is_file():
            raise ReviewError("Library clip is missing from persistent storage.")
        return path
