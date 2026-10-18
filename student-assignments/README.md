# Local ASL demo references

Three real downloaded instructional videos are listed in `manifest.json`. They act as simulated student submissions in the assignment folder for practicing the teacher review workflow. They are not automatically added to the teacher response library. Keep their demo labels and creator attribution; the original instructors are not actual enrolled students.

| File | Bytes | Duration | Video | Audio |
| --- | ---: | ---: | --- | --- |
| lifeprint-story01-source.mp4 | 1650885 | 33.576054 s | H.264, 640 x 360, yuv420p | AAC |
| lifeprint-story02a-source.mp4 | 1233082 | 32.532533 s | H.264, 480 x 360, yuv420p | None in source |
| lifeprint-like-learning-sign-source.mp4 | 270062 | 3.003 s | H.264, 1280 x 720, yuv420p | Video-only download |

Durations, sizes, and codecs were checked with ffprobe. These are complete short clips; source_start and source_end are seconds in the original source. The third clip is intentionally a brief sentence model suitable for replay and frame review, rather than a longer student-style narrative.

## Attribution and sources

- Story 1: Dr. William G. Vicars / ASL University (Lifeprint.com). [Lesson 1](https://www.lifeprint.com/asl101/lessons/lesson01.htm) explicitly links the [direct MP4](https://www.lifeprint.com/asl101/topics/videos/s/story01.mp4). Its introduction is a model practice story; details are not evidence of an actual submission.
- Story 2.A: Dr. William G. Vicars / ASL University (Lifeprint.com). [Story 2.A creator page](https://www.lifeprint.com/asl101/pages-signs/02/story-02a.htm) embeds the [direct MP4](https://www.lifeprint.com/asl101/videos/story-02a.mp4). [Lesson 2](https://www.lifeprint.com/asl101/lessons/lesson02.htm) describes its stories as made up.
- YOU LIKE LEARN SIGN?: YouTube uploader `Signs`, linked by Dr. William Vicars / ASL University curriculum. [Creator curriculum page](https://www.lifeprint.com/asl101/pages-signs/01/you-like-learn-sign.htm) embeds [this YouTube video](https://www.youtube.com/watch?v=8cg8zrhEy0M). The downloader reported that title and uploader; a separate individual performer identity was not established.

No open license or permission to redistribute was established. Public availability is not an open-license claim. Keep these files local, retain attribution, and do not publish, commit for distribution, or upload elsewhere.

## Download commands

Run from the repository root with network access authorized. On Windows:

The reproducible helper reads these same three URLs from the manifest, skips existing nonempty MP4 files, and downloads missing files without overwriting existing assets:

```powershell
python scripts/download_demos.py
```

On macOS/Linux:

```sh
python3 scripts/download_demos.py
```

Use `--yt-dlp PATH` to override the detected executable. It uses yt-dlp in PATH on either platform, with an additional Windows fallback at `C:\Program Files\yt-dlp\yt-dlp.exe`. FFmpeg must also be on PATH. The equivalent individual Windows commands are:

```powershell
& 'C:\Program Files\yt-dlp\yt-dlp.exe' --no-playlist --no-progress -o 'student-assignments/lifeprint-story01-source.%(ext)s' 'https://www.lifeprint.com/asl101/topics/videos/s/story01.mp4'
& 'C:\Program Files\yt-dlp\yt-dlp.exe' --no-playlist --no-progress -o 'student-assignments/lifeprint-story02a-source.%(ext)s' 'https://www.lifeprint.com/asl101/videos/story-02a.mp4'
& 'C:\Program Files\yt-dlp\yt-dlp.exe' --no-simulate --no-playlist --no-progress -f 'bv[height<=720][vcodec^=avc1]' -o 'student-assignments/lifeprint-like-learning-sign-source.%(ext)s' 'https://www.youtube.com/watch?v=8cg8zrhEy0M'
```

The sandbox initially blocked DNS; downloads succeeded with authorized network escalation. YouTube warned about a missing JavaScript runtime, but the selected H.264 format downloaded successfully. No Site was registered or published. Only this directory was changed for the asset task.
