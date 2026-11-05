"""Explicit, server-side copies of assignment videos into private Cloudflare R2."""
import mimetypes
import os
import re
import uuid
from pathlib import Path

from .store import ReviewError


def folder_segment(value):
    if not isinstance(value, str) or not value.strip() or len(value) > 200:
        raise ReviewError("Class, lesson, and assignment names are required (200 characters maximum).")
    segment = re.sub(r"[^\w-]+", "-", value, flags=re.UNICODE).strip("-_")
    if not segment:
        raise ReviewError("Folder names must contain letters or numbers.")
    return segment


class R2Storage:
    bucket = "asl-lms"

    def upload(self, path, hierarchy, kind, submission_id):
        account = os.environ.get("R2_ACCOUNT_ID", "")
        access = os.environ.get("R2_ACCESS_KEY_ID", "")
        secret = os.environ.get("R2_SECRET_ACCESS_KEY", "")
        if not (re.fullmatch(r"[a-fA-F0-9]{32}", account) and access and secret):
            raise ReviewError("R2 is not configured. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY on the server.")
        path = Path(path)
        folders = "/".join(folder_segment(name) for name in hierarchy)
        filename = folder_segment(path.stem[:180]) + path.suffix.lower()
        key = f"{folders}/{kind}/{folder_segment(submission_id)}/{uuid.uuid4().hex}-{filename}"
        try:
            import boto3
            from botocore.config import Config
        except ImportError:
            raise ReviewError("R2 uploads require boto3. Install the server requirements.") from None
        try:
            client = boto3.client("s3", endpoint_url=f"https://{account}.r2.cloudflarestorage.com",
                                  aws_access_key_id=access, aws_secret_access_key=secret, region_name="auto",
                                  config=Config(signature_version="s3v4", connect_timeout=10, read_timeout=60,
                                                retries={"max_attempts": 2}))
            client.upload_file(str(path), self.bucket, key,
                               ExtraArgs={"ContentType": mimetypes.guess_type(path.name)[0] or "application/octet-stream"})
        except Exception:
            raise ReviewError("R2 upload failed. Check the server credentials and bucket permissions, then retry. Your local video is preserved.") from None
        return {"bucket": self.bucket, "key": key}


def upload_assignment_video(store, lms, actor, data, storage):
    submission_id = data.get("submission_id")
    kind = data.get("kind")
    if kind not in {"submissions", "evaluated"}:
        raise ReviewError("Choose a submission or evaluated video to upload.")
    if lms:
        if actor["role"] == "student" and kind == "submissions":
            submission = lms.student_submission(actor, submission_id)
            if submission["assignment_id"] not in lms.assignment_ids(actor):
                raise PermissionError("You do not have access to this assignment.")
        else:
            submission = lms.require_teacher_submission(actor, submission_id)
        assignment_id = submission["assignment_id"]
        with lms.connection() as db:
            row = db.execute("""SELECT c.name, c.id, u.title, u.id FROM lms_assignments la
                JOIN units u ON u.id=la.unit_id JOIN classes c ON c.id=u.class_id
                WHERE la.assignment_id=?""", (assignment_id,)).fetchone()
        assignment = next(item for item in store.read()["state"]["assignments"] if item["id"] == assignment_id)
        hierarchy = [f"{row[0][:150]}--{row[1]}", f"{row[2][:150]}--{row[3]}", f"{assignment['title'][:150]}--{assignment_id}"]
    else:
        submission = next((item for item in store.read()["state"]["submissions"] if item["id"] == submission_id), None)
        if not submission:
            raise ReviewError("Select a saved submission first.")
        hierarchy = [data.get("class_name"), data.get("lesson_name"), data.get("assignment_name")]
    if kind == "submissions":
        path = store.media_path(submission["asset_id"])
    else:
        last = submission.get("last_export") or {}
        if not str(last.get("filename", "")).lower().endswith(".mp4"):
            raise ReviewError("Export an evaluated MP4 before uploading it to R2.")
        if lms and not lms.can_access_export(actor, last["filename"]):
            raise PermissionError("You do not have access to this evaluated export.")
        # Resolve the registered export, never a client-supplied filesystem path.
        path = store.export_path(last["filename"])
        if str(path.resolve()) != str(Path(last.get("path", "")).resolve()):
            raise ReviewError("The evaluated export has moved or been replaced. Export it again before uploading.")
    return storage.upload(path, hierarchy, kind, submission["id"])
