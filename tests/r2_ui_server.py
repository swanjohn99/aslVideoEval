"""Local-only browser-test fixture. Never contacts Cloudflare."""
import io
import sys
from pathlib import Path

from asl_review.server import Server
from asl_review.store import Store, ReviewError


class FakeR2:
    def __init__(self):
        self.attempts = {}

    def upload(self, path, hierarchy, kind, submission_id):
        self.attempts[kind] = self.attempts.get(kind, 0) + 1
        if self.attempts[kind] == 1:
            raise ReviewError("R2 upload failed. Your local video is preserved.")
        return {"bucket": "asl-lms", "key": "/".join(hierarchy + [kind, Path(path).name])}


store = Store(Path(sys.argv[1]), seed=False)
store.ffmpeg = store.ffprobe = None
server = Server(("127.0.0.1", 0), store, accounts=True)
server.r2 = FakeR2()
lms = server.lms
admin = lms.session_user(lms.setup_admin("admin", "Admin", "admin-password")["token"])
actors = {}
for role in ("teacher", "student"):
    lms.create_user(admin, {"username": role, "display_name": role.title(), "role": role, "password": "temporary-password"})
    actor = lms.session_user(lms.login(role, "temporary-password")["token"])
    lms.change_password(actor, "temporary-password", f"{role}-password")
    actors[role] = actor
course = lms.create_class(actors["teacher"], "ASL 1")
unit = lms.create_unit(actors["teacher"], course, "Greetings")
assignment = lms.create_assignment(actors["teacher"], unit, "Introduce yourself")
lms.enroll(actors["teacher"], course, [actors["student"]["id"]])
lms.submit_video(actors["student"], assignment, io.BytesIO(b"test-video"), 10, "student.mp4")
workspace = store.read()
submission = workspace["state"]["submissions"][0]
submission["status"] = "Ready"
export = store.exports / "review.mp4"
export.write_bytes(b"test-evaluated-video")
submission["last_export"] = {"filename": export.name, "path": str(export)}
store.save(workspace["state"], workspace["revision"])
with store.connection() as db:
    db.execute("INSERT INTO export_files VALUES (?, ?)", (export.name, str(export)))
print(f"http://127.0.0.1:{server.server_port}", flush=True)
server.serve_forever()
