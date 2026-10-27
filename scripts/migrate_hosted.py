"""One-time, non-destructive migration from a local Still installation.

Run --help. Nothing is written without --apply. The library package can be
copied to the remote server's <data>/hosted-library directory while local
sidecars remain beside their student videos.
"""

from __future__ import annotations

import argparse
from contextlib import closing
import json
import shutil
import sqlite3
import sys
import uuid
from pathlib import Path


def load_source(directory: Path):
    with closing(sqlite3.connect(directory / "review.sqlite3")) as database:
        state = json.loads(database.execute("SELECT state FROM workspace WHERE id=1").fetchone()[0])
        assets = {item["id"]: item for (raw,) in database.execute("SELECT metadata FROM assets") for item in [json.loads(raw)]}
    return state, assets


def media_file(asset, source_data):
    name = asset.get("filename")
    if not name or Path(name).name != name:
        return None
    media = Path(asset.get("media_directory") or source_data / "media")
    path = media / name
    return path if path.is_file() else None


def public_metadata(asset):
    return {key: asset[key] for key in ("duration", "width", "height", "codec", "trim_start", "trim_end") if key in asset}


def convert_review(item, student, assets, remote_ids, source_data, problems, copies, entries):
    row = {key: value for key, value in item.items() if key in ("id", "status", "feedback", "correction", "evaluated_export_count")}
    row["filename"] = Path(student["source_path"]).name
    row["asset_id"] = student["id"]
    row["exports"] = []
    needed = {student["id"]}
    for feedback in row.get("feedback", []):
        for clip in feedback.get("clips", []):
            needed.add(clip["asset_id"])
            if clip.get("library_id"):
                entry = entries.get(clip["library_id"])
                clip["subtitle"] = feedback.get("clip_subtitle") or (entry or {}).get("description", "")
    if row.get("correction"):
        needed.add(row["correction"]["asset_id"])
        entry = entries.get(row["correction"].get("library_id"))
        if entry:
            row["correction"]["subtitle"] = entry.get("description", "")
    pending = list(needed)
    while pending:
        parent = (assets.get(pending.pop()) or {}).get("parent_id")
        if parent and parent not in needed:
            needed.add(parent)
            pending.append(parent)
    local_assets = []
    for asset_id in needed:
        asset = assets.get(asset_id)
        if not asset:
            problems.append(f"{row['filename']}: missing asset metadata {asset_id}")
            continue
        if asset_id == student["id"]:
            local_assets.append({"id": asset_id, "kind": "student", "filename": row["filename"], **public_metadata(asset)})
        elif asset_id not in remote_ids:
            source = media_file(asset, source_data)
            if not source:
                problems.append(f"{row['filename']}: missing private recording {asset_id}")
                continue
            destination_name = asset_id + source.suffix.lower()
            copies.append((source, destination_name))
            local_assets.append({"id": asset_id, "kind": "private", "filename": destination_name, **public_metadata(asset)})
    return row, local_assets


def migrate(source_data: Path, library_package: Path, apply: bool):
    state, assets = load_source(source_data)
    problems = []
    current = {entry["asset_id"] for entry in state.get("library", [])}
    entries = {entry["id"]: entry for entry in state.get("library", [])}
    referenced = {clip["asset_id"] for item in state.get("submissions", []) for feedback in item.get("feedback", []) for clip in feedback.get("clips", []) if clip.get("library_id")}
    referenced |= {item["correction"]["asset_id"] for item in state.get("submissions", []) if (item.get("correction") or {}).get("library_id")}
    remote_ids = current | referenced
    package_assets = []
    for asset_id in sorted(remote_ids):
        asset = assets.get(asset_id)
        source = media_file(asset, source_data) if asset else None
        if not source:
            problems.append(f"Missing reusable library asset {asset_id}")
            continue
        filename = asset_id + source.suffix.lower()
        package_assets.append({"id": asset_id, "filename": filename, **public_metadata(asset)})
        if apply:
            target = library_package / "media" / filename
            target.parent.mkdir(parents=True, exist_ok=True)
            if not target.exists():
                shutil.copy2(source, target)
    package = {"schema_version": 1, "revision": 0, "entries": state.get("library", []), "assets": package_assets}
    groups = {}
    for item in state.get("submissions", []):
        student = assets.get(item.get("asset_id"))
        source = Path(student["source_path"]) if student and student.get("source_path") else None
        if not source or not source.is_file():
            problems.append(f"Review {item.get('id')}: source video is unavailable; review was not assigned to a folder")
            continue
        folder = source.parent
        if folder.name.lower() == "evaluated":
            problems.append(f"Review {item.get('id')}: source is inside evaluated; skipped")
            continue
        row, local_assets = convert_review(item, student, assets, remote_ids, source_data, problems, groups.setdefault(folder, {"reviews": [], "assets": [], "copies": []})["copies"], entries)
        groups[folder]["reviews"].append(row)
        groups[folder]["assets"].extend(local_assets)
    for folder, group in groups.items():
        sidecar = folder / "data" / "still-reviews.json"
        if sidecar.exists():
            problems.append(f"{sidecar}: already exists; kept unchanged")
            continue
        document = {"schema_version": 1, "revision": 1, "folder_id": str(uuid.uuid4()),
                    "reviews": group["reviews"], "assets": list({asset["id"]: asset for asset in group["assets"]}.values())}
        if apply:
            media = folder / "data" / "media"
            media.mkdir(parents=True, exist_ok=True)
            for source, name in group["copies"]:
                target = media / name
                if not target.exists():
                    shutil.copy2(source, target)
            temporary = sidecar.with_name(".still-reviews-" + uuid.uuid4().hex + ".tmp")
            temporary.write_text(json.dumps(document, ensure_ascii=False, indent=2), encoding="utf-8")
            temporary.replace(sidecar)
    if apply:
        library_package.mkdir(parents=True, exist_ok=True)
        catalog = library_package / "catalog.json"
        if catalog.exists():
            problems.append(f"{catalog}: already exists; kept unchanged")
        else:
            catalog.write_text(json.dumps(package, ensure_ascii=False, indent=2), encoding="utf-8")
        (library_package / "migration-report.json").write_text(json.dumps({"problems": problems, "folders": [str(path) for path in groups],
            "library_assets": len(package_assets)}, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"folders": len(groups), "reviews": sum(len(group["reviews"]) for group in groups.values()),
            "library_assets": len(package_assets), "problems": problems, "applied": apply}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-data", type=Path, required=True, help="Existing local installation's data directory")
    parser.add_argument("--library-package", type=Path, required=True, help="New package to copy to remote hosted-library storage")
    parser.add_argument("--apply", action="store_true", help="Write sidecars and library package (default: read-only report)")
    args = parser.parse_args()
    if not (args.source_data / "review.sqlite3").is_file():
        parser.error("No review.sqlite3 found in --source-data")
    result = migrate(args.source_data.resolve(), args.library_package.resolve(), args.apply)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    if result["problems"]:
        sys.exit(2)


if __name__ == "__main__":
    main()
