"""Refresh the Git-tracked teacher library catalog without exporting reviews.

Run from any directory: python scripts/snapshot_library.py
Stop the app first so the catalog and media represent the same saved library.
"""

import argparse
import json
from pathlib import Path
import sqlite3


ENTRY_FIELDS = (
    "id", "asset_id", "title", "description", "tags", "aliases", "category",
    "favorite", "archived", "inbox", "version",
)
ASSET_FIELDS = (
    "id", "filename", "kind", "duration", "codec", "width", "height", "thumbnail",
)


def snapshot(directory):
    directory = Path(directory).resolve()
    database = directory / "review.sqlite3"
    if not database.is_file():
        raise ValueError(f"Workspace database does not exist: {database}")
    with sqlite3.connect(str(database)) as db:
        db.execute("BEGIN")
        state = json.loads(db.execute("SELECT state FROM workspace WHERE id=1").fetchone()[0])
        assets = {key: json.loads(value) for key, value in db.execute("SELECT id, metadata FROM assets")}
    entries = sorted(state["library"], key=lambda entry: entry["id"])
    exported_assets = []
    for key in sorted({entry["asset_id"] for entry in entries}):
        asset = assets[key]
        media = Path(asset.get("media_directory") or directory / "media").resolve()
        if media != directory / "library" / "media" or asset.get("direct_source"):
            raise ValueError(f"Library asset {key} must be saved in shared library storage first.")
        for field in ("filename", "thumbnail"):
            filename = asset.get(field)
            if filename and (Path(filename).name != filename or not (media / filename).is_file()):
                raise ValueError(f"Library asset {key} has a missing or invalid {field}.")
        exported_assets.append({field: asset[field] for field in ASSET_FIELDS if field in asset})
    catalog = {
        "schema_version": 1,
        "library": [{field: entry[field] for field in ENTRY_FIELDS if field in entry} for entry in entries],
        "assets": exported_assets,
    }
    destination = directory / "library" / "catalog.json"
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(destination)
    return destination, len(entries)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=Path(__file__).resolve().parents[1] / "data")
    args = parser.parse_args()
    destination, count = snapshot(args.data)
    print(f"Saved {count} library entries to {destination}")


if __name__ == "__main__":
    main()
