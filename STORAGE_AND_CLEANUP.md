# Source storage, in-place preparation, and evaluated-review cleanup

This change reduces persistent student-video duplication and makes the lifetime
of working media explicit. It also changes the treatment of source audio.

## Student videos and source audio

**Browse for video** imports a server-side file path. New folder imports reference
that student file directly rather than retaining another full raw video in the
media directory. Asset IDs remain UUIDs; the source filename is not used as an
asset identifier.

With FFmpeg and FFprobe available, MP4, MOV, and M4V files that need preparation
are prepared in place. The conversion maps only the first video stream and uses
`-an`, avoiding unsupported Apple `apple_apac` audio decoding. This removes **all
source audio**, including ordinary AAC audio. There is no persistent audio backup.
Keep an external backup before importing if the original audio is needed.

Compatible H.264 video is remuxed without reencoding. Other video codecs are
converted to browser-compatible H.264. Preparation writes a temporary file under
the source's `data/temp/`, verifies readable video dimensions, positive duration,
and absence of audio, then atomically replaces the source under the same name.
The app checks that the source identity, size, and modification time did not
change during preparation. Encoding or verification failures leave it intact.
Silent H.264 files are not rewritten on subsequent imports.

Files under an `evaluated` directory are read-only and bypass source preparation.
Opening these folders does not create a `data/` subfolder or write feedback
records there. Playback thumbnails and error logs use the app's shared storage,
and working-file migration is skipped.
Other incompatible containers may need one converted MP4 playback file; their raw
source is not copied into managed storage. Without media tools, source files are
referenced without preparation. Ordinary browser uploads still need managed
files because the browser does not expose their original filesystem path.

Previously imported managed copies continue to work. They are not automatically
replaced with direct-source references or deleted by the storage migration.

## Storage ownership

Each source folder contains:

- `data/media/`: personal corrections, thumbnails, tracking results, browser
  uploads, and playback conversions when required.
- `data/temp/`: partial exports, subtitle files, intermediate renders, and
  cleanup staging directories.
- `data/review.json`: a readable assignment, feedback, and asset-location record.
- `data/errors.log`: the most recent import/playback failure for each file.
- `evaluated/`: completed evaluated MP4s. ZIP exports remain in the source folder.

The app retains the shared SQLite workspace index and session preferences. One
reusable teacher library is shared across classes in the app's
`data/library/media/`. Saving a personal response to that library relocates its
managed files there when media jobs are idle. Source-folder JSON records are
readable backups; the app still uses SQLite to reopen reviews.

Opening a source folder migrates its associated legacy working files out of the
app's shared media directory. Existing library clips are organized under the
shared library. Migration defers during active export/tracking jobs, and the UI
asks the instructor to reopen the folder afterward. Each asset records its media
directory, so changing the selected class folder does not redirect older assets.

Disconnected or unwritable known source folders produce an error rather than
silently storing new student media in the app directory. Submissions with no
known source folder and demo media retain the app-local fallback.

## Manual cleanup

**Clean up evaluated reviews**, in the library and Menu, lists reviews and their
eligibility. The instructor explicitly selects reviews and confirms removal.
Cancellation does not change their files.

Cleanup requires an Exported review and a server-recorded fingerprint matching
its current feedback, correction, and linked library subtitle text. Its evaluated
MP4 must still exist and be nonempty. Older exports without a verification record
must be exported again. Stale workspace revisions and active export/tracking jobs
prevent cleanup.

Cleanup retains the evaluated MP4, feedback timestamps, written subtitles, linked
clip captions, and whole-response subtitle. It removes private instructor notes,
detaches correction media, and marks the review read-only. The retained text can
still be selected and copied; the evaluated video remains accessible by a link.

Removal targets only UUID-owned managed derivatives. **It never deletes the
student's direct source file.** Reusable library assets and media referenced by
other unfinished reviews are protected. Unused raw parents of trimmed personal
recordings can be removed too. The separate `deleted files` folders are not emptied.

Files first move into staging on their own filesystem. A staging or database
failure restores moved files; permanent removal follows the database commit.
If deletion after commit fails, the app reports the staging directory that still
needs removal. An abrupt process or machine failure can leave staged files;
there is no automatic crash-recovery promise.

## Validation

Python tests cover direct references, unchanged compressed H.264 video content,
in-place MP4/MOV audio removal, preparation failure, read-only evaluated inputs,
source-folder isolation, legacy migration, shared-library retention, cleanup
rollback, and retention of timestamps and subtitle text. Browser tests exercise
actual direct MP4/MOV playback and the cleanup dialog's selection, cancellation,
confirmation, read-only records, evaluated-video access, and reload behavior.

Run `npm run test:inplace` and `npm run test:cleanup` with the documented Playwright
and media-tool dependencies. Test fixtures are generated separately from the
user's source recordings.

Validation before this push: all 18 focused Python cleanup/storage/in-place
tests, 28 source-folder tests, 23 Node tests, and both browser flows passed.
The complete Python suite ran 160 tests with 3 skips, but remains non-green in
two test methods observed during this work:

- `test_existing_student_demos_leave_library_without_losing_review` compares
  submissions against an expected value without the derived
  `evaluated_export_count` field.
- `test_final_feedback_survives_student_video_track_ending_before_audio` reports
  three subtest errors when feedback timestamps extend past the registered video
  duration after audio stripping.

These are recorded limitations; the focused passing checks do not imply that
the entire regression suite passed.
