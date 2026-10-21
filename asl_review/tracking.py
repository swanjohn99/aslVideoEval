"""Offline fingertip and mouth points for a saved ASL video. CPU only."""

from __future__ import annotations

import os
import shutil
import subprocess
import threading
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "models"
HAND_URL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task"
FACE_URL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"
FINGERTIPS = (4, 8, 12, 16, 20)
_model_lock = threading.Lock()


class TrackingError(Exception):
    pass


def _clip_label(store, asset_id):
    name = " ".join(str(store.asset(asset_id).get("name") or "video").split())
    return name[:80] or asset_id[:8]


def tracking_installed():
    import importlib.util
    return importlib.util.find_spec("cv2") is not None and importlib.util.find_spec("mediapipe") is not None


def _download(url, destination):
    temporary = destination.with_suffix(".part")
    try:
        with urllib.request.urlopen(url, timeout=60) as response, temporary.open("wb") as handle:
            shutil.copyfileobj(response, handle)
        if temporary.stat().st_size < 100_000:
            raise TrackingError("The tracking model download was incomplete.")
        temporary.replace(destination)
    except TrackingError:
        temporary.unlink(missing_ok=True)
        raise
    except Exception as error:
        temporary.unlink(missing_ok=True)
        raise TrackingError("The tracking models could not be downloaded. Check the internet connection and try again.") from error


def model_file(name, url):
    MODELS.mkdir(parents=True, exist_ok=True)
    path = MODELS / name
    with _model_lock:
        if path.is_file() and path.stat().st_size > 100_000:
            return path
        _download(url, path)
    return path


def _topology():
    import mediapipe as mp
    vision = mp.tasks.vision
    hands = [(item.start, item.end) for item in vision.HandLandmarksConnections.HAND_CONNECTIONS]
    lips = [(item.start, item.end) for item in vision.FaceLandmarksConnections.FACE_LANDMARKS_LIPS]
    return hands, lips


def _pixel(point, width, height):
    x = min(width - 1, max(0, int(round(point[0] * width))))
    y = min(height - 1, max(0, int(round(point[1] * height))))
    return x, y


def draw_overlay(frame, hands, face, hand_connections=None, lip_connections=None):
    """Draw fingertip skeletons and mouth points onto a BGR frame."""
    import cv2
    if hand_connections is None or lip_connections is None:
        default_hands, default_lips = _topology()
        hand_connections = default_hands if hand_connections is None else hand_connections
        lip_connections = default_lips if lip_connections is None else lip_connections
    height, width = frame.shape[:2]
    radius = max(3, min(width, height) // 110)
    thickness = max(1, radius // 2)
    for hand in hands or []:
        for start, end in hand_connections:
            if start >= len(hand) or end >= len(hand):
                continue
            cv2.line(frame, _pixel(hand[start], width, height), _pixel(hand[end], width, height), (176, 198, 150), thickness, cv2.LINE_AA)
        for index, point in enumerate(hand):
            center = _pixel(point, width, height)
            if index in FINGERTIPS:
                cv2.circle(frame, center, radius + 1, (70, 160, 245), -1, cv2.LINE_AA)
            else:
                cv2.circle(frame, center, max(2, radius // 2), (214, 228, 196), -1, cv2.LINE_AA)
    if face:
        for start, end in lip_connections:
            if start >= len(face) or end >= len(face):
                continue
            cv2.line(frame, _pixel(face[start], width, height), _pixel(face[end], width, height), (180, 130, 220), thickness, cv2.LINE_AA)
        seen = {index for pair in lip_connections for index in pair}
        for index in seen:
            if index < len(face):
                cv2.circle(frame, _pixel(face[index], width, height), max(2, radius - 1), (215, 170, 245), -1, cv2.LINE_AA)
    font = max(0.45, min(width, height) / 720)
    origin = (12, max(22, int(28 * font)))
    cv2.putText(frame, "Fingertips", origin, cv2.FONT_HERSHEY_SIMPLEX, font, (0, 0, 0), 3, cv2.LINE_AA)
    cv2.putText(frame, "Fingertips", origin, cv2.FONT_HERSHEY_SIMPLEX, font, (70, 160, 245), 1, cv2.LINE_AA)
    mouth_origin = (12, origin[1] + max(18, int(26 * font)))
    cv2.putText(frame, "Mouth", mouth_origin, cv2.FONT_HERSHEY_SIMPLEX, font, (0, 0, 0), 3, cv2.LINE_AA)
    cv2.putText(frame, "Mouth", mouth_origin, cv2.FONT_HERSHEY_SIMPLEX, font, (215, 170, 245), 1, cv2.LINE_AA)
    return frame


def _points(landmarks):
    return [(point.x, point.y) for point in landmarks]


def _largest(groups):
    if not groups:
        return None

    def area(points):
        xs = [point.x for point in points]
        ys = [point.y for point in points]
        return (max(xs) - min(xs)) * (max(ys) - min(ys))

    return max(groups, key=area)


def _even(value):
    value = max(2, int(value))
    return value - (value % 2)


def _start_encoder(ffmpeg, source, destination, width, height, fps):
    process = subprocess.Popen(
        [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
         "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{width}x{height}", "-r", f"{fps:.5f}", "-i", "pipe:0",
         "-i", str(source), "-map", "0:v:0", "-map", "1:a?",
         "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-threads", "1",
         "-c:a", "aac", "-shortest", "-movflags", "+faststart", str(destination)],
        stdin=subprocess.PIPE, stderr=subprocess.PIPE,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )
    errors = []
    drain = threading.Thread(target=lambda bucket=errors, pipe=process: bucket.append(pipe.stderr.read()), daemon=True)
    drain.start()
    return process, errors, drain


def _finish_encoder(process, errors, drain):
    try:
        process.stdin.close()
    except BrokenPipeError:
        pass
    process.stdin = None
    code = process.wait(timeout=180)
    drain.join(timeout=5)
    if code != 0:
        detail = b"".join(errors).decode("utf-8", "replace").strip()
        if detail:
            print("Tracking encode failed: " + detail[-500:], flush=True)
        raise TrackingError("The tracking video could not be saved.")


def _release_encoder(process):
    if process is None:
        return
    if process.poll() is None:
        if process.stdin:
            try:
                process.stdin.close()
            except BrokenPipeError:
                pass
        process.kill()
        process.wait(timeout=10)
    if process.stderr:
        process.stderr.close()


def render_tracking_video(source, destination, on_progress=None, ffmpeg=None, points_destination=None):
    if not tracking_installed():
        raise TrackingError("Finger and mouth tracking needs MediaPipe and OpenCV. From the project folder run: pip install -r requirements.txt")
    ffmpeg = ffmpeg or shutil.which("ffmpeg")
    if not ffmpeg:
        raise TrackingError("FFmpeg is needed to save the tracking video. Install it and restart the app.")
    print("Tracking: loading hand and face models…", flush=True)
    import cv2
    import mediapipe as mp
    import numpy as np

    hand_path = model_file("hand_landmarker.task", HAND_URL)
    face_path = model_file("face_landmarker.task", FACE_URL)
    base = mp.tasks.BaseOptions
    vision = mp.tasks.vision
    hands = faces = capture = None
    encoders = []
    try:
        hands = vision.HandLandmarker.create_from_options(vision.HandLandmarkerOptions(
            base_options=base(model_asset_path=str(hand_path), delegate=base.Delegate.CPU),
            running_mode=vision.RunningMode.VIDEO,
            num_hands=2,
        ))
        faces = vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(
            base_options=base(model_asset_path=str(face_path), delegate=base.Delegate.CPU),
            running_mode=vision.RunningMode.VIDEO,
            num_faces=1,
        ))
        print("Tracking: models ready, reading frames", flush=True)
        capture = cv2.VideoCapture(str(source))
        if not capture.isOpened():
            raise TrackingError("This video could not be opened for tracking.")
        fps = capture.get(cv2.CAP_PROP_FPS) or 30
        fps = float(fps) if 1 <= fps <= 120 else 30.0
        total = int(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        ok, frame = capture.read()
        if not ok:
            raise TrackingError("This video has no frames to track.")
        src_h, src_w = frame.shape[:2]
        scale = min(1.0, 960 / max(src_w, src_h))
        width, height = _even(src_w * scale), _even(src_h * scale)
        destination.parent.mkdir(parents=True, exist_ok=True)
        if points_destination is not None:
            points_destination.parent.mkdir(parents=True, exist_ok=True)
        encoders.append(_start_encoder(ffmpeg, source, destination, width, height, fps))
        if points_destination is not None:
            encoders.append(_start_encoder(ffmpeg, source, points_destination, width, height, fps))
        previous = -1
        index = 0
        while ok:
            if frame.shape[1] != width or frame.shape[0] != height:
                frame = cv2.resize(frame, (width, height), interpolation=cv2.INTER_AREA)
            rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            image = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb))
            timestamp = max(previous + 1, int(index * 1000 / fps))
            previous = timestamp
            hand_result = hands.detect_for_video(image, timestamp)
            face_result = faces.detect_for_video(image, timestamp)
            face = _largest(face_result.face_landmarks)
            hand_points = [_points(item) for item in hand_result.hand_landmarks]
            face_points = _points(face) if face is not None else None
            draw_overlay(frame, hand_points, face_points)
            encoders[0][0].stdin.write(np.ascontiguousarray(frame).tobytes())
            if points_destination is not None:
                blank = np.zeros((height, width, 3), np.uint8)
                draw_overlay(blank, hand_points, face_points)
                encoders[1][0].stdin.write(np.ascontiguousarray(blank).tobytes())
            index += 1
            if on_progress and (index == 1 or index % 5 == 0):
                on_progress(index / total if total else 0)
            ok, frame = capture.read()
        if index == 0:
            raise TrackingError("This video has no frames to track.")
        for process, errors, drain in encoders:
            _finish_encoder(process, errors, drain)
        if on_progress:
            on_progress(1)
    finally:
        if capture is not None:
            capture.release()
        if hands is not None:
            hands.close()
        if faces is not None:
            faces.close()
        for process, _errors, _drain in encoders:
            _release_encoder(process)


class TrackingJobs:
    def __init__(self):
        self.lock = threading.Lock()
        self.jobs = {}
        self.queue = []
        self.running = False

    def output_path(self, store, asset_id):
        return store.asset_media_directory(asset_id) / f"{asset_id}-tracking.mp4"

    def points_path(self, store, asset_id):
        return store.asset_media_directory(asset_id) / f"{asset_id}-tracking-points.mp4"

    def status(self, store, asset_id):
        store.asset(asset_id)
        path = self.output_path(store, asset_id)
        points = self.points_path(store, asset_id)
        ready = path.is_file() and path.stat().st_size > 0
        points_ready = points.is_file() and points.stat().st_size > 0
        with self.lock:
            job = dict(self.jobs.get(asset_id, {}))
        status = job.get("status")
        if status not in ("running", "error"):
            status = "ready" if ready else "idle"
        return {
            "status": status,
            "progress": round(float(job.get("progress", 1 if status == "ready" else 0)), 4),
            "ready": ready,
            "error": job.get("error", "") if status == "error" else "",
            "url": f"/media/{asset_id}/tracking" if ready else None,
            "points_ready": points_ready,
            "points_url": f"/media/{asset_id}/tracking-points" if points_ready else None,
        }

    def start(self, store, asset_id):
        store.media_path(asset_id)
        label = _clip_label(store, asset_id)
        with self.lock:
            job = self.jobs.get(asset_id)
            if job and job.get("status") == "running":
                print(f"Tracking {label}: already running", flush=True)
            else:
                self.jobs[asset_id] = {"status": "running", "progress": 0.0, "error": ""}
                self.queue.append(asset_id)
                print(f"Tracking {label}: queued", flush=True)
                if not self.running:
                    self.running = True
                    threading.Thread(target=self._worker, args=(store,), name="tracking", daemon=True).start()
        return self.status(store, asset_id)

    def _worker(self, store):
        while True:
            with self.lock:
                if not self.queue:
                    self.running = False
                    if not self.queue:
                        return
                    self.running = True
                    continue
                asset_id = self.queue.pop(0)
            self._render(store, asset_id)

    def _render(self, store, asset_id):
        destination = self.output_path(store, asset_id)
        points_destination = self.points_path(store, asset_id)
        partial = destination.with_name(destination.stem + ".partial.mp4")
        points_partial = points_destination.with_name(points_destination.stem + ".partial.mp4")
        label = asset_id[:8]
        try:
            partial.unlink(missing_ok=True)
            points_partial.unlink(missing_ok=True)
            source = store.media_path(asset_id)
            label = _clip_label(store, asset_id)
            reported = {"step": -1}
            print(f"Tracking {label}: started", flush=True)

            def on_progress(fraction):
                with self.lock:
                    job = self.jobs.get(asset_id)
                    if not (job and job.get("status") == "running"):
                        return
                    job["progress"] = max(0.0, min(0.99, float(fraction)))
                    progress = job["progress"]
                step = int(progress * 20)
                if step != reported["step"]:
                    reported["step"] = step
                    print(f"Tracking {label}: {int(progress * 100)}%", flush=True)

            render_tracking_video(source, partial, on_progress, store.ffmpeg, points_partial)
            if not partial.is_file() or partial.stat().st_size == 0 or not points_partial.is_file() or points_partial.stat().st_size == 0:
                raise TrackingError("The tracking video was empty.")
            try:
                points_partial.replace(points_destination)
                partial.replace(destination)
            except OSError as error:
                raise TrackingError("Close the tracking video, then try again.") from error
            with self.lock:
                self.jobs[asset_id] = {"status": "ready", "progress": 1.0, "error": ""}
            print(f"Tracking {label}: ready", flush=True)
        except Exception as error:
            partial.unlink(missing_ok=True)
            points_partial.unlink(missing_ok=True)
            from .store import ReviewError
            if isinstance(error, (TrackingError, ReviewError)):
                message = str(error)
            else:
                print(f"Tracking failed: {type(error).__name__}: {error}", flush=True)
                message = "Finger and mouth tracking failed. The original video is unchanged."
            with self.lock:
                self.jobs[asset_id] = {"status": "error", "progress": 0.0, "error": message}
            print(f"Tracking {label}: failed - {message}", flush=True)
