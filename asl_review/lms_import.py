from __future__ import annotations

import csv
import gzip
import html
import io
import json
import re
import tarfile
import zipfile
from pathlib import PurePosixPath
from xml.etree import ElementTree as ET

from .store import ReviewError


MAX_PACKAGE_BYTES = 256 * 1024 * 1024
MAX_ARCHIVE_FILES = 10_000
MAX_ARCHIVE_CONTENT = 512 * 1024 * 1024
MAX_DOCUMENT_BYTES = 12 * 1024 * 1024
DOCUMENT_SUFFIXES = {".xml", ".json", ".csv", ".html", ".htm", ".txt"}


def local_name(tag):
    return str(tag).rsplit("}", 1)[-1].casefold()


def child(element, name):
    wanted = name.casefold()
    return next((item for item in element if local_name(item.tag) == wanted), None)


def descendants(element, name):
    wanted = name.casefold()
    return [item for item in element.iter() if local_name(item.tag) == wanted]


def node_text(element, name=None):
    target = child(element, name) if name else element
    return clean_text("".join(target.itertext())) if target is not None else ""


def clean_text(value, maximum=10_000):
    if value is None:
        return ""
    text = str(value)
    if "<" in text and ">" in text:
        text = re.sub(r"(?i)<\s*br\s*/?\s*>", "\n", text)
        text = re.sub(r"(?i)</\s*(?:p|div|li|h[1-6])\s*>", "\n", text)
        text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text).replace("\x00", "")
    text = re.sub(r"[ \t\f\v]+", " ", text)
    text = re.sub(r" *\r?\n *", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return text[:maximum]


def first_value(record, *keys):
    folded = {str(key).casefold(): value for key, value in record.items()}
    for key in keys:
        value = folded.get(key.casefold())
        if value not in (None, "", []):
            return value
    return ""


def decode_document(data):
    for encoding in ("utf-8-sig", "utf-16", "cp1252"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise ReviewError("The package contains a text file with an unsupported encoding.")


def safe_archive_name(name):
    normalized = str(name).replace("\\", "/").lstrip("/")
    path = PurePosixPath(normalized)
    if not normalized or any(part in ("", ".", "..") for part in path.parts):
        return None
    return str(path)


def read_archive(payload):
    documents = {}
    total = 0
    if zipfile.is_zipfile(io.BytesIO(payload)):
        try:
            with zipfile.ZipFile(io.BytesIO(payload)) as archive:
                files = [item for item in archive.infolist() if not item.is_dir()]
                if len(files) > MAX_ARCHIVE_FILES:
                    raise ReviewError("This package contains too many files.")
                for item in files:
                    if item.flag_bits & 1:
                        raise ReviewError("Password-protected LMS packages are not supported.")
                    total += item.file_size
                    if total > MAX_ARCHIVE_CONTENT:
                        raise ReviewError("The expanded LMS package is too large.")
                    name = safe_archive_name(item.filename)
                    if not name or PurePosixPath(name).suffix.casefold() not in DOCUMENT_SUFFIXES:
                        continue
                    if item.file_size > MAX_DOCUMENT_BYTES:
                        continue
                    documents[name] = archive.read(item)
        except (zipfile.BadZipFile, RuntimeError, OSError) as error:
            raise ReviewError("The ZIP export could not be read.") from error
        return documents, "zip"
    try:
        with tarfile.open(fileobj=io.BytesIO(payload), mode="r:*") as archive:
            members = [item for item in archive.getmembers() if item.isfile()]
            if len(members) > MAX_ARCHIVE_FILES:
                raise ReviewError("This package contains too many files.")
            for item in members:
                total += item.size
                if total > MAX_ARCHIVE_CONTENT:
                    raise ReviewError("The expanded LMS package is too large.")
                name = safe_archive_name(item.name)
                if not name or PurePosixPath(name).suffix.casefold() not in DOCUMENT_SUFFIXES:
                    continue
                if item.size > MAX_DOCUMENT_BYTES:
                    continue
                source = archive.extractfile(item)
                if source:
                    documents[name] = source.read()
        return documents, "tar"
    except (tarfile.TarError, gzip.BadGzipFile, OSError):
        return None, None


def parse_xml(data, label):
    try:
        return ET.fromstring(data)
    except (ET.ParseError, ValueError) as error:
        raise ReviewError(f"The {label} XML is invalid.") from error


def resource_details(resource, documents, base):
    title = node_text(resource, "title")
    description = node_text(resource, "description")
    candidates = []
    href = resource.attrib.get("href")
    if href:
        candidates.append(href)
    candidates.extend(item.attrib.get("href", "") for item in descendants(resource, "file"))
    for relative in candidates:
        relative = relative.replace("$IMS-CC-FILEBASE$/", "").lstrip("/")
        path = str(PurePosixPath(base, relative)) if base not in ("", ".") else relative
        data = documents.get(path) or documents.get(relative)
        if not data or PurePosixPath(relative).suffix.casefold() not in {".xml", ".html", ".htm", ".txt"}:
            continue
        if PurePosixPath(relative).suffix.casefold() == ".xml":
            try:
                root = ET.fromstring(data)
            except ET.ParseError:
                continue
            title = title or next((node_text(item) for item in root.iter() if local_name(item.tag) in {"title", "name"} and node_text(item)), "")
            description = description or next((node_text(item) for item in root.iter()
                if local_name(item.tag) in {"description", "instructions", "text", "intro"} and node_text(item)), "")
        elif not description:
            description = clean_text(decode_document(data))
        if title and description:
            break
    return title, description


def is_assignment_resource(resource):
    kind = " ".join(str(value) for key, value in resource.attrib.items() if local_name(key) in {"type", "href"}).casefold()
    return any(marker in kind for marker in (
        "assignment", "assessment", "imsqti", "quiz", "discussion", "lti", "externaltool"
    ))


def parse_common_cartridge(documents):
    manifest_name = next((name for name in documents if name.casefold().endswith("imsmanifest.xml")), None)
    if not manifest_name:
        return None
    root = parse_xml(documents[manifest_name], "IMS manifest")
    if local_name(root.tag) != "manifest":
        return None
    base = str(PurePosixPath(manifest_name).parent)
    resources = {item.attrib.get("identifier"): item for item in descendants(root, "resource") if item.attrib.get("identifier")}
    organization = next(iter(descendants(root, "organization")), None)
    course_title = ""
    if organization is not None:
        course_title = node_text(organization, "title")
    if not course_title:
        title_nodes = descendants(root, "title")
        course_title = node_text(title_nodes[0]) if title_nodes else "Imported LMS course"
    units = []
    assigned = set()

    def assignments_below(item):
        result = []
        for nested in item.iter():
            if local_name(nested.tag) != "item":
                continue
            reference = nested.attrib.get("identifierref")
            resource = resources.get(reference)
            if not resource or not is_assignment_resource(resource):
                continue
            title, description = resource_details(resource, documents, base)
            title = node_text(nested, "title") or title
            if title and reference not in assigned:
                assigned.add(reference)
                result.append({"title": title, "instructions": description, "target": ""})
        return result

    module_name = next((name for name in documents if name.casefold().endswith("course_settings/module_meta.xml")), None)
    if module_name:
        module_root = parse_xml(documents[module_name], "course module")
        for module in descendants(module_root, "module"):
            found = []
            for item in descendants(module, "item"):
                reference = item.attrib.get("identifierref") or node_text(item, "identifierref")
                content_type = node_text(item, "content_type").casefold()
                resource = resources.get(reference)
                if not reference or reference in assigned or not resource:
                    continue
                if not is_assignment_resource(resource) and content_type not in {
                    "assignment", "quiz", "discussion", "externaltool", "contextmoduleexternaltool"
                }:
                    continue
                title, description = resource_details(resource, documents, base)
                title = node_text(item, "title") or title
                if title:
                    assigned.add(reference)
                    found.append({"title": title, "instructions": description, "target": ""})
            if found:
                units.append({"title": node_text(module, "title") or "Imported assignments", "assignments": found})
    if organization is not None and not units:
        for item in organization:
            if local_name(item.tag) != "item":
                continue
            found = assignments_below(item)
            if found:
                reference = item.attrib.get("identifierref")
                unit_title = node_text(item, "title")
                if reference in assigned and len(found) == 1:
                    unit_title = "Imported assignments"
                units.append({"title": unit_title or "Imported assignments", "assignments": found})
    remaining = []
    for reference, resource in resources.items():
        if reference in assigned or not is_assignment_resource(resource):
            continue
        title, description = resource_details(resource, documents, base)
        if title:
            remaining.append({"title": title, "instructions": description, "target": ""})
    if remaining:
        units.append({"title": "Imported assignments", "assignments": remaining})
    if not units:
        raise ReviewError("The IMS/Common Cartridge package does not contain recognizable assignments.")
    return {"format": "IMS Common Cartridge", "courses": [{"name": course_title, "units": units}], "warnings": []}


def parse_moodle(documents):
    backup_name = next((name for name in documents if name.casefold().endswith("moodle_backup.xml")), None)
    activity_files = [(name, data) for name, data in documents.items()
                      if re.search(r"(?i)(?:^|/)activities/[^/]+/(?:assign|quiz|lesson|workshop|forum|choice|data)\.xml$", name)]
    if not backup_name and not activity_files:
        return None
    course_title = "Imported Moodle course"
    course_name = next((name for name in documents if re.search(r"(?i)(?:^|/)course/course\.xml$", name)), None)
    if course_name:
        root = parse_xml(documents[course_name], "Moodle course")
        course_title = next((node_text(item) for item in root.iter()
                             if local_name(item.tag) in {"fullname", "shortname"} and node_text(item)), course_title)
    section_names = {}
    for name, data in documents.items():
        if not re.search(r"(?i)(?:^|/)sections/[^/]+/section\.xml$", name):
            continue
        root = parse_xml(data, "Moodle section")
        section_id = next((node_text(item) for item in root.iter() if local_name(item.tag) in {"sectionid", "id"}), "")
        section_title = next((node_text(item) for item in root.iter() if local_name(item.tag) == "name" and node_text(item)), "")
        if section_id:
            section_names[section_id] = section_title or "Course content"
    units = {}
    for name, data in activity_files:
        root = parse_xml(data, "Moodle activity")
        activity = next((item for item in root.iter() if local_name(item.tag) in {"assign", "quiz", "lesson", "workshop", "forum", "choice", "data"}), root)
        title = next((node_text(item) for item in activity.iter() if local_name(item.tag) == "name" and node_text(item)), "")
        if not title:
            continue
        description = next((node_text(item) for item in activity.iter()
                            if local_name(item.tag) in {"intro", "description", "instructions"} and node_text(item)), "")
        section_id = next((node_text(item) for item in root.iter() if local_name(item.tag) in {"sectionid", "section"}), "")
        section = section_names.get(section_id, "Imported assignments")
        units.setdefault(section, []).append({"title": title, "instructions": description, "target": ""})
    if not units:
        raise ReviewError("The Moodle backup does not contain recognizable assignments or activities.")
    return {"format": "Moodle backup", "courses": [{"name": course_title, "units": [
        {"title": title, "assignments": assignments} for title, assignments in units.items()
    ]}], "warnings": []}


def normalized_json_courses(value):
    source = value.get("courses") if isinstance(value, dict) else value
    if not isinstance(source, list):
        return []
    courses = []
    for course in source:
        if not isinstance(course, dict):
            continue
        name = clean_text(first_value(course, "name", "title", "course_name"), 200)
        unit_source = first_value(course, "units", "modules", "topics", "sections")
        if not name or not isinstance(unit_source, list):
            continue
        units = []
        for unit in unit_source:
            if not isinstance(unit, dict):
                continue
            title = clean_text(first_value(unit, "title", "name", "unit_name", "module_name"), 200) or "Imported assignments"
            assignment_source = first_value(unit, "assignments", "coursework", "activities", "items")
            if not isinstance(assignment_source, list):
                continue
            assignments = []
            for item in assignment_source:
                if not isinstance(item, dict):
                    continue
                assignment_title = clean_text(first_value(item, "title", "name", "assignment_name"), 200)
                if assignment_title:
                    assignments.append({"title": assignment_title,
                        "instructions": clean_text(first_value(item, "instructions", "description", "text", "details")),
                        "target": clean_text(first_value(item, "target", "prompt"))})
            if assignments:
                units.append({"title": title, "assignments": assignments})
        if units:
            courses.append({"name": name, "units": units})
    return courses


def parse_json_documents(documents):
    parsed = []
    for name, data in documents.items():
        if PurePosixPath(name).suffix.casefold() != ".json":
            continue
        try:
            value = json.loads(decode_document(data))
        except (json.JSONDecodeError, ReviewError):
            continue
        parsed.append((name, value))
        courses = normalized_json_courses(value)
        if courses:
            return {"format": "LMS JSON export", "courses": courses, "warnings": []}
    course_names = {}
    topics = {}
    work = []
    for name, value in parsed:
        records = value if isinstance(value, list) else [value]
        for record in records:
            if not isinstance(record, dict):
                continue
            course_id = str(first_value(record, "courseId", "course_id", "ownerId") or "")
            title = clean_text(first_value(record, "title", "name"), 200)
            path_parts = PurePosixPath(name).parts
            inferred_course = next((part for part in reversed(path_parts[:-1]) if part.casefold() not in
                                    {"classroom", "courses", "coursework", "assignments", "topics"}), "")
            if ("courseState" in record or "course_state" in record) and title:
                course_names[str(first_value(record, "id", "courseId") or course_id or inferred_course)] = title
                continue
            topic_id = str(first_value(record, "topicId", "topic_id", "id") or "")
            if "topic" in PurePosixPath(name).name.casefold() and title and topic_id:
                topics[(course_id, topic_id)] = title
                continue
            description = clean_text(first_value(record, "description", "instructions", "text", "details"))
            looks_like_work = bool(title and (description or any(key in record for key in
                ("workType", "work_type", "dueDate", "due_date", "materials", "maxPoints", "state"))))
            if looks_like_work:
                work.append((course_id or inferred_course or "course", topic_id, inferred_course, title, description))
    if not work:
        return None
    grouped = {}
    for course_id, topic_id, inferred, title, description in work:
        course_title = course_names.get(course_id) or inferred or "Imported Google Classroom course"
        unit_title = topics.get((course_id, topic_id)) or "Imported assignments"
        grouped.setdefault(course_title, {}).setdefault(unit_title, []).append(
            {"title": title, "instructions": description, "target": ""})
    return {"format": "Google Classroom Takeout", "courses": [
        {"name": course, "units": [{"title": unit, "assignments": assignments} for unit, assignments in units.items()]}
        for course, units in grouped.items()
    ], "warnings": []}


def parse_csv_documents(documents, fallback_name):
    rows = []
    for name, data in documents.items():
        if PurePosixPath(name).suffix.casefold() != ".csv":
            continue
        try:
            reader = csv.DictReader(io.StringIO(decode_document(data)))
        except (csv.Error, ReviewError):
            continue
        if not reader.fieldnames:
            continue
        for record in reader:
            title = clean_text(first_value(record, "assignment", "assignment_title", "title", "name"), 200)
            if not title:
                continue
            rows.append({
                "course": clean_text(first_value(record, "course", "class", "course_name", "class_name"), 200) or fallback_name,
                "unit": clean_text(first_value(record, "unit", "module", "topic", "section"), 200) or "Imported assignments",
                "title": title,
                "instructions": clean_text(first_value(record, "instructions", "description", "details", "text")),
                "target": clean_text(first_value(record, "target", "prompt", "sentence")),
            })
    if not rows:
        return None
    grouped = {}
    for row in rows:
        grouped.setdefault(row["course"], {}).setdefault(row["unit"], []).append(
            {key: row[key] for key in ("title", "instructions", "target")})
    return {"format": "LMS CSV export", "courses": [
        {"name": course, "units": [{"title": unit, "assignments": assignments} for unit, assignments in units.items()]}
        for course, units in grouped.items()
    ], "warnings": []}


def normalize_result(result):
    courses = []
    seen = set()
    for course in result.get("courses", []):
        course_name = clean_text(course.get("name"), 200) or "Imported LMS course"
        units = []
        for unit in course.get("units", []):
            assignments = []
            for assignment in unit.get("assignments", []):
                title = clean_text(assignment.get("title"), 200)
                fingerprint = (course_name.casefold(), clean_text(unit.get("title"), 200).casefold(), title.casefold())
                if not title or fingerprint in seen:
                    continue
                seen.add(fingerprint)
                assignments.append({"title": title,
                    "instructions": clean_text(assignment.get("instructions")),
                    "target": clean_text(assignment.get("target"))})
            if assignments:
                units.append({"title": clean_text(unit.get("title"), 200) or "Imported assignments", "assignments": assignments})
        if units:
            courses.append({"name": course_name, "units": units})
    if not courses:
        raise ReviewError("No recognizable classes, units, and assignments were found in this export.")
    result["courses"] = courses
    return result


def import_course_package(filename, payload):
    if not isinstance(payload, (bytes, bytearray)) or not payload:
        raise ReviewError("Choose an LMS export file to import.")
    if len(payload) > MAX_PACKAGE_BYTES:
        raise ReviewError("The LMS export is larger than the 256 MB import limit.")
    filename = str(filename or "lms-export").strip()
    documents, archive_kind = read_archive(payload)
    if documents is None:
        suffix = PurePosixPath(filename).suffix.casefold()
        if suffix not in DOCUMENT_SUFFIXES:
            raise ReviewError("Choose a ZIP, IMSCC, MBZ, XML, JSON, or CSV LMS export.")
        documents = {PurePosixPath(filename).name: bytes(payload)}
    if not documents:
        raise ReviewError("The LMS export does not contain readable course metadata.")
    result = parse_common_cartridge(documents)
    if result is None:
        result = parse_moodle(documents)
    if result is None:
        result = parse_json_documents(documents)
    if result is None:
        fallback = clean_text(PurePosixPath(filename).stem, 200) or "Imported LMS course"
        result = parse_csv_documents(documents, fallback)
    if result is None and archive_kind:
        raise ReviewError("This archive is not a recognized IMS/Common Cartridge, Moodle, Google Classroom, CSV, or JSON export.")
    if result is None:
        raise ReviewError("This file is not a recognized LMS course export.")
    return normalize_result(result)
