from __future__ import annotations

import csv
import hashlib
import hmac
import io
import json
import re
import secrets
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

from .store import Conflict, ReviewError, stamp


ROLES = {"admin", "teacher", "student"}
SESSION_SECONDS = 7 * 24 * 60 * 60


def identifier():
    return uuid.uuid4().hex


def clean(value, maximum=200, required=True):
    if not isinstance(value, str):
        raise ReviewError("Text value is invalid.")
    value = value.strip()
    if required and not value:
        raise ReviewError("A required value is missing.")
    if len(value) > maximum:
        raise ReviewError("Text value is too long.")
    return value


def hash_password(password, salt=None):
    password = clean(password, 1024)
    if len(password) < 10:
        raise ReviewError("Passwords must have at least 10 characters.")
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**14, r=8, p=1)
    return "scrypt$" + salt.hex() + "$" + digest.hex()


def verify_password(password, encoded):
    try:
        _, salt, expected = encoded.split("$", 2)
        actual = hashlib.scrypt(password.encode("utf-8"), salt=bytes.fromhex(salt), n=2**14, r=8, p=1)
        return hmac.compare_digest(actual, bytes.fromhex(expected))
    except (ValueError, TypeError, AttributeError):
        return False


class LMS:
    def __init__(self, store):
        self.store = store
        self.database = Path(store.directory) / "review.sqlite3"
        self._migrate()

    @contextmanager
    def connection(self):
        db = sqlite3.connect(self.database, timeout=20)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        try:
            with db:
                yield db
        finally:
            db.close()

    def _migrate(self):
        with self.connection() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    display_name TEXT NOT NULL, role TEXT NOT NULL,
                    password_hash TEXT NOT NULL, must_change_password INTEGER NOT NULL DEFAULT 1,
                    active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS login_sessions (
                    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    expires_at INTEGER NOT NULL, created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS classes (
                    id TEXT PRIMARY KEY, name TEXT NOT NULL, teacher_id TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS units (
                    id TEXT PRIMARY KEY, class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
                    title TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS enrollments (
                    class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
                    student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    PRIMARY KEY(class_id, student_id)
                );
                CREATE TABLE IF NOT EXISTS lms_assignments (
                    assignment_id TEXT PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES units(id) ON DELETE CASCADE,
                    position INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS asset_owners (
                    asset_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS lms_exports (
                    filename TEXT PRIMARY KEY, teacher_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    submission_id TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS user_views (
                    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, state TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS sessions_expiry ON login_sessions(expires_at);
                CREATE INDEX IF NOT EXISTS class_teacher ON classes(teacher_id);
            """)

    def setup_required(self):
        with self.connection() as db:
            return db.execute("SELECT 1 FROM users LIMIT 1").fetchone() is None

    def setup_admin(self, username, display_name, password):
        with self.store.lock, self.connection() as db:
            if db.execute("SELECT 1 FROM users LIMIT 1").fetchone():
                raise ReviewError("School setup is already complete.")
            user_id = identifier()
            db.execute("INSERT INTO users VALUES (?, ?, ?, 'admin', ?, 0, 1, ?)",
                       (user_id, clean(username, 100).casefold(), clean(display_name), hash_password(password), stamp()))
        return self.login(username, password)

    def login(self, username, password):
        username = clean(username, 100).casefold()
        with self.connection() as db:
            row = db.execute("SELECT * FROM users WHERE username=? AND active=1", (username,)).fetchone()
            if not row or not verify_password(password, row["password_hash"]):
                raise ReviewError("Username or password is incorrect.")
            token = secrets.token_urlsafe(32)
            now = int(time.time())
            db.execute("DELETE FROM login_sessions WHERE expires_at<=?", (now,))
            db.execute("INSERT INTO login_sessions VALUES (?, ?, ?, ?)",
                       (hashlib.sha256(token.encode()).hexdigest(), row["id"], now + SESSION_SECONDS, stamp()))
        return {"token": token, "user": self.public_user(row)}

    def logout(self, token):
        if not token:
            return
        with self.connection() as db:
            db.execute("DELETE FROM login_sessions WHERE token_hash=?", (hashlib.sha256(token.encode()).hexdigest(),))

    def session_user(self, token):
        if not token:
            return None
        with self.connection() as db:
            row = db.execute("""SELECT users.* FROM login_sessions
                JOIN users ON users.id=login_sessions.user_id
                WHERE token_hash=? AND expires_at>? AND active=1""",
                (hashlib.sha256(token.encode()).hexdigest(), int(time.time()))).fetchone()
        return dict(row) if row else None

    @staticmethod
    def public_user(row):
        return {key: row[key] for key in ("id", "username", "display_name", "role", "must_change_password", "active")}

    def create_user(self, actor, data):
        self.require(actor, "admin")
        role = data.get("role")
        if role not in ROLES:
            raise ReviewError("Choose an admin, teacher, or student role.")
        user_id = identifier()
        with self.store.lock, self.connection() as db:
            try:
                db.execute("INSERT INTO users VALUES (?, ?, ?, ?, ?, 1, 1, ?)",
                           (user_id, clean(data.get("username"), 100).casefold(), clean(data.get("display_name")),
                            role, hash_password(data.get("password")), stamp()))
            except sqlite3.IntegrityError as error:
                raise ReviewError("That username is already in use.") from error
        if role == "teacher":
            self.migrate_existing(user_id)
        return self.get_user(user_id)

    def get_user(self, user_id):
        with self.connection() as db:
            row = db.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        if not row:
            raise ReviewError("User not found.")
        return self.public_user(row)

    def reset_password(self, actor, user_id, password):
        self.require(actor, "admin")
        with self.connection() as db:
            if not db.execute("SELECT 1 FROM users WHERE id=?", (user_id,)).fetchone():
                raise ReviewError("User not found.")
            db.execute("UPDATE users SET password_hash=?, must_change_password=1 WHERE id=?", (hash_password(password), user_id))
            db.execute("DELETE FROM login_sessions WHERE user_id=?", (user_id,))

    def change_password(self, actor, current, password):
        with self.connection() as db:
            row = db.execute("SELECT * FROM users WHERE id=?", (actor["id"],)).fetchone()
            if not row or not verify_password(current, row["password_hash"]):
                raise ReviewError("Current password is incorrect.")
            db.execute("UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?", (hash_password(password), actor["id"]))

    def roster_csv(self, actor, content, temporary_password):
        self.require(actor, "admin")
        reader = csv.DictReader(io.StringIO(clean(content, 2_000_000)))
        expected = {"username", "display_name", "role"}
        if not reader.fieldnames or not expected.issubset({name.strip() for name in reader.fieldnames}):
            raise ReviewError("Roster CSV needs username, display_name, and role columns.")
        created, errors = [], []
        for line, row in enumerate(reader, 2):
            try:
                created.append(self.create_user(actor, {**row, "password": row.get("password") or temporary_password}))
            except ReviewError as error:
                errors.append({"line": line, "error": str(error)})
        return {"created": created, "errors": errors}

    def users(self, actor):
        self.require(actor, "admin")
        with self.connection() as db:
            return [self.public_user(row) for row in db.execute("SELECT * FROM users ORDER BY role, display_name")]

    @staticmethod
    def require(actor, *roles):
        if not actor or actor.get("role") not in roles:
            raise PermissionError("You do not have access to this area.")

    def migrate_existing(self, teacher_id):
        with self.store.lock, self.connection() as db:
            if db.execute("SELECT 1 FROM classes LIMIT 1").fetchone():
                return
            workspace = self.store.read()
            assignments = workspace["state"]["assignments"]
            if not assignments:
                return
            class_id, unit_id = identifier(), identifier()
            db.execute("INSERT INTO classes VALUES (?, 'Imported class', ?, ?)", (class_id, teacher_id, stamp()))
            db.execute("INSERT INTO units VALUES (?, ?, 'Existing assignments', 0)", (unit_id, class_id))
            db.executemany("INSERT OR IGNORE INTO lms_assignments VALUES (?, ?, ?)",
                           [(item["id"], unit_id, index) for index, item in enumerate(assignments)])
            db.execute("INSERT OR REPLACE INTO user_views VALUES (?, ?)",
                       (teacher_id, json.dumps(workspace["state"].get("session", {}), ensure_ascii=False)))

    def create_class(self, actor, name):
        self.require(actor, "teacher")
        key = identifier()
        with self.connection() as db:
            db.execute("INSERT INTO classes VALUES (?, ?, ?, ?)", (key, clean(name), actor["id"], stamp()))
        return key

    def create_unit(self, actor, class_id, title):
        self.require_class_teacher(actor, class_id)
        key = identifier()
        with self.connection() as db:
            position = db.execute("SELECT COALESCE(MAX(position), -1)+1 FROM units WHERE class_id=?", (class_id,)).fetchone()[0]
            db.execute("INSERT INTO units VALUES (?, ?, ?, ?)", (key, class_id, clean(title), position))
        return key

    def create_assignment(self, actor, unit_id, title, instructions="", target=""):
        class_id = self.unit_class(unit_id)
        self.require_class_teacher(actor, class_id)
        key = identifier()
        with self.store.lock:
            workspace = self.store.read()
            state = workspace["state"]
            state["assignments"].append({"id": key, "title": clean(title), "instructions": clean(instructions, 10000, False),
                                         "target": clean(target, 10000, False)})
            self.store.save(state, workspace["revision"])
            with self.connection() as db:
                position = db.execute("SELECT COALESCE(MAX(position), -1)+1 FROM lms_assignments WHERE unit_id=?", (unit_id,)).fetchone()[0]
                db.execute("INSERT INTO lms_assignments VALUES (?, ?, ?)", (key, unit_id, position))
        return key

    def import_course_package(self, actor, imported):
        self.require(actor, "teacher")
        if not isinstance(imported, dict) or not isinstance(imported.get("courses"), list):
            raise ReviewError("The browser did not send a valid course hierarchy.")
        if not 0 < len(imported["courses"]) <= 1000:
            raise ReviewError("Import between 1 and 1,000 classes at a time.")
        courses, unit_count, assignment_count = [], 0, 0
        for course in imported["courses"]:
            if not isinstance(course, dict) or not isinstance(course.get("units"), list) or not course["units"]:
                raise ReviewError("Each imported class needs at least one unit.")
            normalized_course = {"name": clean(course.get("name")), "units": []}
            for unit in course["units"]:
                if not isinstance(unit, dict) or not isinstance(unit.get("assignments"), list) or not unit["assignments"]:
                    raise ReviewError("Each imported unit needs at least one assignment.")
                assignments = []
                for assignment in unit["assignments"]:
                    if not isinstance(assignment, dict):
                        raise ReviewError("An imported assignment is invalid.")
                    assignments.append({"title": clean(assignment.get("title")),
                        "instructions": clean(assignment.get("instructions", ""), 10000, False),
                        "target": clean(assignment.get("target", ""), 10000, False)})
                assignment_count += len(assignments)
                unit_count += 1
                normalized_course["units"].append({"title": clean(unit.get("title")), "assignments": assignments})
            courses.append(normalized_course)
        if unit_count > 10000 or assignment_count > 10000:
            raise ReviewError("Import at most 10,000 units and assignments at a time.")
        class_count = len(courses)
        with self.store.lock:
            workspace = self.store.read()
            state = workspace["state"]
            class_rows, unit_rows, assignment_rows = [], [], []
            for course in courses:
                class_id = identifier()
                class_rows.append((class_id, course["name"], actor["id"], stamp()))
                for unit_position, unit in enumerate(course["units"]):
                    unit_id = identifier()
                    unit_rows.append((unit_id, class_id, unit["title"], unit_position))
                    for assignment_position, assignment in enumerate(unit["assignments"]):
                        assignment_id = identifier()
                        state["assignments"].append({"id": assignment_id, **assignment})
                        assignment_rows.append((assignment_id, unit_id, assignment_position))
            self.store.validate(state, media_review_ids=set())
            with self.connection() as db:
                current = db.execute("SELECT revision FROM workspace WHERE id=1").fetchone()[0]
                if current != workspace["revision"]:
                    raise Conflict("This workspace changed in another window. Reload and import the LMS package again.")
                db.executemany("INSERT INTO classes VALUES (?, ?, ?, ?)", class_rows)
                db.executemany("INSERT INTO units VALUES (?, ?, ?, ?)", unit_rows)
                db.executemany("INSERT INTO lms_assignments VALUES (?, ?, ?)", assignment_rows)
                db.execute("UPDATE workspace SET state=?, revision=? WHERE id=1",
                           (json.dumps(state, ensure_ascii=False), current + 1))
        return {"format": clean(imported.get("format", "LMS export"), 100), "classes": class_count,
                "units": unit_count, "assignments": assignment_count}

    def enroll(self, actor, class_id, student_ids):
        self.require_class_teacher(actor, class_id)
        if not isinstance(student_ids, list):
            raise ReviewError("Choose students to enroll.")
        with self.connection() as db:
            valid = {row[0] for row in db.execute("SELECT id FROM users WHERE role='student' AND active=1")}
            if any(item not in valid for item in student_ids):
                raise ReviewError("One or more students are unavailable.")
            db.execute("DELETE FROM enrollments WHERE class_id=?", (class_id,))
            db.executemany("INSERT INTO enrollments VALUES (?, ?)", [(class_id, item) for item in set(student_ids)])

    def unit_class(self, unit_id):
        with self.connection() as db:
            row = db.execute("SELECT class_id FROM units WHERE id=?", (unit_id,)).fetchone()
        if not row:
            raise ReviewError("Unit not found.")
        return row[0]

    def require_class_teacher(self, actor, class_id):
        self.require(actor, "teacher")
        with self.connection() as db:
            row = db.execute("SELECT 1 FROM classes WHERE id=? AND teacher_id=?", (class_id, actor["id"])).fetchone()
        if not row:
            raise PermissionError("You do not have access to this class.")

    def assignment_ids(self, actor):
        with self.connection() as db:
            if actor["role"] == "teacher":
                rows = db.execute("""SELECT la.assignment_id FROM lms_assignments la JOIN units u ON u.id=la.unit_id
                    JOIN classes c ON c.id=u.class_id WHERE c.teacher_id=?""", (actor["id"],))
            elif actor["role"] == "student":
                rows = db.execute("""SELECT la.assignment_id FROM lms_assignments la JOIN units u ON u.id=la.unit_id
                    JOIN enrollments e ON e.class_id=u.class_id WHERE e.student_id=?""", (actor["id"],))
            else:
                rows = []
            return {row[0] for row in rows}

    def require_teacher_assignment(self, actor, assignment_id):
        self.require(actor, "teacher")
        if assignment_id not in self.assignment_ids(actor):
            raise PermissionError("You do not have access to this assignment.")

    def require_teacher_submission(self, actor, submission_id):
        self.require(actor, "teacher")
        allowed = self.assignment_ids(actor)
        submission = next((item for item in self.store.read()["state"]["submissions"] if item["id"] == submission_id), None)
        if not submission or submission["assignment_id"] not in allowed:
            raise PermissionError("You do not have access to this submission.")
        return submission

    def teacher_workspace(self, actor, source_folder=None):
        self.require(actor, "teacher")
        workspace = self.filter_teacher_workspace(actor, self.store.read(source_folder=source_folder))
        with self.connection() as db:
            row = db.execute("SELECT state FROM user_views WHERE user_id=?", (actor["id"],)).fetchone()
        if row:
            workspace["state"]["session"] = json.loads(row[0])
        else:
            session = workspace["state"].get("session", {}).copy()
            for key in ("source_folder", "assignment_id", "submission_id", "feedback_id", "marked_in", "marked_out"):
                session.pop(key, None)
            workspace["state"]["session"] = session
        return workspace

    def student_workspace(self, actor):
        """Return the review-studio document filtered to one student's view."""
        self.require(actor, "student")
        workspace = self.store.read(source_folder="")
        state = workspace["state"]
        allowed_assignments = self.assignment_ids(actor)
        state["assignments"] = [item for item in state["assignments"] if item["id"] in allowed_assignments]
        state["library"] = []

        submissions = []
        asset_ids = set()
        for source in state["submissions"]:
            if source.get("student_id") != actor["id"] or source.get("assignment_id") not in allowed_assignments:
                continue
            original = source.copy()
            original["source_submission_id"] = source["id"]
            original["name"] = "Your upload"
            original["status"] = "Submitted"
            original["feedback"] = []
            original.pop("private_note", None)
            for key in ("last_export", "export_count", "evaluated_export_count", "evaluated_uploaded"):
                original.pop(key, None)
            if source.get("published"):
                original["feedback"] = []
                for item in source.get("feedback", []):
                    public_item = item.copy()
                    public_item.pop("private_note", None)
                    original["feedback"].append(public_item)
                    asset_ids.update(clip["asset_id"] for clip in public_item.get("clips", []))
                if source.get("correction"):
                    original["correction"] = source["correction"].copy()
                    asset_ids.add(source["correction"]["asset_id"])
            else:
                original.pop("correction", None)
            submissions.append(original)
            asset_ids.add(source["asset_id"])

            if source.get("evaluated_asset_id"):
                evaluated = {
                    **original,
                    "id": f"{source['id']}-evaluated",
                    "asset_id": source["evaluated_asset_id"],
                    "name": "Teacher evaluated",
                    "status": "Evaluation complete",
                    "position": 0,
                    "feedback": [],
                }
                evaluated.pop("correction", None)
                submissions.append(evaluated)
                asset_ids.add(source["evaluated_asset_id"])

        state["submissions"] = submissions
        selected_assignment = submissions[0]["assignment_id"] if submissions else (
            state["assignments"][0]["id"] if state["assignments"] else None
        )
        state["session"] = {
            "scale": 1,
            "countdown": 3,
            "source_folder": "",
            "assignment_id": selected_assignment,
            "submission_id": submissions[0]["id"] if submissions else None,
            "feedback_id": submissions[0]["feedback"][0]["id"] if submissions and submissions[0]["feedback"] else None,
            "gamepad": {},
            "shortcuts": {},
        }
        workspace["assets"] = [
            {key: asset[key] for key in ("id", "name", "original", "kind", "duration") if key in asset}
            for asset in workspace["assets"] if asset["id"] in asset_ids
        ]
        workspace["not_submitted"] = []
        return workspace

    def filter_teacher_workspace(self, actor, workspace):
        self.require(actor, "teacher")
        allowed = self.assignment_ids(actor)
        state = workspace["state"]
        state["assignments"] = [item for item in state["assignments"] if item["id"] in allowed]
        state["submissions"] = [item for item in state["submissions"] if item["assignment_id"] in allowed]
        asset_ids = {item["asset_id"] for item in state["submissions"]}
        asset_ids.update(item["evaluated_asset_id"] for item in state["submissions"] if item.get("evaluated_asset_id"))
        asset_ids.update(entry["asset_id"] for entry in state["library"])
        for item in state["submissions"]:
            asset_ids.update(clip["asset_id"] for feedback in item.get("feedback", []) for clip in feedback.get("clips", []))
            if item.get("correction"):
                asset_ids.add(item["correction"]["asset_id"])
        workspace["assets"] = [asset for asset in workspace["assets"] if asset["id"] in asset_ids]
        return workspace

    def save_teacher_workspace(self, actor, state, revision, preserve_view=False):
        self.require(actor, "teacher")
        allowed = self.assignment_ids(actor)
        if any(item.get("id") not in allowed for item in state.get("assignments", [])):
            raise PermissionError("A teacher cannot edit another class.")
        if any(item.get("assignment_id") not in allowed for item in state.get("submissions", [])):
            raise PermissionError("A teacher cannot edit another class.")
        with self.store.lock:
            full = self.store.read()
            if full["revision"] != revision:
                raise Conflict("This workspace changed in another window. Reload before editing so saved work is not overwritten.")
            merged = full["state"]
            merged["assignments"] = [item for item in merged["assignments"] if item["id"] not in allowed] + state["assignments"]
            merged["submissions"] = [item for item in merged["submissions"] if item["assignment_id"] not in allowed] + state["submissions"]
            merged["library"] = state["library"]
            teacher_view = state["session"]
            next_revision = self.store.save(merged, revision, preserve_view=True)
            with self.connection() as db:
                db.execute("INSERT OR REPLACE INTO user_views VALUES (?, ?)",
                           (actor["id"], json.dumps(teacher_view, ensure_ascii=False)))
            return next_revision

    def dashboard(self, actor):
        if actor["role"] == "admin":
            return {"user": self.public_user(actor), "users": self.users(actor)}
        with self.connection() as db:
            if actor["role"] == "teacher":
                classes = [dict(row) for row in db.execute("SELECT id, name FROM classes WHERE teacher_id=? ORDER BY name", (actor["id"],))]
                students = [self.public_user(row) for row in db.execute("SELECT * FROM users WHERE role='student' AND active=1 ORDER BY display_name")]
                for course in classes:
                    course["student_ids"] = [row[0] for row in db.execute("SELECT student_id FROM enrollments WHERE class_id=?", (course["id"],))]
                    course["units"] = [dict(row) for row in db.execute("SELECT id, title FROM units WHERE class_id=? ORDER BY position, title", (course["id"],))]
                    for unit in course["units"]:
                        unit["assignments"] = [dict(row) for row in db.execute("SELECT assignment_id FROM lms_assignments WHERE unit_id=? ORDER BY position", (unit["id"],))]
                titles = {item["id"]: item for item in self.store.read()["state"]["assignments"]}
                for course in classes:
                    for unit in course["units"]:
                        unit["assignments"] = [titles[row["assignment_id"]] for row in unit["assignments"] if row["assignment_id"] in titles]
                return {"user": self.public_user(actor), "classes": classes, "students": students}
            self.require(actor, "student")
            classes = [dict(row) for row in db.execute("""SELECT c.id, c.name FROM classes c JOIN enrollments e ON e.class_id=c.id
                WHERE e.student_id=? ORDER BY c.name""", (actor["id"],))]
            workspace = self.store.read()["state"]
            titles = {item["id"]: item for item in workspace["assignments"]}
            submissions = {item["assignment_id"]: item for item in workspace["submissions"] if item.get("student_id") == actor["id"]}
            for course in classes:
                course["units"] = [dict(row) for row in db.execute("SELECT id, title FROM units WHERE class_id=? ORDER BY position", (course["id"],))]
                for unit in course["units"]:
                    entries = []
                    for row in db.execute("SELECT assignment_id FROM lms_assignments WHERE unit_id=? ORDER BY position", (unit["id"],)):
                        if row[0] in titles:
                            submission = submissions.get(row[0])
                            public_submission = None
                            if submission:
                                legacy_evaluated = bool(submission.get("submission_locked") and
                                                        submission.get("evaluated_filename") and
                                                        not submission.get("evaluated_asset_id"))
                                public_submission = {
                                    "id": submission["id"],
                                    "asset_id": submission["asset_id"],
                                    "original_asset_id": None if legacy_evaluated else submission["asset_id"],
                                    "evaluated_asset_id": submission.get("evaluated_asset_id") or
                                        (submission["asset_id"] if legacy_evaluated else None),
                                    "evaluated_filename": submission.get("evaluated_filename"),
                                    "status": submission["status"],
                                    "published": bool(submission.get("published")),
                                    "locked": bool(submission.get("submission_locked")),
                                }
                            entries.append({**titles[row[0]], "submission": public_submission})
                    unit["assignments"] = entries
            return {"user": self.public_user(actor), "classes": classes}

    def submit_video(self, actor, assignment_id, stream, length, filename):
        self.require(actor, "student")
        if assignment_id not in self.assignment_ids(actor):
            raise PermissionError("You do not have access to this assignment.")
        existing = next((item for item in self.store.read()["state"]["submissions"]
                         if item["assignment_id"] == assignment_id and item.get("student_id") == actor["id"]), None)
        if existing and existing.get("submission_locked"):
            raise ReviewError("This assignment is closed for video submissions.")
        extension = Path(str(filename or "")).suffix.lower()
        if not re.fullmatch(r"\.[a-z0-9]{1,10}", extension):
            extension = ".mp4"
        # The username is the school-facing student ID. Keep managed uploads
        # recognizable on disk without exposing the internal UUID user key.
        stem = f"{actor['display_name']}_{actor['username']}"
        stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", stem).strip(" .") or "student"
        storage_filename = stem[:255 - len(extension)].rstrip(" .") + extension
        asset = self.store.upload(stream, length, storage_filename, "submission", source_folder="",
                                  storage_filename=storage_filename)
        old_assets = set()
        try:
            with self.store.lock:
                workspace = self.store.read()
                state = workspace["state"]
                old = next((item for item in state["submissions"] if item["assignment_id"] == assignment_id and item.get("student_id") == actor["id"]), None)
                if old and old.get("submission_locked"):
                    raise ReviewError("This assignment is closed for video submissions.")
                if old:
                    old_assets.add(old["asset_id"])
                    if old.get("evaluated_asset_id"):
                        old_assets.add(old["evaluated_asset_id"])
                    old_assets.update(clip["asset_id"] for item in old.get("feedback", []) for clip in item.get("clips", []))
                    if old.get("correction"):
                        old_assets.add(old["correction"]["asset_id"])
                    state["submissions"].remove(old)
                state["submissions"].append({"id": identifier(), "assignment_id": assignment_id, "asset_id": asset["id"],
                    "student_id": actor["id"], "name": actor["display_name"], "status": "Unreviewed", "position": 0,
                    "feedback": [], "published": False})
                self.store.save(state, workspace["revision"])
        except Exception:
            self._delete_asset(asset["id"])
            raise
        current = self.store.read()["state"]
        retained = {item["asset_id"] for item in current["submissions"]}
        retained.update(item["evaluated_asset_id"] for item in current["submissions"] if item.get("evaluated_asset_id"))
        retained.update(entry["asset_id"] for entry in current["library"])
        retained.update(clip["asset_id"] for item in current["submissions"] for feedback in item.get("feedback", []) for clip in feedback.get("clips", []))
        retained.update(item["correction"]["asset_id"] for item in current["submissions"] if item.get("correction"))
        for old_asset in old_assets - retained:
            self._delete_asset(old_asset)
        return self.dashboard(actor)

    def submit_evaluated_video(self, actor, submission_id, stream, length, filename):
        original = self.require_teacher_submission(actor, submission_id)
        last_export = original.get("last_export") or {}
        if not str(last_export.get("filename", "")).lower().endswith(".mp4"):
            raise ReviewError("Export an evaluated MP4 before submitting it.")
        original = next(item for item in self.store.read()["state"]["submissions"] if item["id"] == submission_id)
        filename = Path(clean(filename, 255)).name
        if filename != last_export["filename"] or not self.can_access_export(actor, filename):
            raise PermissionError("You can submit only the current evaluated export for this student.")
        suffix = Path(filename).suffix or ".mp4"
        stem = Path(filename).stem
        if "evaluated" not in stem.casefold():
            filename = f"{stem}-evaluated{suffix}"
        asset = self.store.upload(stream, length, filename, "submission", source_folder="")
        old_asset_id = None
        try:
            with self.store.lock:
                workspace = self.store.read()
                submission = next((item for item in workspace["state"]["submissions"] if item["id"] == submission_id), None)
                if not submission or submission.get("student_id") != original.get("student_id"):
                    raise ReviewError("This submission changed while the evaluated video was uploading. Reload and retry.")
                old_asset_id = submission.get("evaluated_asset_id")
                submission["evaluated_asset_id"] = asset["id"]
                submission["submission_locked"] = True
                submission["evaluated_filename"] = filename
                submission["published"] = False
                self.store.save(workspace["state"], workspace["revision"])
        except Exception:
            self._delete_asset(asset["id"])
            raise
        current = self.store.read()["state"]
        retained = {item["asset_id"] for item in current["submissions"]}
        retained.update(item["evaluated_asset_id"] for item in current["submissions"] if item.get("evaluated_asset_id"))
        retained.update(entry["asset_id"] for entry in current["library"])
        retained.update(clip["asset_id"] for item in current["submissions"] for feedback in item.get("feedback", []) for clip in feedback.get("clips", []))
        retained.update(item["correction"]["asset_id"] for item in current["submissions"] if item.get("correction"))
        if old_asset_id and old_asset_id not in retained:
            self._delete_asset(old_asset_id)
        return {"ok": True, "filename": filename, "submission_id": submission_id, "asset_id": asset["id"]}

    def _delete_asset(self, asset_id):
        try:
            asset = self.store.asset(asset_id)
        except ReviewError:
            return
        media = Path(asset.get("media_directory") or self.store.media)
        for name in (asset.get("filename"), asset.get("thumbnail")):
            if name:
                path = (media / name).resolve()
                if path.parent == media.resolve():
                    try:
                        path.unlink(missing_ok=True)
                    except OSError:
                        pass
        with self.connection() as db:
            db.execute("DELETE FROM assets WHERE id=?", (asset_id,))
            db.execute("DELETE FROM asset_owners WHERE asset_id=?", (asset_id,))

    def publish(self, actor, submission_id):
        self.require(actor, "teacher")
        allowed = self.assignment_ids(actor)
        with self.store.lock:
            workspace = self.store.read()
            submission = next((item for item in workspace["state"]["submissions"] if item["id"] == submission_id), None)
            if not submission or submission["assignment_id"] not in allowed:
                raise PermissionError("You do not have access to this submission.")
            if submission["status"] not in ("Ready", "Exported"):
                raise ReviewError("Mark the review ready before publishing it.")
            submission["published"] = True
            self.store.save(workspace["state"], workspace["revision"])

    def student_submission(self, actor, submission_id, published=False):
        self.require(actor, "student")
        submission = next((item for item in self.store.read()["state"]["submissions"] if item["id"] == submission_id), None)
        if not submission or submission.get("student_id") != actor["id"]:
            raise PermissionError("You do not have access to this submission.")
        if published and not submission.get("published"):
            raise PermissionError("Feedback has not been published.")
        return submission

    def can_access_asset(self, actor, asset_id):
        if actor["role"] == "teacher":
            with self.connection() as db:
                if db.execute("SELECT 1 FROM asset_owners WHERE asset_id=? AND user_id=?", (asset_id, actor["id"])).fetchone():
                    return True
            workspace = self.teacher_workspace(actor)
            return any(asset["id"] == asset_id for asset in workspace["assets"])
        if actor["role"] == "student":
            state = self.store.read()["state"]
            for submission in state["submissions"]:
                if submission.get("student_id") != actor["id"]:
                    continue
                if submission["asset_id"] == asset_id:
                    return True
                if submission.get("evaluated_asset_id") == asset_id:
                    return True
                if submission.get("published"):
                    clips = [clip["asset_id"] for item in submission.get("feedback", []) for clip in item.get("clips", [])]
                    if asset_id in clips or (submission.get("correction") or {}).get("asset_id") == asset_id:
                        return True
        return False

    def claim_asset(self, actor, asset_id):
        self.require(actor, "teacher", "student")
        with self.connection() as db:
            db.execute("INSERT OR REPLACE INTO asset_owners VALUES (?, ?)", (asset_id, actor["id"]))

    def claim_export(self, actor, result):
        if not result or not result.get("filename") or not result.get("submission_id"):
            return
        self.require_teacher_submission(actor, result["submission_id"])
        with self.connection() as db:
            db.execute("INSERT OR REPLACE INTO lms_exports VALUES (?, ?, ?)",
                       (result["filename"], actor["id"], result["submission_id"]))

    def can_access_export(self, actor, filename):
        self.require(actor, "teacher")
        with self.connection() as db:
            if db.execute("SELECT 1 FROM lms_exports WHERE filename=? AND teacher_id=?", (filename, actor["id"])).fetchone():
                return True
        allowed = self.assignment_ids(actor)
        return any(item["assignment_id"] in allowed and (item.get("last_export") or {}).get("filename") == filename
                   for item in self.store.read()["state"]["submissions"])

    def can_access_evaluated_path(self, actor, value):
        self.require(actor, "teacher")
        try:
            target = Path(value).resolve()
        except (OSError, ValueError):
            return False
        workspace = self.teacher_workspace(actor)
        assets = {asset["id"]: asset for asset in workspace["assets"]}
        for submission in workspace["state"]["submissions"]:
            source = assets.get(submission["asset_id"], {}).get("source_path")
            if source and target.parent == Path(source).resolve().parent / "evaluated":
                return True
        return False
