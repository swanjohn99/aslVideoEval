import hashlib
import io
import json
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from unittest.mock import Mock
from pathlib import Path

from asl_review.lms import LMS
from asl_review.store import ReviewError, Store
from asl_review.server import Server
from asl_review.r2 import upload_assignment_video


class LMSTests(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[1] / "test-results" / "lms"
        root.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(dir=root)
        self.store = Store(Path(self.temporary.name) / "data", seed=False)
        self.store.ffmpeg = self.store.ffprobe = None
        self.lms = LMS(self.store)
        login = self.lms.setup_admin("schooladmin", "School Admin", "admin-password")
        self.admin = self.lms.session_user(login["token"])

    def tearDown(self):
        self.temporary.cleanup()

    def user(self, username, name, role):
        return self.lms.create_user(self.admin, {"username": username, "display_name": name,
                                                  "role": role, "password": "temporary-password"})

    def actor(self, username, password="temporary-password"):
        token = self.lms.login(username, password)["token"]
        return self.lms.session_user(token)

    def course(self):
        teacher = self.user("teacher", "Teacher One", "teacher")
        student = self.user("student", "Student One", "student")
        teacher_actor = self.actor("teacher")
        class_id = self.lms.create_class(teacher_actor, "ASL 1")
        unit_id = self.lms.create_unit(teacher_actor, class_id, "Introductions")
        assignment_id = self.lms.create_assignment(teacher_actor, unit_id, "Introduce yourself", "Submit one video.")
        self.lms.enroll(teacher_actor, class_id, [student["id"]])
        return teacher_actor, self.actor("student"), class_id, assignment_id

    def test_first_run_accounts_password_change_reset_and_csv(self):
        self.assertFalse(self.lms.setup_required())
        teacher = self.user("teacher", "Teacher One", "teacher")
        actor = self.actor("teacher")
        self.assertEqual(actor["role"], "teacher")
        self.assertTrue(actor["must_change_password"])
        self.lms.change_password(actor, "temporary-password", "teacher-new-password")
        self.assertFalse(self.actor("teacher", "teacher-new-password")["must_change_password"])
        self.lms.reset_password(self.admin, teacher["id"], "teacher-reset-password")
        self.assertTrue(self.actor("teacher", "teacher-reset-password")["must_change_password"])
        result = self.lms.roster_csv(self.admin, "username,display_name,role\ns1,Student One,student\ns2,Student Two,student\n",
                                     "roster-password")
        self.assertEqual(len(result["created"]), 2)
        self.assertEqual(result["errors"], [])

    def test_hierarchy_enrollment_and_role_scoping(self):
        teacher, student, _, assignment_id = self.course()
        student_dashboard = self.lms.dashboard(student)
        assignment = student_dashboard["classes"][0]["units"][0]["assignments"][0]
        self.assertEqual(assignment["id"], assignment_id)
        self.assertIsNone(assignment["submission"])
        other_teacher = self.user("teacher2", "Teacher Two", "teacher")
        other_actor = self.actor("teacher2")
        self.assertNotIn(assignment_id, self.lms.assignment_ids(other_actor))
        workspace = self.lms.teacher_workspace(teacher)
        workspace["state"]["session"]["assignment_id"] = assignment_id
        self.lms.save_teacher_workspace(teacher, workspace["state"], workspace["revision"])
        self.assertEqual(self.lms.teacher_workspace(teacher)["state"]["session"]["assignment_id"], assignment_id)
        self.assertNotIn("assignment_id", self.lms.teacher_workspace(other_actor)["state"]["session"])
        with self.assertRaises(PermissionError):
            self.lms.enroll(other_actor, self.lms.dashboard(teacher)["classes"][0]["id"], [])

    def test_replacement_is_atomic_and_clears_feedback(self):
        teacher, student, _, assignment_id = self.course()
        first = self.lms.submit_video(student, assignment_id, io.BytesIO(b"first-video"), 11, "first.mp4")
        submission_id = first["classes"][0]["units"][0]["assignments"][0]["submission"]["id"]
        workspace = self.store.read()
        submission = next(item for item in workspace["state"]["submissions"] if item["id"] == submission_id)
        first_asset = submission["asset_id"]
        first_path = self.store.media_path(first_asset)
        self.assertEqual(first_path.name, "Student One_student.mp4")
        self.assertRegex(first_asset, r"^[a-f0-9]{32}$")
        submission["feedback"] = [{"id": "feedback", "start": 0, "end": 0, "purpose": "Strength",
                                    "category": "General feedback", "label": "Nice", "note": "Well done", "private_note": "", "clips": []}]
        submission["status"] = "Ready"
        self.store.save(workspace["state"], workspace["revision"])
        files_before_failure = {path.name for path in self.store.media.iterdir()}
        with self.assertRaises(ReviewError):
            self.lms.submit_video(student, assignment_id, io.BytesIO(b"short"), 20, "broken.mp4")
        self.assertEqual({path.name for path in self.store.media.iterdir() if path.name != "errors.log"}, files_before_failure)
        self.assertEqual(self.store.asset(first_asset)["id"], first_asset)
        second = self.lms.submit_video(student, assignment_id, io.BytesIO(b"second-video"), 12, "second.mp4")
        replacement_id = second["classes"][0]["units"][0]["assignments"][0]["submission"]["id"]
        replacement = next(item for item in self.store.read()["state"]["submissions"] if item["id"] == replacement_id)
        self.assertEqual(replacement["feedback"], [])
        self.assertFalse(replacement["published"])
        self.assertFalse(first_path.exists())
        with self.assertRaises(ReviewError):
            self.store.asset(first_asset)

    def test_student_upload_filename_is_sanitized_and_keeps_the_extension(self):
        _, student, _, assignment_id = self.course()
        student["display_name"] = "Student: One / Practice"
        student["username"] = "s*1"
        self.lms.submit_video(student, assignment_id, io.BytesIO(b"student-video"), 13, "camera.MOV")
        submission = self.store.read()["state"]["submissions"][0]
        path = self.store.media_path(submission["asset_id"])
        self.assertEqual(path.name, "Student_ One _ Practice_s_1.mov")

    def test_r2_uploads_follow_hierarchy_and_enforce_submission_access(self):
        teacher, student, _, assignment_id = self.course()
        self.lms.submit_video(student, assignment_id, io.BytesIO(b"student-video"), 13, "sign.mp4")
        submission = self.store.read()["state"]["submissions"][0]
        cloud = Mock()
        payload = {"submission_id": submission["id"], "kind": "submissions", "class_name": "tampered"}
        upload_assignment_video(self.store, self.lms, student, payload, cloud)
        path, hierarchy, kind, _ = cloud.upload.call_args.args
        self.assertEqual(path, self.store.media_path(submission["asset_id"]))
        self.assertTrue(hierarchy[0].startswith("ASL 1--"))
        self.assertTrue(hierarchy[1].startswith("Introductions--"))
        self.assertTrue(hierarchy[2].startswith("Introduce yourself--"))
        self.assertEqual(kind, "submissions")
        self.user("other", "Other", "student")
        with self.assertRaises(PermissionError):
            upload_assignment_video(self.store, self.lms, self.actor("other"), payload, cloud)
        with self.assertRaises(PermissionError):
            upload_assignment_video(self.store, self.lms, student, {**payload, "kind": "evaluated"}, cloud)
        with self.assertRaisesRegex(ReviewError, "Export an evaluated MP4"):
            upload_assignment_video(self.store, self.lms, teacher, {**payload, "kind": "evaluated"}, cloud)
        self.user("otherteacher", "Other Teacher", "teacher")
        with self.assertRaises(PermissionError):
            upload_assignment_video(self.store, self.lms, self.actor("otherteacher"), payload, cloud)

    def test_feedback_requires_teacher_publish_and_is_student_specific(self):
        teacher, student, _, assignment_id = self.course()
        dashboard = self.lms.submit_video(student, assignment_id, io.BytesIO(b"student-video"), 13, "sign.mp4")
        submission_id = dashboard["classes"][0]["units"][0]["assignments"][0]["submission"]["id"]
        with self.assertRaises(PermissionError):
            self.lms.student_submission(student, submission_id, published=True)
        workspace = self.store.read()
        submission = next(item for item in workspace["state"]["submissions"] if item["id"] == submission_id)
        submission["feedback"] = [{"id": "feedback", "start": 0, "end": 0, "purpose": "Strength",
                                    "category": "General feedback", "label": "Nice", "note": "Well done", "private_note": "teacher only", "clips": []}]
        submission["status"] = "Ready"
        self.store.save(workspace["state"], workspace["revision"])
        self.assertEqual(self.lms.student_workspace(student)["state"]["submissions"][0]["feedback"], [])
        self.lms.publish(teacher, submission_id)
        self.assertTrue(self.lms.student_submission(student, submission_id, published=True)["published"])
        student_workspace = self.lms.student_workspace(student)
        self.assertEqual(student_workspace["state"]["submissions"][0]["feedback"][0]["note"], "Well done")
        self.assertNotIn("private_note", student_workspace["state"]["submissions"][0]["feedback"][0])
        self.assertNotIn("source_path", student_workspace["assets"][0])
        other = self.user("other", "Other Student", "student")
        with self.assertRaises(PermissionError):
            self.lms.student_submission(self.actor("other"), submission_id)

    def test_existing_workspace_is_mapped_without_media_changes(self):
        # This store already has an admin, so model the first-teacher migration in a fresh school database.
        root = Path(self.temporary.name) / "migration"
        store = Store(root, seed=False)
        workspace = store.read()
        workspace["state"]["assignments"].append({"id": "legacy", "title": "Existing", "instructions": "", "target": ""})
        store.save(workspace["state"], workspace["revision"])
        lms = LMS(store)
        admin = lms.session_user(lms.setup_admin("admin", "Admin", "admin-password")["token"])
        teacher = lms.create_user(admin, {"username": "teacher", "display_name": "Teacher", "role": "teacher",
                                          "password": "temporary-password"})
        dashboard = lms.dashboard(lms.session_user(lms.login("teacher", "temporary-password")["token"]))
        self.assertEqual(dashboard["classes"][0]["name"], "Imported class")
        self.assertEqual(dashboard["classes"][0]["units"][0]["title"], "Existing assignments")
        self.assertEqual(dashboard["classes"][0]["units"][0]["assignments"][0]["id"], "legacy")
        self.assertEqual(teacher["role"], "teacher")


class LMSRouteTests(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[1] / "test-results" / "lms-routes"
        root.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(dir=root)
        self.store = Store(Path(self.temporary.name) / "data", seed=False)
        self.store.ffmpeg = self.store.ffprobe = None
        self.server = Server(("127.0.0.1", 0), self.store, accounts=True)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown(); self.server.server_close(); self.thread.join(timeout=3)
        self.temporary.cleanup()

    def call(self, path, method="GET", body=None, cookie=None):
        headers = {}
        if body is not None:
            body = json.dumps(body).encode()
            headers.update({"Content-Type": "application/json", "Origin": self.base})
        if cookie:
            headers["Cookie"] = cookie
        request = urllib.request.Request(self.base + path, data=body, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request) as response:
                return response.status, response.read(), response.headers
        except urllib.error.HTTPError as error:
            return error.code, error.read(), error.headers

    def test_setup_cookie_and_role_protected_workspace(self):
        status, payload, _ = self.call("/api/auth/status")
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(payload)["setup_required"])
        self.assertEqual(self.call("/video-interface.js")[0], 200)
        self.assertEqual(self.call("/video-interface.css")[0], 200)
        for asset in ("cloudflare-storage.js", "server-storage.js", "review-version.js", "video-composition.js",
                      "core.js", "video-trimmer.js", "runtime-config.js", "video-actions.js"):
            with self.subTest(asset=asset):
                status, payload, headers = self.call("/" + asset)
                self.assertEqual(status, 200)
                self.assertIn("javascript", headers["Content-Type"])
                self.assertNotIn(b"<!DOCTYPE", payload)

        self.assertEqual(self.call("/api/state")[0], 401)
        status, _, headers = self.call("/api/auth/setup", "POST", {"username": "admin", "display_name": "Admin", "password": "admin-password"})
        self.assertEqual(status, 201)
        set_cookie = headers["Set-Cookie"]
        self.assertIn("HttpOnly", set_cookie)
        self.assertIn("SameSite=Strict", set_cookie)
        self.assertIn("Max-Age=604800", set_cookie)
        admin_cookie = headers["Set-Cookie"].split(";", 1)[0]
        self.assertEqual(self.call("/api/state", cookie=admin_cookie)[0], 403)
        status, _, _ = self.call("/api/admin/users", "POST", {"username": "teacher", "display_name": "Teacher", "role": "teacher", "password": "temporary-password"}, admin_cookie)
        self.assertEqual(status, 201)
        status, _, headers = self.call("/api/auth/login", "POST", {"username": "teacher", "password": "temporary-password"})
        teacher_cookie = headers["Set-Cookie"].split(";", 1)[0]
        self.assertEqual(self.call("/api/state", cookie=teacher_cookie)[0], 403)
        self.assertEqual(self.call("/api/auth/change-password", "POST", {"current_password": "temporary-password", "password": "teacher-password"}, teacher_cookie)[0], 200)
        self.assertEqual(self.call("/api/state", cookie=teacher_cookie)[0], 200)

    def test_homepage_has_visible_login_and_marketing_content(self):
        self.server.lms.setup_admin("admin", "Admin", "admin-password")
        status, payload, _ = self.call("/login")
        self.assertEqual(status, 200)
        self.assertIn(b'<section id="login" class="landing-home">', payload)
        self.assertIn(b'id="login-form"', payload)
        self.assertNotIn(b'id="login" class="landing-home" hidden', payload)
        self.assertIn(b'Video assignments and feedback for language courses', payload)
        self.assertIn(b'Stay signed in securely on this device for 7 days', payload)

    def test_login_session_expires_after_seven_days(self):
        lms = self.server.lms
        lms.setup_admin("admin", "Admin", "admin-password")
        before = int(time.time())
        result = lms.login("admin", "admin-password")
        token_hash = hashlib.sha256(result["token"].encode()).hexdigest()
        with lms.connection() as db:
            expires_at = db.execute("SELECT expires_at FROM login_sessions WHERE token_hash=?", (token_hash,)).fetchone()[0]
        self.assertGreaterEqual(expires_at, before + 604799)
        self.assertLessEqual(expires_at, int(time.time()) + 604800)

    def test_student_can_load_shared_review_studio(self):
        lms = self.server.lms
        admin = lms.session_user(lms.setup_admin("admin", "Admin", "admin-password")["token"])
        lms.create_user(admin, {"username": "student", "display_name": "Student", "role": "student",
                                "password": "student-password"})
        token = lms.login("student", "student-password")["token"]
        student = lms.session_user(token)
        cookie = "still_session=" + token
        lms.change_password(student, "student-password", "student-new-password")
        status, payload, _ = self.call("/student", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertIn(b"./app.js", payload)
        self.assertEqual(self.call("/app.js", cookie=cookie)[0], 200)
        self.assertEqual(self.call("/style.css", cookie=cookie)[0], 200)
        self.assertEqual(self.call("/video-interface.js", cookie=cookie)[0], 200)
        self.assertEqual(self.call("/video-interface.css", cookie=cookie)[0], 200)
        status, payload, _ = self.call("/api/state", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(payload)["state"]["library"], [])
        status, payload, _ = self.call("/video-interface.js", cookie=cookie)
        self.assertEqual(status, 200)
        self.assertIn(b"configureVideoInterface", payload)
        self.assertEqual(self.call("/video-interface.css", cookie=cookie)[0], 200)

    def test_r2_route_uploads_both_kinds_and_rejects_unauthorized_requests(self):
        import io
        lms = self.server.lms
        admin = lms.session_user(lms.setup_admin("admin", "Admin", "admin-password")["token"])
        for role in ("teacher", "student"):
            lms.create_user(admin, {"username": role, "display_name": role, "role": role, "password": "temporary-password"})
        teacher = lms.session_user(lms.login("teacher", "temporary-password")["token"])
        token = lms.login("student", "temporary-password")["token"]
        student = lms.session_user(token)
        lms.change_password(student, "temporary-password", "student-password")
        cookie = "still_session=" + token
        course = lms.create_class(teacher, "ASL 1")
        unit = lms.create_unit(teacher, course, "Lesson 1")
        assignment = lms.create_assignment(teacher, unit, "Assignment 1")
        lms.enroll(teacher, course, [student["id"]])
        lms.submit_video(student, assignment, io.BytesIO(b"video"), 5, "student.mp4")
        submission = self.store.read()["state"]["submissions"][0]
        self.assertEqual(self.call(f"/media/{submission['asset_id']}", cookie=cookie)[0], 200)
        lms.create_user(admin, {"username": "other", "display_name": "Other Student", "role": "student",
                                "password": "other-password"})
        other_login = lms.login("other", "other-password")
        other = lms.session_user(other_login["token"])
        lms.change_password(other, "other-password", "other-new-password")
        other_cookie = "still_session=" + other_login["token"]
        self.assertEqual(self.call(f"/media/{submission['asset_id']}", cookie=other_cookie)[0], 403)
        self.server.r2 = Mock()
        self.server.r2.upload.return_value = {"bucket": "asl-lms", "key": "class/lesson/assignment/video.mp4"}
        body = {"submission_id": submission["id"], "kind": "submissions"}
        self.assertEqual(self.call("/api/r2/upload", "POST", body)[0], 401)
        code, payload, _ = self.call("/api/r2/upload", "POST", body, cookie)
        self.assertEqual(code, 201)
        self.assertEqual(json.loads(payload)["bucket"], "asl-lms")
        self.assertEqual(self.call("/api/r2/upload", "POST", {**body, "kind": "evaluated"}, cookie)[0], 403)
        self.assertEqual(self.call("/api/r2/upload", "POST", {**body, "submission_id": "other"}, cookie)[0], 403)
        self.server.r2.upload.side_effect = ReviewError("R2 unavailable; retry")
        self.assertEqual(self.call("/api/r2/upload", "POST", body, cookie)[0], 400)
        self.assertEqual(self.store.media_path(submission["asset_id"]).read_bytes(), b"video")
        self.server.r2.upload.side_effect = None
        teacher_token = lms.login("teacher", "temporary-password")["token"]
        lms.change_password(teacher, "temporary-password", "teacher-password")
        teacher_cookie = "still_session=" + teacher_token
        workspace = self.store.read()
        workspace["state"]["submissions"][0]["last_export"] = {"filename": "review.mp4", "path": str(self.store.exports / "review.mp4")}
        self.store.save(workspace["state"], workspace["revision"])
        (self.store.exports / "review.mp4").write_bytes(b"evaluated-video")
        with self.store.connection() as db:
            db.execute("INSERT INTO export_files VALUES (?, ?)", ("review.mp4", str(self.store.exports / "review.mp4")))
        code, _, _ = self.call("/api/r2/upload", "POST", {**body, "kind": "evaluated"}, teacher_cookie)
        self.assertEqual(code, 201)
        self.assertEqual(self.server.r2.upload.call_args.args[0].read_bytes(), b"evaluated-video")


if __name__ == "__main__":
    unittest.main()
