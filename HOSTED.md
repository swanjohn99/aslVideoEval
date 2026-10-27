# Hosted mode: website and reusable clips on a server

Hosted mode is separate from the original local installation. The remote Python process serves the website and a private reusable recording library. The teacher uses desktop Chrome or Edge over HTTPS and does not install Python or FFmpeg on their computer. Student videos, review timestamps and notes, private recordings, and completed MP4s stay in the selected local folder.

## Start the remote service

Use Python 3.10 or newer on the **server**. Give `--data` a persistent, backed-up directory, set a strong password, and configure an HTTPS reverse proxy for the public origin:

```sh
export ASL_HOSTED_PASSWORD='use-a-long-unique-password'
python -m asl_review.server --hosted --data /srv/still-data --port 8765 --public-origin https://review.example.org
```

The hosted Python process binds to `127.0.0.1:8765`. Point the reverse proxy at that port, publish only HTTPS, and forward requests including `Authorization`, `Origin`, `Range`, and request bodies. Configure its upload limit and timeout for library videos up to 2 GB. Back up `/srv/still-data/hosted-library/catalog.json` and `/srv/still-data/hosted-library/media/` together. Static pages and all hosted API routes require HTTP Basic authentication as teacher; the browser prompts for the configured password. The server accepts writes only when `Origin` exactly matches `--public-origin`. Loopback HTTP origins are accepted only for local testing. Do not expose the loopback Python port directly to other machines.

Hosted mode offers `/api/health`, `/api/hosted/library`, `/api/hosted/media`, and `/api/hosted/media/<asset-id>` plus static website files. Its legacy student import, workspace, tracking, filesystem browse, and export routes are unavailable. Uploaded reusable media versions are immutable; removing an entry from the catalog leaves its older media available to local reviews.

## Use a local folder

Open the HTTPS website in current desktop Chrome or Edge. Select **Browse for video**, choose a folder, and grant read/write access. The selected folder is the breadcrumb root, whatever its name. Still opens the alphabetically first eligible subfolder, then keeps descending until there are no eligible children. Use the breadcrumb buttons to open an ancestor directly, its dropdowns to switch siblings, or **Open a subfolder** for another branch. Videos directly in the current folder appear in its list. `data` and `deleted files` are excluded from browsing; `evaluated` is opened only through the read-only **View evaluated videos** button.

Each reviewed folder owns:

- `data/still-reviews.json`: versioned review document with stable IDs, relative filenames, feedback timestamps, notes, pinned library attachments, trim metadata, and export records.
- `data/media/`: private teacher recordings. Original student videos are never rewritten.
- `evaluated/`: final MP4s. A second export keeps the existing `Student.mp4` as `Student (1).mp4`, then increments the number.

Browser IndexedDB remembers the selected directory handle, position in the tree, and an unsaved draft after a failed write. Session storage remembers the selected video and playback position in that window. The folder files remain authoritative. Browser permission may expire; use **Reconnect folder** or **Browse for video** again. Moving the whole folder preserves its reviews because file references are relative. Keep all three directories together in your ordinary local backup.

Student preview is a quick editable view: it seeks the local source files and overlays responses without encoding. Only **Export final MP4** starts a WebCodecs worker. Export reads local `File` objects and authenticated library assets, then writes the result to local `evaluated/`. It does not upload the student video or MP4. Cancelled rendering leaves completed exports intact. Unsupported source codecs produce a playback error; hosted mode does not alter originals or run automatic conversion or motion tracking.

Recordings are saved in `data/media/` by default. Choose **Save attached private clip to library** or **Save correction to library** to upload one explicitly. Imported reusable clips also upload when saved. Removing a library entry does not detach it from existing local reviews. A local review pins the exact asset ID and subtitle it used. The remote service cannot inspect local usage when a shelf entry is removed.

The browser's File System Access API requires a secure context and user interaction for folder selection. Stored handles do not guarantee lasting permission. See [Chrome's file access guide](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access) and [MDN's directory picker reference](https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker).

## Migrate an existing local installation

Run the migration script **on the computer with the original installation and video folders**. It reads the old SQLite workspace. Its default is a read-only report:

```sh
python scripts/migrate_hosted.py --source-data data --library-package /path/to/library-package
```

After inspecting the report, run the same command with `--apply`. It writes `data/still-reviews.json` and copies private recordings into each corresponding source folder. It creates a separate `library-package` with `catalog.json` and `media/` for remote deployment. Copy **those two items only** into the server's `<data>/hosted-library/` while the hosted service is stopped, then restart it. This package contains current reusable recordings and historical versions referenced by saved reviews; student media, timestamps, and notes stay local. IDs are preserved. The script also writes `migration-report.json` in the package with unresolved files. It does not overwrite existing review sidecars or a preexisting package catalog; resolve those reports before switching over. Keep a backup of the old installation until every folder and attachment has been checked.

The existing local installation remains available through its original launcher. Run `npm run test:hosted` for the hosted browser workflow, `python -m unittest tests.test_hosted tests.test_hosted_migration` for server and migration checks, and the existing local test suites for compatibility. The browser test uses FFmpeg only to generate its fixture; hosted use does not require FFmpeg on the teacher's computer.
