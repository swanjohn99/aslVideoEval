# Still — ASL review studio

A local, fully manual workstation for a teacher reviewing ASL sentence videos from the sofa. Built from [PRD.md](PRD.md). No remote service, account, or dedicated GPU is required.

## Start

Requires Python 3.10 or newer. Review itself needs no Python packages. Finger and mouth tracking needs `pip install -r requirements.txt`.

Both launchers prefer a supported Python in the project's `.venv`, then look for Python 3.10 or newer on PATH (including the `py -3` launcher on Windows). Set `ASL_PYTHON` to an executable path to choose an interpreter explicitly. Windows LAN elevation preserves that interpreter and its installed packages. A virtual environment belongs to the machine that created it; create a new `.venv` when moving between Windows and macOS.

On macOS/Linux, `start.sh` also checks `.tools/python/bin/python3`, versioned commands such as `python3.12`, and common Homebrew/python.org installation paths on macOS. This works from Finder even when its PATH points to Apple's Python 3.9. An outdated `.venv` is skipped. Portable Python files in `.tools/` stay local and are excluded from Git.

If a pull raises the Python requirement above your existing environment's version, installing a newer Python does not upgrade `.venv`. Preserve the old environment outside `.venv`, then recreate it with the supported interpreter and reinstall optional tracking packages. For example, with a portable Python already in `.tools/python`:

```sh
mv .venv .tools/venv-backup
.tools/python/bin/python3 -m venv .venv
.venv/bin/python3 -m pip install -r requirements.txt
sh start.sh
```

Use an unused backup name if `.tools/venv-backup` already exists; omit the `mv` command when no `.venv` exists.

**Local use (default):** double-click `start.cmd` on Windows, or run `./start.command` on macOS. Local mode listens only on this computer; open **http://127.0.0.1:8765/**. No administrator permission is needed.

On macOS, make the Finder launcher executable once from Terminal in this folder:

```sh
chmod +x start.command
```

You can then double-click `start.command` in Finder. You can also use `sh start.sh` without changing permissions.

**Optional LAN access:** start from a terminal with `--lan`:

```powershell
# Windows
.\start.cmd --lan
```

```sh
# macOS
./start.command --lan
# Or, on macOS/Linux without executable permissions:
sh start.sh --lan
```

Windows asks for administrator permission to manage its temporary firewall rule. macOS does not require elevation or change firewall settings; if prompted by the host firewall, allow incoming connections for Python. Both launchers default to port **8000** in LAN mode. The console shows candidate addresses such as `http://192.168.1.20:8000/`, username **teacher**, and a newly generated access code. On the other computer, open the address for your shared network and enter those credentials. Both computers must be on the same trusted network; the host's Windows network profile must be **Private**. Guest Wi-Fi, client isolation, VPNs, or school network policies may prevent access. The host must remain awake.

The Windows LAN launcher opens only the selected inbound TCP port for this Python executable, Private profiles, and local-subnet clients. Ctrl+C shuts down the app and removes only its named `Still-ASLReview-LAN-<port>` rule (default: `Still-ASLReview-LAN-8000`). Forced termination, closing the console, or power loss can prevent cleanup; the next launch on that port removes the stale rule before starting. No router changes or internet publishing are performed. To remove a stale rule for the default port manually, use administrator PowerShell:

```powershell
Get-NetFirewallRule -PolicyStore PersistentStore -ErrorAction Stop | Where-Object { $_.Name -eq 'Still-ASLReview-LAN-8000' } | Remove-NetFirewallRule -ErrorAction Stop
```

LAN HTTP is **not encrypted**; the access code is an access gate, not protection against network eavesdropping. Use only a trusted private network, never public Wi-Fi or router port forwarding. Every authorized client has teacher access, including private notes. Use one active editor at a time; revision checks reject conflicting saves.

Remote HTTP does not provide a secure browser context: webcam recording and some controller APIs may be unavailable. Record on the host at `http://127.0.0.1:8000/`, or import prerecorded corrections remotely. Remote camera/controller support requires trusted HTTPS, which this launcher does not configure.

**Windows laptop-only mode** (no elevation or firewall changes):

```powershell
.\start.cmd
```

**macOS:** run `./start.command` (or double-click it after the one-time permission step). **Linux:** run `sh start.sh`.

In laptop-only mode, open **http://127.0.0.1:8765/** in Chrome, Edge, or a modern browser. Keep the server terminal open. Connect the laptop to the television through HDMI; screen mirroring is the simplest setup.

If the local port is busy, use `.\start.cmd --port 8766` on Windows or `sh start.sh --port 8766` on macOS/Linux. Both launchers accept `--lan --port 8766`, `--data PATH`, and `--no-demos`. Open the matching URL. Stop the server with Ctrl+C. Direct launch defaults to loopback; only explicit LAN mode listens on the network. Windows LAN mode refuses an occupied port before changing its firewall rule.

FFmpeg and FFprobe should be on PATH for media checks, browser-compatible conversion, thumbnails, correction trimming, and combined video export. Check with `ffmpeg -version` and `ffprobe -version` on either platform. For folder-based student submissions, MP4/MOV files are used directly and prepared in place when needed. Uploaded teacher recordings and unsupported source containers may need an H.264 MP4 playback file. Without FFmpeg, compatible source media can still be imported, but trimming, conversion, and combined MP4 export are unavailable.

For a portable installation, place both executables in `.tools/bin/` inside this project (`ffmpeg.exe` and `ffprobe.exe` on Windows), then restart the app. Still also checks this folder when the launcher's PATH does not include FFmpeg, including launches from Finder. Use a build with `libx264` and `libass` for H.264 export and burned-in captions. Native Apple Silicon builds with both libraries are available from [Martin Riedl's FFmpeg build server](https://ffmpeg.martin-riedl.de/). These local tools are excluded from Git and must match the computer's operating system and processor.

## Everyday review

When an assignment folder contains `data/student_submission_log.json` from the LMS downloader, the video list also shows student names with **Not Submitted** for log entries with `hasAttachments: false`. These informational tiles have no playback or review actions and do not count toward reviews ready. The list refreshes as the folder's log changes; no log means no extra tiles. Students with attachments whose downloads failed are not marked Not Submitted. With no source folder selected, Still checks its own data directory for the same optional log.

1. Create an assignment and import student videos.
2. Watch at your preferred speed. Use **I** and **O** to mark a range, or **M** to add feedback at a point. Overlapping feedback sections are allowed.
3. Use **Record a correction**. Allow camera access, check your face/hands/signing space, start the countdown, and put the controller down. Stop, preview the take, optionally trim its start/end, and choose **Use this clip**. The **▶** beside it plays that correction full frame in the main video window; press **▶** again, press Escape, or let it finish to return to the student video.
4. Alternatively, open **Find a saved clip**. Search titles, tags, subtitles, categories, or aliases. Choose **Add to this section** on a saved clip, or **Preview** to inspect it first. When importing a new clip, fill in its details and choose **Save and add to this section**. Browse Recent, Favorites, and Categories without typing when using a controller.
5. Add an optional written note. Each feedback section holds one clip; recording or choosing another clip replaces it. Private instructor notes are excluded from student feedback.
6. **Mark review ready**, check **Student preview** on the main viewer, and **Export feedback**. Export renders one H.264 MP4 with FFmpeg in the background, so review can continue. The finished file is saved in an `evaluated` folder beside the source video, using that video's file name (or `data/exports/evaluated/` when that video has no source folder). The browser does not ask where to download it. Share the MP4 through your existing course system; the student can play it in a normal video player.

**Student preview** starts two seconds before the first completed feedback (or at the video start), plays through the full response, and ends when the last feedback finishes. If a response reaches past the source video, the final student frame stays paused while that response plays. It overlays each teacher response on the submission in the main viewer, starting at the marked section, and shows a subtitle along the bottom. While a reusable clip plays, that clip's subtitle is the caption. Otherwise the section's written feedback is the caption. Responses follow the main video's playback, pause, seeking, and speed. Drag the response video itself to move it away from the student's hands. Its controls sit under the player: use minus/plus to resize down to 10% width, or the direction buttons to move it. A focused response video also accepts arrow keys. The correction window shows that video with its written feedback as a subtitle along the bottom, or the linked clip subtitle when that note is empty. **Full screen** keeps both layers together. Teacher audio starts muted and can be enabled per response. Uncheck **Student preview** to watch the submission alone.

Add feedback at a moment (**M**) or mark a section with **I** and **O** on the original video before recording or selecting a library response. A point starts the response at that time; a marked range can hold the last frame of a shorter clip until the end. Responses play at their original speed relative to the submission: a shorter response holds its last frame until the marked end, and a longer response continues until it finishes. A newer response takes priority at its marked start, interrupting the earlier response. The interrupted response does not resume automatically. Full response clips remain available individually below the player. Positions and sizes are saved per attached response and restored the next time **Student preview** is checked. They apply to the preview only. **Export feedback** concatenates one section per completed feedback in timestamp order. Each section starts with up to three seconds of the original video immediately before that feedback, then plays the feedback in full. Gaps between sections and trailing student footage are omitted; nearby sections may repeat context so each response remains complete. The original feedback timestamp stays burned into the top-left corner throughout its section, using minutes and seconds (for example, `1:05` or `1:05 – 1:12` for a range). Written feedback and clip subtitles remain along the bottom. During video feedback the student appears on the left and the teacher on the right, preserving the resolution-aware layout. A shorter response holds its last frame until the marked end; a longer response holds the student frame at the marked end until it finishes. An untimed correction with no timestamped clips is exported by itself. When both exist, the untimed correction is appended full frame at the end, still as one silent MP4. Export includes a written note, a correction clip, or an untimed correction. A review with none of those is refused. Empty draft sections are omitted from the export and retained in the workspace; reviews with remaining drafts stay In progress. A review without drafts becomes Exported automatically. All exported MP4s contain video only: student, timestamped response, and untimed correction audio tracks are removed. Folder-imported student videos have their audio removed in place during preparation; teacher source recordings retain their audio. Preview still plays both in real time. Written feedback and reusable clip subtitles are burned into exported MP4s as on-screen captions (hard subs). A clip subtitle is the caption while that clip is on screen. Private instructor notes stay out of exports. The interactive HTML ZIP is still supported by `/api/export` with `format: "zip"`, but the Export buttons now render MP4.

Exports use a temporary H.264 student copy at CRF 26 to reduce student picture detail, while teacher clips enter the section render at CRF 20. The sections are padded to a shared frame size and joined at CRF 20 with their timestamp overlays. For written-only feedback with no attached correction videos, student footage is also reduced to a maximum height of 720 pixels, preserving its aspect ratio with an even width for H.264. Smaller sources are not enlarged. Captions are rendered after this resizing and compression, at the final export resolution, so the text stays clear in the CRF 20 output. Exports with correction videos keep the resolution-aware layout above. If the student's audio track lasts longer than its video track, the last student picture is held through the file's duration so feedback near the end remains visible. Export remains 30 fps and contains no audio track. The extra preparation pass adds export time; its temporary file is removed on success or failure. Original recordings are unchanged.

Long unspaced feedback wraps within the caption width in both preview and exported MP4s, including narrow portrait videos. Exports break oversized words using the final frame width and caption margins; ordinary word wrapping and explicit line breaks are preserved. If Pillow and Arial are available, export uses font measurements to fit more characters per line; otherwise a conservative character-width budget prevents clipping without requiring extra Python packages.

An empty feedback item must be completed or removed before the review is ready. A complete review with no section comments can also be marked ready.

### Source and output folders

Each browser window keeps its own selected folder, video, and playback position, including across reloads. You can edit originals in one window and browse their `evaluated` folder in another. Evaluated folders are read-only views: they do not import videos into the shared workspace or change its revision. Their video lists refresh every two seconds while visible and when you return to the window. New exports and renamed older versions appear automatically. Reviews and the reusable library remain shared; simultaneous edits in two editing windows still use save-conflict protection.

**Browse for video** (`B`) is in the top bar. Still opens the system folder picker on the computer running the app. Choose a folder and confirm; supported videos directly inside that folder load into the current assignment. The `data` working folder and all folders inside it cannot be selected; choose the parent folder containing the original videos. Subfolders are not scanned. Choosing the same folder again skips videos already imported into that assignment. Student videos are referenced directly, without copying them into the media folder. With FFmpeg and FFprobe available, MP4/MOV/M4V files that need preparation are replaced in place with verified silent H.264 video, keeping the same filename. Removing audio permanently changes that source file. Compatible H.264 video is remuxed without reencoding. A temporary file under the source folder’s `data/temp/` is verified before replacing the source; preparation failures leave the source intact. Other incompatible containers need one converted playback MP4 under `data/media/`, without a second raw copy. Browser file uploads still require a managed copy because the browser does not expose their original path. Use http://127.0.0.1/ on the host computer for Browse for video; LAN browsers cannot open the host folder picker.

Windows uses its native file dialog; macOS uses its native chooser through the built-in `osascript` command and does not need Tkinter. Linux uses Tkinter.

Reviewed videos are saved in an `evaluated` folder next to the source video, with the same file name. For example, `C:\Classes\Week 1\Student.mp4` produces `C:\Classes\Week 1\evaluated\Student.mp4`. A later export keeps that name and renames the previous file to `Student (1).mp4`, then `Student (2).mp4`, and so on. Export starts immediately and finishes in the background; one export runs at a time. A later **Browse for video** does not import those rendered files as new submissions. Each submission remembers its own source video, so changing the folder setting does not redirect its later exports. Submissions imported with the ordinary file picker use the selected source folder when they have no original path. Earlier submissions without a saved source use the currently selected folder, or `data/exports/` if none is selected. The export message shows the actual save location.

The folder setting survives restarting the app. In LAN mode these paths belong to the host computer. Previously imported folder videos keep their own output locations.

Import failures and student playback failures are saved in the source video folder’s `data/errors.log` (or in the app’s `data/media/` when no source folder is known). This readable JSON log keeps one entry per file with the latest timestamp, message, and failure reason. Retrying a failed file updates its entry instead of appending duplicates. If the folder cannot be written, Still reports that the log could not be saved. With FFmpeg available, folder-imported MP4/MOV/M4V student files are prepared in place without audio, avoiding unsupported Apple spatial audio. Compatible H.264 video is remuxed without reencoding. Uploaded teacher playback copies and trimmed clips also omit audio, while their original recordings remain available. Existing library copies are unchanged until reimported.

#### Before restoring audio support: Apple spatial audio

On October 21, 2026, imports of `Ashwini Sirur_1559995_218314124.mov` and `Lorelei Hurst_1490785_219164415.mov` failed because their MOV files contained both ordinary AAC audio and an additional Apple Positional Audio Codec track (`apple_apac`). The installed FFmpeg could inspect these files but could not decode `apple_apac`. Mapping every audio track with `-map 0:a?` caused the entire video conversion to fail with `Decoding requested, but no decoder found for: apple_apac`.

The current workaround maps only the video track and disables audio with `-an`; both affected videos passed full conversion and decode checks with this approach. Before reintroducing audio, pay special attention to Apple/iPhone MOV files with spatial audio: inspect individual tracks and the installed FFmpeg's decoder support, select a supported track such as AAC rather than mapping all audio tracks, and keep video import working when audio is unsupported. Test ordinary AAC, AAC plus `apple_apac`, unsupported-audio-only, and silent inputs. Do not assume the first audio track is always supported. Folder-based student preparation intentionally removes source audio in place. Keep an external backup beforehand if that audio is needed for future work. Teacher originals are still preserved.

### Reusable recordings

While previewing a recording, add optional comma-separated **Tags** and a **Clip title**. Choosing **Use this clip** attaches the recording and returns to review. Tagged recordings are also saved to the searchable clip shelf. If you leave the title blank, the tags become its title. Search those tags through **Find a saved clip** next time.

For a recording without tags, open the feedback panel and choose **Save to library** on that clip. It asks for a title and optional tags, aliases, and a subtitle. **Edit title and tags** updates a clip that is already on the shelf. Inbox clips do not appear in normal search until titled.

Import prerecorded reference clips from the shelf. Favorites and recent use provide fast recall. Editing metadata does not change student notes. Replacing a library video creates a new version; existing feedback retains its original attachment. Archiving hides a clip from normal search and preserves earlier feedback. Deleting a clip moves its video into the shared library’s `deleted files` folder, removes it from the shelf, and removes it from student feedback. On this computer, Import clip will not open a folder named `deleted files`, and a video from that folder cannot be added to the shelf.

Choose **Clean up evaluated reviews** in the teacher response library to reclaim working storage after exporting. Select the reviews to clean up, then confirm. Cleanup verifies that each evaluated MP4 still exists and matches the saved feedback. Reviews with drafts, changed feedback, missing exports, or active export/tracking jobs cannot be cleaned. Older exports made before cleanup verification was added must be exported again first.

Cleanup permanently removes the selected reviews’ managed student video copies, personal correction recordings (including unused raw parents), thumbnails, and tracking videos. It keeps the evaluated MP4, feedback timestamps, written subtitles, and captions copied from linked library clips. Reusable library clips, media needed by other reviews, and original files outside managed storage are preserved. Cleaned reviews become read-only, with an **Open evaluated video** link; their timestamp buttons still show the saved text. Private instructor notes are removed. Cleanup cannot be undone, and it does not empty the separate `deleted files` folder.

<!-- Mark start / end shortcuts temporarily disabled: I / O. -->

### Controls

| Action | Keyboard |
| --- | --- |
| Play / pause | Space |
| Fine seek (0.1 seconds; not exact frame stepping) | Left / Right |
| Seek one second | Shift+Left / Shift+Right |
| Add feedback | M |
| Recorder / library | R / F |
| Previous / next feedback | P / N |
| Previous / next submission video | [ / ] |
| Browse for video | B |
| Undo non-text edit | Ctrl+Z / Cmd+Z |
| Menus | Arrows, Enter, Tab, Escape |

Left/Right pauses and steps the video by 0.1 seconds; Shift+Left/Right steps by one second. These keys keep working while Student preview is checked and while the main timeline is focused. When a correction video itself is focused, its arrow keys move that window instead. A manual step outside a loop exits the loop. Customize letter shortcuts under **Controller & shortcuts**. Normal text entry retains its native editing keys.

### Controller and sofa setup

Connect a gamepad and press a button with the app focused. A neutral controller is required before commands are accepted. The default mapping uses the standard physical arrangement: lower face button for play/select, right for back, left for feedback actions, upper for the shelf, shoulders for start/end marking, triggers for seeking, direction pad/stick for navigation, and Menu for server status.

**Controller setup** shows the detected device and lets you remap buttons or select Xbox/PlayStation/physical-position hints. The app ignores resting stick movement and does not turn a held button into a second action when a dialog changes. Controller commands are suspended while the page is unfocused; camera recording is preserved if the controller disconnects. Keyboard and visible controls remain available.

The software mapping can be tested with simulated input; your actual controller/OS/browser combination still requires a physical test. Pairing and camera permission are ordinary OS/browser actions. No controller hardware is assumed to have been connected during development.

Place the camera facing the sofa, not merely beside a distant TV. Use the live preview to confirm the whole signing space. **Mirror preview only** changes the preview, not the saved recording orientation. Microphone audio is optional and off by default.

## Demo media

`student-assignments/manifest.json` records the selected public sources, creator attribution, excerpt timestamps, and licensing notes. These are demonstration/practice assets, not submissions by your enrolled students and not pregraded examples. They are downloaded for local testing, not published or redistributed by this app.

On startup, available demo files are copied into managed storage and seeded once into a clearly labeled demo assignment. These demos act as student submissions and do not populate the teacher response library. Teacher responses are imported or recorded separately. Previously seeded copies of student demos are removed from the library while existing feedback attachments remain playable. Downloads are reproducible using the helper documented in `student-assignments/README.md`.

## Storage and backups

See [STORAGE_AND_CLEANUP.md](STORAGE_AND_CLEANUP.md) for the detailed storage contract, source-audio changes, cleanup safeguards, migration behavior, and validation results.

Working files are kept with each source video folder:

- `<source>/data/media/`: personal correction recordings, sidebar thumbnails, tracking videos, browser-uploaded submissions, and compatible playback files only when the source container requires conversion. Folder-imported MP4/MOV student videos are used directly. Opening an assignment folder also moves its older working media and thumbnails out of application storage, including assets with an explicitly saved application-storage path.
- `<source>/data/temp/`: partial exports, caption files, and temporary renders; completed jobs remove their temporary files.
- `<source>/data/review.json`: assignment details, feedback timestamps, subtitles, and asset locations for that source folder. Cleanup updates this record with the retained text.
- `<source>/data/errors.log`: the latest load/playback error for each file.
- `<source>/evaluated/`: completed evaluated MP4s. ZIP snapshots remain directly in the source folder.

Opening an `evaluated` folder is view-only and does not create a `data/` subfolder there. Playback thumbnails and error logs use the app's shared storage; source preparation, working-file migration, and source-folder feedback records are skipped.

The app’s `data/review.sqlite3` stays as the small shared workspace index and session settings. Reusable clips are shared across all source folders in `data/library/media/`, with deleted shared clips in `data/library/deleted files/`. Saving a personal recording to the library moves its managed files there. Working media for submissions without any known source folder and demo files use the app’s `data/media/` fallback. Once a source folder is selected, new working media goes into that source’s `data/`; opening a source folder also moves its existing legacy working media out of the app’s media folder. Folder-imported MP4/MOV student files stay in their original location; audio removal and codec preparation replace them in place after verification. Existing legacy copies remain until cleanup; new folder imports reference the source directly. A source folder must be connected and writable; unavailable storage is reported rather than silently redirecting new media back into the app.

The reusable teacher library is tracked in Git: `data/library/media/` contains its clips and thumbnails, and `data/library/catalog.json` preserves titles, tags, aliases, subtitles, and asset identifiers without local filesystem paths. After changing the library, stop the app and run `python3 scripts/snapshot_library.py`, then commit and push `data/library/`. Refreshing the catalog does not commit or upload anything automatically. Student reviews, the shared SQLite database, working media, exports, and deleted files remain ignored. The catalog is a portable library record; the app still reads its SQLite database and does not automatically import the catalog on a fresh clone.

Stop the server before backing up both the app’s `data/` (shared index and library) and each source folder (working files, feedback record, and evaluated videos). The source-folder JSON is a readable backup record; the app still uses its shared SQLite index to reopen reviews. Copying only the database is insufficient. Use `--data <directory>` for a different shared workspace location. Removing a feedback attachment does not delete its media or library source. Deleting a library clip moves its video into `deleted files/` and detaches it from student feedback. Archive hides a clip without moving its file.

Only one active editing window is supported. Revision checks reject a stale window's save instead of silently overwriting newer work; reload that window after preserving any unsaved notes. Camera recordings are saved when **Use this clip** succeeds, not merely when Stop is pressed. Do not close the app while accepting a recording or while its save is pending.

## Verification

Windows:

```powershell
python -m unittest discover -s tests -v
```

macOS/Linux:

```sh
python3 -m unittest discover -s tests -v
```

JavaScript and browser tests on either platform require Node.js 20 or newer:

```sh
npm install
npx playwright install chromium
npm run test:core
npm run test:captions
npm run test:ui
npm run test:cleanup
npm run test:inplace
```

Python tests cover persistent state, invalid/missing media, ready-state validation, stale-write protection, student-specific exports, private-note exclusion, script escaping, clip-version retention, and HTTP range serving. Node tests cover metadata search and signed-feedback completion. Browser tests use an isolated headless Chrome profile and a fake test camera, not the user's real webcam; they exercise actual recording, saving, trimming, reuse, student preview, export, reload, and controller event behavior.

Browser tests use Playwright's bundled Chromium by default. Set `ASL_TEST_BROWSER` to a browser executable to override it, or `ASL_TEST_NODE_MODULES` to an existing Node module directory containing Playwright. Python is detected from `.venv` or PATH; `ASL_TEST_PYTHON` overrides it, followed by `ASL_PYTHON`. FFmpeg and FFprobe must be on PATH for browser tests and media integration tests. OpenCV and MediaPipe are optional for the tracking integration tests; tests requiring missing media/tracking tools or native Windows APIs are skipped. Browser test media and screenshots belong to `test-results/`, separate from normal `data/`.

The optional Cursor Git hook also requires Node.js 20+. Its bootstrap discovers Python on either platform before dispatching to the existing PowerShell or Bash hook.

## Implementation status and limits

- Delivered as a local Python server plus a browser application, not an installer or cloud service.
- Setup/import and metadata editing suit the laptop; ordinary review actions suit the sofa.
- Playback fine-seek is explicitly time-based; exact frame stepping is not claimed.
- Full-screen student playback uses browser full screen; the sofa layout retains feedback controls below the video.
- Controller support uses the browser Gamepad API and user remapping. Physical hardware compatibility must be confirmed during the pilot.
- HDMI/camera positioning, actual webcam quality, OS permissions, and student viewing devices require hands-on validation.
- LMS integration, direct sending, multi-instructor editing, institutional library sharing, and formal rubric grading remain deferred as in the PRD.
