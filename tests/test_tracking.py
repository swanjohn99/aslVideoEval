import importlib.util
import json
import tempfile
import threading
import time
import unittest
import urllib.request
from pathlib import Path
from unittest.mock import patch

from asl_review.server import Server
from asl_review.store import ReviewError, Store, identifier
from asl_review.tracking import TrackingError, draw_overlay, render_tracking_video, tracking_installed


class TrackingTests(unittest.TestCase):
    def setUp(self):
        self.test_root = Path(__file__).resolve().parents[1] / "test-results" / "backend"
        self.test_root.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(prefix="track-", dir=self.test_root)
        self.store = Store(self.temporary.name, seed=False)
        self.video = self.asset()

    def tearDown(self):
        jobs = self.store.tracking_jobs
        for _ in range(100):
            with jobs.lock:
                if not jobs.running and not jobs.queue:
                    break
            time.sleep(0.02)
        assert Path(self.temporary.name).resolve().is_relative_to(self.test_root.resolve())
        self.temporary.cleanup()

    def asset(self, duration=10):
        key = identifier()
        (self.store.media / (key + ".mp4")).write_bytes(b"original-video-bytes")
        meta = {"id": key, "filename": key + ".mp4", "original": key + ".mp4", "name": "student", "duration": duration, "kind": "submission", "thumbnail": None}
        with self.store.connection() as db:
            db.execute("INSERT INTO assets VALUES (?, ?)", (key, json.dumps(meta)))
        return key

    def wait_for(self, asset_id, statuses):
        status = {}
        for _ in range(100):
            status = self.store.tracking_status(asset_id)
            if status["status"] in statuses:
                return status
            time.sleep(0.02)
        self.fail(f"timed out waiting for {statuses}: {status}")

    @unittest.skipUnless(importlib.util.find_spec("cv2") and importlib.util.find_spec("numpy"), "OpenCV and NumPy are optional tracking dependencies")
    def test_points_are_drawn_for_fingertips_and_mouth(self):
        cv2 = __import__("cv2")
        numpy = __import__("numpy")
        frame = numpy.zeros((200, 200, 3), numpy.uint8)
        hand = [(0.0, 0.0)] * 21
        hand[8] = (0.5, 0.5)
        face = [(0.0, 0.0)] * 10
        face[3] = (0.25, 0.25)
        draw_overlay(frame, [hand], face, hand_connections=[(0, 8)], lip_connections=[(0, 3)])
        self.assertGreater(int(frame[100, 100, 2]), 200)
        self.assertGreater(int(frame[50, 50, 2]), 200)
        self.assertEqual(int(frame[100, 100, 2]), int(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)[100, 100, 0]))

    def test_job_finishes_in_the_background_and_serves_the_video(self):
        def fake(source, destination, on_progress=None, ffmpeg=None, points_destination=None):
            self.assertEqual(source.read_bytes(), b"original-video-bytes")
            self.assertIsNotNone(points_destination)
            on_progress(0.4)
            destination.write_bytes(b"tracked-video-bytes")
            points_destination.write_bytes(b"points-video-bytes")

        with patch("asl_review.store.tracking_installed", return_value=True), patch("asl_review.tracking.render_tracking_video", side_effect=fake):
            started = self.store.start_tracking(self.video)
            self.assertIn(started["status"], ("running", "ready"))
            status = self.wait_for(self.video, {"ready"})
        self.assertTrue(status["ready"])
        self.assertTrue(status["points_ready"])
        self.assertEqual(status["url"], f"/media/{self.video}/tracking")
        self.assertEqual(status["points_url"], f"/media/{self.video}/tracking-points")
        self.assertEqual(self.store.media_path(self.video).read_bytes(), b"original-video-bytes")
        self.assertEqual((self.store.media / f"{self.video}-tracking.mp4").read_bytes(), b"tracked-video-bytes")
        self.assertEqual((self.store.media / f"{self.video}-tracking-points.mp4").read_bytes(), b"points-video-bytes")
        server = Server(("127.0.0.1", 0), self.store)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{server.server_port}/media/{self.video}/tracking") as response:
                self.assertEqual(response.status, 200)
                self.assertEqual(response.read(), b"tracked-video-bytes")
            with urllib.request.urlopen(f"http://127.0.0.1:{server.server_port}/media/{self.video}/tracking-points") as response:
                self.assertEqual(response.status, 200)
                self.assertEqual(response.read(), b"points-video-bytes")
            with urllib.request.urlopen(f"http://127.0.0.1:{server.server_port}/api/tracking/{self.video}") as response:
                body = json.load(response)
                self.assertTrue(body["ready"])
                self.assertTrue(body["points_ready"])
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_a_running_job_is_not_started_twice(self):
        started = threading.Event()
        release = threading.Event()
        calls = []

        def fake(source, destination, on_progress=None, ffmpeg=None, points_destination=None):
            calls.append(source)
            started.set()
            release.wait(2)
            destination.write_bytes(b"once")
            points_destination.write_bytes(b"points-once")

        with patch("asl_review.store.tracking_installed", return_value=True), patch("asl_review.tracking.render_tracking_video", side_effect=fake):
            self.store.start_tracking(self.video)
            self.assertTrue(started.wait(2))
            again = self.store.start_tracking(self.video)
            self.assertEqual(again["status"], "running")
            self.assertFalse(again["ready"])
            release.set()
            self.wait_for(self.video, {"ready"})
        self.assertEqual(len(calls), 1)

    def test_failure_is_reported_and_original_stays(self):
        def fake(source, destination, on_progress=None, ffmpeg=None, points_destination=None):
            raise TrackingError("The tracking models could not be downloaded. Check the internet connection and try again.")

        with patch("asl_review.store.tracking_installed", return_value=True), patch("asl_review.tracking.render_tracking_video", side_effect=fake):
            self.store.start_tracking(self.video)
            status = self.wait_for(self.video, {"error"})
        self.assertFalse(status["ready"])
        self.assertFalse(status["points_ready"])
        self.assertIn("downloaded", status["error"])
        self.assertFalse((self.store.media / f"{self.video}-tracking.mp4").exists())
        self.assertFalse((self.store.media / f"{self.video}-tracking-points.mp4").exists())
        self.assertEqual(self.store.media_path(self.video).read_bytes(), b"original-video-bytes")

    def test_long_video_and_missing_packages_are_rejected(self):
        long_video = self.asset(duration=901)
        with patch("asl_review.store.tracking_installed", return_value=True):
            with self.assertRaisesRegex(ReviewError, "15 minutes"):
                self.store.start_tracking(long_video)
        with patch("asl_review.store.tracking_installed", return_value=False):
            with self.assertRaisesRegex(ReviewError, "requirements.txt"):
                self.store.start_tracking(self.video)

    @unittest.skipUnless(tracking_installed() and __import__("shutil").which("ffmpeg"), "tracking dependencies")
    def test_cpu_tracker_writes_a_playable_video(self):
        import subprocess
        source = self.store.media_path(self.video)
        subprocess.run(
            [self.store.ffmpeg, "-y", "-f", "lavfi", "-i", "color=c=gray:s=160x120:d=0.2", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(source)],
            check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30,
        )
        destination = self.store.media / f"{self.video}-tracking.mp4"
        points = self.store.media / f"{self.video}-tracking-points.mp4"
        render_tracking_video(source, destination, ffmpeg=self.store.ffmpeg, points_destination=points)
        for path in (destination, points):
            probe = subprocess.run(
                [self.store.ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30, text=True,
            )
            self.assertGreater(float(probe.stdout.strip()), 0)
        cv2 = __import__("cv2")

        def mean(path):
            capture = cv2.VideoCapture(str(path))
            ok, frame = capture.read()
            capture.release()
            self.assertTrue(ok)
            return float(frame.mean())

        self.assertGreater(mean(destination), 80)
        self.assertLess(mean(points), 40)


if __name__ == "__main__":
    unittest.main()
