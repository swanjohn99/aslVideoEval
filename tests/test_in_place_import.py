from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from asl_review.store import ReviewError, Store, identifier, media_tool


class InPlaceImportTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name).resolve()
        self.source = self.root / "Class"
        self.source.mkdir()
        self.store = Store(self.root / "app", seed=False)

    def tearDown(self):
        self.temporary.cleanup()

    def test_without_media_tools_sources_are_referenced_without_copying(self):
        self.store.ffmpeg = self.store.ffprobe = None
        source = self.source / "Student.mp4"
        source.write_bytes(b"source content")
        asset = self.store.import_student_source(source)
        self.assertTrue(asset["direct_source"])
        self.assertEqual(self.store.media_path(asset["id"]), source)
        self.assertEqual(list((self.source / "data" / "media").iterdir()), [])
        source.unlink()
        with self.assertRaisesRegex(ReviewError, "source video is unavailable"):
            self.store.media_path(asset["id"])

    @unittest.skipUnless(media_tool("ffmpeg") and media_tool("ffprobe"), "Requires FFmpeg and FFprobe")
    def test_mp4_and_mov_audio_is_removed_in_place_without_reencoding_video(self):
        for suffix in (".mp4", ".mov"):
            with self.subTest(suffix=suffix):
                source = self.fixture(suffix)
                original = source.read_bytes()
                video_hash = self.video_hash(source)
                asset = self.store.import_student_source(source)
                self.assertEqual(self.store.media_path(asset["id"]), source)
                self.assertEqual(self.store.media_path(asset["id"], thumbnail=True).parent,
                                 self.source / "data" / "media")
                self.assertEqual(list(self.store.media.iterdir()), [])
                self.assertNotEqual(source.read_bytes(), original)
                self.assertFalse(self.store.probe(source)["has_audio"])
                self.assertEqual(self.video_hash(source), video_hash)
                self.assertEqual(source.name, "Student" + suffix)
                self.assertEqual(list((self.source / "data" / "temp").iterdir()), [])
                self.assertFalse(any(path.suffix.lower() in {".mp4", ".mov"} for path in (self.source / "data" / "media").iterdir()))
                prepared = source.read_bytes()
                self.store.import_student_source(source)
                self.assertEqual(source.read_bytes(), prepared, "A silent H.264 source is not rewritten again")

    @unittest.skipUnless(media_tool("ffmpeg") and media_tool("ffprobe"), "Requires FFmpeg and FFprobe")
    def test_failed_preparation_preserves_source_and_removes_partial(self):
        source = self.fixture(".mp4")
        original = source.read_bytes()

        def fail(source, destination, **kwargs):
            destination.write_bytes(b"unfinished")
            raise ReviewError("test encode failure")

        with patch.object(self.store, "encode", side_effect=fail):
            with self.assertRaisesRegex(ReviewError, "encode failure"):
                self.store.import_student_source(source)
        self.assertEqual(source.read_bytes(), original)
        self.assertEqual(list((self.source / "data" / "temp").iterdir()), [])
        self.assertEqual(self.store.read()["assets"], [])

    @unittest.skipUnless(media_tool("ffmpeg") and media_tool("ffprobe"), "Requires media tools")
    def test_evaluated_source_is_never_modified(self):
        source = self.fixture(".mp4")
        evaluated = self.source / "evaluated"
        evaluated.mkdir()
        source = source.rename(evaluated / source.name)
        original = source.read_bytes()
        asset = self.store.import_student_source(source)
        self.assertTrue(asset["direct_source"])
        self.assertTrue(asset["has_audio"])
        self.assertEqual(source.read_bytes(), original)
        self.assertEqual(self.store.asset_media_directory(asset["id"]), self.store.media)
        self.assertTrue(asset["thumbnail"])
        self.assertTrue((self.store.media / asset["thumbnail"]).is_file())
        self.assertEqual(list(evaluated.iterdir()), [source])

    @unittest.skipUnless(media_tool("ffmpeg") and media_tool("ffprobe"), "Requires FFmpeg and FFprobe")
    def test_cleanup_and_export_keep_the_direct_source(self):
        source = self.fixture(".mp4")
        asset = self.store.import_student_source(source)
        workspace = self.store.read()
        assignment = identifier()
        review_id = identifier()
        workspace["state"]["assignments"] = [{"id": assignment, "title": "Practice"}]
        workspace["state"]["submissions"] = [{"id": review_id, "assignment_id": assignment,
            "asset_id": asset["id"], "name": "Student", "status": "Ready", "position": 0,
            "feedback": [{"id": identifier(), "start": 0, "end": .3, "category": "General feedback",
                          "purpose": "Correction", "note": "Keep practicing.", "clips": []}]}]
        self.store.save(workspace["state"], workspace["revision"])
        export = self.store.export(review_id)
        self.assertTrue(Path(export["saved_path"]).is_file())
        silent_source = source.read_bytes()
        result = self.store.cleanup_reviews([review_id], self.store.read()["revision"])
        self.assertEqual(source.read_bytes(), silent_source)
        self.assertEqual(result["removed_files"], 1, "Only the generated thumbnail is removed")
        self.assertEqual(result["state"]["submissions"][0]["feedback"][0]["note"], "Keep practicing.")

    def fixture(self, suffix):
        source = self.source / ("Student" + suffix)
        result = self.store.command([self.store.ffmpeg, "-nostdin", "-v", "error", "-y",
            "-f", "lavfi", "-i", "color=c=blue:s=160x120:r=30", "-f", "lavfi", "-i", "sine=frequency=440",
            "-t", "0.5", "-c:v", "libx264", "-c:a", "aac", str(source)])
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        return source

    def video_hash(self, source):
        result = self.store.command([self.store.ffmpeg, "-v", "error", "-i", str(source),
                                     "-map", "0:v:0", "-c:v", "copy", "-f", "hash", "-hash", "sha256", "-"])
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        return result.stdout


if __name__ == "__main__":
    unittest.main()
