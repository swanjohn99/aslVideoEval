import copy
import base64
import io
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from unittest.mock import patch

from asl_review.server import Server
from asl_review.store import Conflict, ReviewError, Store, identifier


class WorkstationTests(unittest.TestCase):
    def setUp(self):
        self.test_root = Path(__file__).resolve().parents[1] / "test-results" / "backend"
        self.test_root.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(prefix="case-", dir=self.test_root)
        self.store = Store(self.temporary.name, seed=False)
        self.original = self.asset("student", b"original-student-video")
        self.correction = self.asset("teacher", b"teacher-correction-video")
        self.other = self.asset("other-student", b"UNRELATED-STUDENT-CONTENT")
        self.assignment = identifier()
        self.student = identifier()
        self.section = identifier()
        self.state = self.store.read()["state"]
        self.state["assignments"] = [{"id": self.assignment, "title": "Sentence practice", "instructions": "Practice sentences", "target": "Private target"}]
        self.state["submissions"] = [
            {"id": self.student, "asset_id": self.original, "assignment_id": self.assignment, "name": "Student One", "status": "In progress", "position": 2.5, "feedback": [{"id": self.section, "start": 1, "end": 3, "purpose": "Correction", "category": "Handshape", "label": "Practice this phrase", "note": "Watch the attached correction.", "private_note": "PRIVATE-INSTRUCTOR-ONLY", "clips": [{"asset_id": self.correction, "title": "Teacher correction"}]}]},
            {"id": identifier(), "asset_id": self.other, "assignment_id": self.assignment, "name": "Student Two", "status": "Unreviewed", "position": 0, "feedback": []},
        ]

    def tearDown(self):
        assert Path(self.temporary.name).resolve().is_relative_to(self.test_root.resolve())
        self.temporary.cleanup()

    def asset(self, name, payload):
        key = identifier()
        (self.store.media / (key + ".mp4")).write_bytes(payload)
        meta = {"id": key, "filename": key + ".mp4", "original": key + ".mp4", "name": name, "duration": 10, "kind": "submission", "thumbnail": None}
        with self.store.connection() as db:
            db.execute("INSERT INTO assets VALUES (?, ?)", (key, json.dumps(meta)))
        return key

    def save(self):
        return self.store.save(self.state, self.store.read()["revision"])

    def test_state_survives_new_store_and_retains_position(self):
        self.save()
        reopened = Store(self.temporary.name, seed=False).read()["state"]
        self.assertEqual(reopened["submissions"][0]["position"], 2.5)
        self.assertEqual(reopened["submissions"][0]["feedback"][0]["clips"][0]["asset_id"], self.correction)

    def demo_manifest(self, entries):
        root = Path(self.temporary.name) / "fixtures"
        demos = root / "student-assignments"
        demos.mkdir(parents=True)
        (demos / "manifest.json").write_text(json.dumps(entries), encoding="utf-8")
        return root

    def test_demo_submissions_and_teacher_references_seed_separately(self):
        entries = [
            {"filename": "student.mp4", "title": "Story practice", "role": "submission"},
            {"filename": "teacher.mp4", "title": "Teacher response", "role": "reference"},
        ]
        root = self.demo_manifest(entries)
        for entry in entries:
            (root / "student-assignments" / entry["filename"]).write_bytes(b"fixture")
        self.store.ffmpeg = self.store.ffprobe = None
        with patch("asl_review.store.ROOT", root):
            self.store.seed_demos()
            first = self.store.read()
            self.store.seed_demos()
        self.assertEqual(first, self.store.read())
        self.assertEqual([item["name"] for item in first["state"]["submissions"]], ["Demo · Story practice"])
        self.assertEqual([item["title"] for item in first["state"]["library"]], ["Teacher response"])
        self.assertTrue({item["asset_id"] for item in first["state"]["submissions"]}.isdisjoint(
            item["asset_id"] for item in first["state"]["library"]))

    def test_existing_student_demos_leave_library_without_losing_review(self):
        root = self.demo_manifest([{"filename": "story.mp4", "title": "Story practice", "role": "submission"}])
        asset = self.store.asset(self.original)
        asset["attribution"] = {"demo_filename": "story.mp4"}
        with self.store.connection() as db:
            db.execute("UPDATE assets SET metadata=? WHERE id=?", (json.dumps(asset), self.original))
        self.state["assignments"][0]["demo"] = True
        self.state["submissions"][0]["demo"] = True
        seeded = {"id": identifier(), "asset_id": self.original, "title": "Story practice", "demo": True}
        teacher = {"id": identifier(), "asset_id": self.correction, "title": "Teacher correction"}
        manual = {"id": identifier(), "asset_id": self.original, "title": "Explicitly saved example"}
        self.state["library"] = [seeded, teacher, manual]
        self.state["submissions"][0]["feedback"][0]["clips"] = [{"asset_id": self.original, "title": "Existing attachment", "library_id": seeded["id"]}]
        self.save()
        before = self.store.read()["state"]["submissions"]
        with patch("asl_review.store.ROOT", root):
            self.store.seed_demos()
            migrated = self.store.read()
            self.store.seed_demos()
        self.assertEqual(migrated, self.store.read())
        self.assertEqual(migrated["state"]["library"], [teacher, manual])
        self.assertEqual(migrated["state"]["submissions"], before)
        self.assertTrue(self.store.media_path(self.original).is_file())

    def test_stale_revision_cannot_overwrite_newer_work(self):
        initial = self.store.read()["revision"]
        self.save()
        with self.assertRaises(Conflict):
            self.store.save(self.state, initial)

    def test_invalid_range_and_missing_asset_rejected(self):
        self.state["submissions"][0]["feedback"][0]["end"] = 12
        with self.assertRaises(ReviewError):
            self.save()
        self.state["submissions"][0]["feedback"][0]["end"] = 3
        self.state["submissions"][0]["feedback"][0]["clips"][0]["asset_id"] = identifier()
        with self.assertRaises(ReviewError):
            self.save()

    def test_untimed_correction_saves_without_overlay_and_rejects_bad_media(self):
        self.state["submissions"][0]["correction"] = {"asset_id": self.correction, "title": "Whole correction"}
        self.save()
        saved = self.store.read()["state"]["submissions"][0]["correction"]
        self.assertEqual(saved, {"asset_id": self.correction, "title": "Whole correction"})
        self.state["submissions"][0]["correction"] = {"asset_id": self.correction, "title": "Whole correction", "note": "Practice this handshape slowly."}
        self.save()
        saved = self.store.read()["state"]["submissions"][0]["correction"]
        self.assertEqual(saved, {"asset_id": self.correction, "title": "Whole correction", "note": "Practice this handshape slowly."})
        self.state["submissions"][0]["correction"]["note"] = 42
        with self.assertRaises(ReviewError):
            self.save()
        self.state["submissions"][0]["correction"] = {"asset_id": self.correction, "title": "Whole correction", "overlay": {"x": 0, "y": 0, "size": .3}}
        self.save()
        saved = self.store.read()["state"]["submissions"][0]["correction"]
        self.assertEqual(saved, {"asset_id": self.correction, "title": "Whole correction"})
        self.state["submissions"][0]["correction"] = {"asset_id": identifier(), "title": "Missing"}
        with self.assertRaisesRegex(ReviewError, "unavailable"):
            self.save()

    def test_feedback_section_keeps_only_the_latest_clip(self):
        item = self.state["submissions"][0]["feedback"][0]
        latest = {"asset_id": self.correction, "title": "Latest correction"}
        item["clips"].append(latest)
        with self.assertRaisesRegex(ReviewError, "only one clip"):
            self.store.validate(self.state)
        self.save()
        self.assertEqual(self.store.read()["state"]["submissions"][0]["feedback"][0]["clips"], [latest])

    def test_ready_requires_nonempty_saved_feedback(self):
        item = self.state["submissions"][0]
        item["status"] = "Ready"
        item["feedback"][0]["note"] = ""
        item["feedback"][0]["clips"] = []
        with self.assertRaises(ReviewError):
            self.save()
        item["feedback"][0]["clips"] = [{"asset_id": self.correction, "title": "Signed feedback"}]
        self.save()

    def test_export_is_student_specific_and_offline(self):
        self.state["submissions"][0]["status"] = "Ready"
        self.save()
        result = self.store.export(self.student, format="zip")
        with zipfile.ZipFile(self.store.exports / result["url"].rsplit("/", 1)[1]) as package:
            names = package.namelist()
            document = package.read("index.html").decode()
            self.assertIn("media/" + self.original + ".mp4", names)
            self.assertIn("media/" + self.correction + ".mp4", names)
            self.assertNotIn("media/" + self.other + ".mp4", names)
            self.assertNotIn("PRIVATE-INSTRUCTOR-ONLY", document)
            self.assertNotIn("Student Two", document)
            self.assertNotIn("Private target", document)
            self.assertNotIn("__FEEDBACK_DATA__", document)
            self.assertNotIn("fetch(", document)
        self.assertEqual(self.store.read()["state"]["submissions"][0]["status"], "Exported")

    def test_preview_escapes_script_injection_and_omits_private_notes(self):
        self.state["submissions"][0]["name"] = '</script><script>alert("oops")</script>'
        self.save()
        preview = self.store.preview(self.student)
        self.assertNotIn('</script><script>alert', preview)
        self.assertNotIn("PRIVATE-INSTRUCTOR-ONLY", preview)
        self.assertIn("\\u003c/script", preview)

    def test_teacher_layout_survives_preview_and_export(self):
        layout = {"x": .04, "y": .06, "size": .1}
        self.state["submissions"][0]["feedback"][0]["clips"][0]["overlay"] = layout
        self.state["submissions"][0]["status"] = "Ready"
        self.save()
        def snapshot(document):
            return json.loads(document.split('<script id="feedback-data" type="application/json">', 1)[1].split('</script>', 1)[0])
        preview = snapshot(self.store.preview(self.student))
        self.assertEqual(preview["feedback"][0]["clips"][0]["overlay"], layout)
        result = self.store.export(self.student, format="zip")
        with zipfile.ZipFile(self.store.exports / result["url"].rsplit("/", 1)[1]) as package:
            exported = snapshot(package.read("index.html").decode())
        self.assertEqual(exported["feedback"][0]["clips"][0]["overlay"], layout)

    def test_invalid_teacher_layout_is_rejected(self):
        clip = self.state["submissions"][0]["feedback"][0]["clips"][0]
        for layout in [None, {"x": -1, "y": 0, "size": .3}, {"x": 0, "y": float('nan'), "size": .3},
                       {"x": 0, "y": 0, "size": .05}, {"x": True, "y": 0, "size": .3}, {"x": 0, "size": .3}]:
            clip["overlay"] = layout
            with self.subTest(layout=layout), self.assertRaises(ReviewError):
                self.save()

    def test_export_omits_empty_drafts_without_deleting_them(self):
        submission = self.state["submissions"][0]
        draft = {**copy.deepcopy(submission["feedback"][0]), "id": identifier(), "note": "", "clips": []}
        submission["feedback"].append(draft)
        self.save()
        result = self.store.export(self.student, format="zip")
        with zipfile.ZipFile(self.store.exports / result["url"].rsplit("/", 1)[1]) as package:
            document = package.read("index.html").decode()
        snapshot = json.loads(document.split('<script id="feedback-data" type="application/json">', 1)[1].split('</script>', 1)[0])
        self.assertEqual(len(snapshot["feedback"]), 1)
        saved = result["state"]["submissions"][0]
        self.assertEqual(len(saved["feedback"]), 2)
        self.assertEqual(saved["status"], "In progress")
        self.assertIn("last_export", saved)

    def test_export_with_only_empty_drafts_gives_actionable_error(self):
        item = self.state["submissions"][0]["feedback"][0]
        item["note"] = ""
        item["clips"] = []
        self.save()
        with self.assertRaisesRegex(ReviewError, 'Add a correction clip or written note'):
            self.store.export(self.student, format="zip")

    def test_export_with_no_feedback_gives_actionable_error(self):
        self.state["submissions"][0]["feedback"] = []
        self.save()
        before = self.store.read()
        with self.assertRaisesRegex(ReviewError, "Add a correction clip or written note"):
            self.store.export(self.student, format="zip")
        self.assertEqual(self.store.read(), before)
        self.assertEqual(list(self.store.exports.glob("*")), [])

    def test_export_with_only_untimed_correction_is_allowed(self):
        submission = self.state["submissions"][0]
        submission["feedback"] = []
        submission["correction"] = {"asset_id": self.correction, "title": "Whole correction"}
        self.save()
        result = self.store.export(self.student, format="zip")
        self.assertEqual(result["state"]["submissions"][0]["status"], "Exported")

    def test_archived_library_version_does_not_change_attached_video(self):
        entry = {"id": identifier(), "asset_id": self.correction, "title": "Reference", "tags": ["palm"], "aliases": [], "description": "", "category": "Orientation", "inbox": False, "archived": False}
        self.state["library"] = [entry]
        self.save()
        replacement = self.asset("replacement", b"NEW-LIBRARY-VERSION")
        entry["asset_id"] = replacement
        entry["archived"] = True
        self.state["submissions"][0]["status"] = "Ready"
        self.save()
        result = self.store.export(self.student, format="zip")
        with zipfile.ZipFile(self.store.exports / result["url"].rsplit("/", 1)[1]) as package:
            self.assertIn("media/" + self.correction + ".mp4", package.namelist())
            self.assertNotIn("media/" + replacement + ".mp4", package.namelist())

    def test_empty_library_inbox_is_allowed_but_searchable_entry_needs_title(self):
        entry = {"id": identifier(), "asset_id": self.correction, "title": "", "inbox": True, "tags": [], "aliases": []}
        self.state["library"] = [entry]
        self.save()
        entry["inbox"] = False
        with self.assertRaises(ReviewError):
            self.save()

    def test_http_ranges_and_cross_origin_writes(self):
        self.save()
        server = Server(("127.0.0.1", 0), self.store)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        url = f"http://127.0.0.1:{server.server_port}"
        try:
            request = urllib.request.Request(url + "/media/" + self.original, headers={"Range": "bytes=2-6"})
            with urllib.request.urlopen(request) as response:
                self.assertEqual(response.status, 206)
                self.assertEqual(response.read(), b"igina")
                self.assertEqual(response.headers["Content-Range"], "bytes 2-6/22")
            request = urllib.request.Request(url + "/api/state", data=json.dumps({"state": self.state, "revision": 1}).encode(), headers={"Content-Type": "application/json", "Origin": "https://unrelated.example"})
            with self.assertRaises(urllib.error.HTTPError) as raised:
                urllib.request.urlopen(request)
            self.assertEqual(raised.exception.code, 400)
            with urllib.request.urlopen(url + "/api/health") as response:
                self.assertTrue(json.load(response)["ok"])
        finally:
            server.shutdown(); server.server_close(); thread.join(timeout=2)

    def test_lan_password_protects_pages_media_and_writes(self):
        server = Server(('127.0.0.1', 0), self.store, password='test-access-code')
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        url = f'http://127.0.0.1:{server.server_port}'
        try:
            for route, method in [('/', 'GET'), ('/api/state', 'GET'), ('/media/' + self.original, 'HEAD'), ('/api/state', 'POST')]:
                request = urllib.request.Request(url + route, method=method)
                with self.assertRaises(urllib.error.HTTPError) as denied:
                    urllib.request.urlopen(request)
                self.assertEqual(denied.exception.code, 401)
                self.assertIn('Basic', denied.exception.headers['WWW-Authenticate'])
            token = base64.b64encode(b'teacher:test-access-code').decode()
            request = urllib.request.Request(url + '/api/health', headers={'Authorization': 'Basic ' + token})
            with urllib.request.urlopen(request) as response:
                self.assertTrue(json.load(response)['ok'])
        finally:
            server.shutdown(); server.server_close(); thread.join(timeout=2)


if __name__ == "__main__":
    unittest.main()
