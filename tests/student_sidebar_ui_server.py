"""Local browser-test fixture for the student video sidebar."""
import io
import sys
from pathlib import Path

from asl_review.server import Server
from asl_review.store import Store


store = Store(Path(sys.argv[1]), seed=False)
store.ffmpeg = store.ffprobe = None
server = Server(("127.0.0.1", 0), store, accounts=True)
lms = server.lms
admin = lms.session_user(lms.setup_admin("admin", "Admin", "admin-password")["token"])
for username, name, role in (
    ("teacher", "Teacher", "teacher"),
    ("student", "Student One", "student"),
    ("classmate", "Student Two", "student"),
):
    lms.create_user(admin, {"username": username, "display_name": name, "role": role,
                            "password": "temporary-password"})
    actor = lms.session_user(lms.login(username, "temporary-password")["token"])
    lms.change_password(actor, "temporary-password", f"{username}-password")

teacher = lms.session_user(lms.login("teacher", "teacher-password")["token"])
student = lms.session_user(lms.login("student", "student-password")["token"])
classmate = lms.session_user(lms.login("classmate", "classmate-password")["token"])
course = lms.create_class(teacher, "ASL 1")
unit = lms.create_unit(teacher, course, "Greetings")
submitted_assignment = lms.create_assignment(teacher, unit, "Introduce yourself")
other_assignment = lms.create_assignment(teacher, unit, "Favorite food")
lms.enroll(teacher, course, [student["id"], classmate["id"]])
lms.submit_video(student, submitted_assignment, io.BytesIO(b"student-one-video"), 17, "student-one.mp4")
lms.submit_video(classmate, other_assignment, io.BytesIO(b"student-two-video"), 17, "student-two.mp4")

print(f"http://127.0.0.1:{server.server_port}", flush=True)
server.serve_forever()
