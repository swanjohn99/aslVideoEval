# Student Classes2 Design Specification

Status: Implemented (D1 migration, Worker routes, local-first preferences store, Student Classes2 UI, and server-side participation checks).

Reuse the existing Classes2 tree and Studio components for students. The teacher owns the class structure; students can organize their own visible classes through personal tags and favorites (starred classes) without editing instructional data.

## 1. Visibility and access

Display only published or inactive classes for which the authenticated student has current enrollment and retains access. Future and current published classes belong in the **Published** view; past (ended) classes belong in **Inactive**. Never expose drafts or classes the student is not authorized to access.

| Class status | Student Classes2 | Student Studio |
| --- | --- | --- |
| Published — current | Read-only structure; tags & favorites editable | Participation permitted* |
| Published — future | Read-only structure; tags & favorites editable | Read-only (preview only; no participation) |
| Inactive — past | Read-only structure; tags & favorites editable | Read-only by default; participation permitted* on published lessons and assignments whose own window is still open (end/due date past class end, no end/due date set, or individual extension) |
| Draft / unauthorized | Hidden | Hidden |

\* Participation is subject to class, unit, lesson, and assignment dates, assignment submission windows, eligible student lists, quiz rules, and other applicable permissions. Draft descendants are excluded even within a published class.

- Normal class completion preserves student access to the class in **Inactive**.
- Explicit enrollment removal removes the class from Student Classes2 and evicts its cached `student_data` blob from IndexedDB on reconnect, while preserving the student's access to their own past submissions and returned feedback per [business-rules.md](business-rules.md).

## 2. Student interface and Studio

- Reuse class and unit expansion, search, **Published** / **Inactive** filters, **Favorites (Starred)** toggle and filter (`web/class-organization.js`), and **View in Studio**.
- Allow creating, assigning, removing, renaming, deleting, and filtering by personal tags, as well as starring/unstarring favorites, on every visible class—including future and inactive classes.
- Hide teacher-only actions: create or edit class content, copy, delete, publish/unpublish, schedule, Save Workspace, and teacher Discard Changes and Reload. Personal tags and favorites are the sole editable Classes2 data for students.
- Studio permits viewing accessible lessons, videos, assignments, previous submissions, grades, and feedback. Future Studio views prohibit all participation writes. Current and ended-class Studio views permit submissions, quiz attempts, and comments on published lessons and assignments whose own participation window is open (including unlimited items with no end/due date, items extending past class end, and individual extensions).
- Follow [ui-design-guide.md](ui-design-guide.md): obvious, high-contrast controls (~36–42px click targets, no hover-only actions) and clear visual-first status indicators for saving, offline state, and conflicts.

## 3. Shared local-first data model

- Student Classes2 and Student Studio share the same authorized per-class IndexedDB cache (`web/classes-data/student-studio-store.js`), composing published classes from multiple teachers via `GET /api/classes-data/student/classes/revisions` and `GET /api/classes-data/student/classes/:classId`.
- The browser performs search, tag/favorite filtering, sorting, and presentation.
- Personal preferences are stored as a separate logical dataset keyed by the authenticated student—never embedded in teacher class blobs—and cached in a dedicated IndexedDB record/key so class blob sync never overwrites unsaved local preference edits.

## 4. Personal tags and favorites: one JSON per student

Store all tag definitions, class tag associations, and favorite class IDs in one JSON document per student in D1 (per [software-design-guidelines.md](software-design-guidelines.md)). No normalized tag-assignment rows, server-side tag search, compression, or chunking are needed for the expected small payload.

### Proposed D1 schema

```sql
CREATE TABLE student_preferences (
  student_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 0,
  last_save_id TEXT,
  preferences_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
```

- A missing row is treated as `revision = 0` with empty preferences; the first save advances `revision` to `1` (`base_revision + 1`).
- `last_save_id` provides retry idempotency (matching `class_blobs.last_save_id`) so retrying a save after a network drop returns success instead of a spurious `409` conflict.
- Queries use `db.withSession?.('first-primary') ?? db` to avoid stale read-replica revisions immediately after saves.
- Enforce a payload size cap (e.g., 64 KB) and JSON schema validation on the Worker.

### Example preferences JSON

```json
{
  "tags": {
    "t1": "University",
    "t2": "Review later",
    "t3": "ASL Practice"
  },
  "classTags": {
    "class_101": ["t1", "t2"],
    "class_205": ["t1"],
    "class_307": ["t2", "t3"]
  },
  "favorites": ["class_101"]
}
```

- Stable tag IDs allow renaming a tag in one place. Deleting a tag removes its references from `classTags`.
- `class_id` is globally unique (`class_blobs.class_id TEXT PRIMARY KEY`, generated with `crypto.randomUUID()`), so `class_id` keys do not need a teacher prefix.
- Keeping `favorites` as a dedicated array alongside `tags` and `classTags` matches the existing `organizerData()` / `organizedClasses()` contract in `web/class-organization.js` and avoids special-casing a hidden system tag.
- The table name (`student_preferences`) allows adding lightweight personal UI preferences (such as organizer filter/sort defaults) to the same JSON document later without new tables.

## 5. Automatic synchronization and conflict recovery

- Load the student's preferences from IndexedDB first; check the D1 revision when online.
- Apply tag and favorite edits locally immediately. Automatically save the complete JSON after a short debounce (500–800 ms) to coalesce rapid toggles, flushing on `pagehide` / visibility change and saving immediately on discrete modal confirmations (tag rename/delete).
- Keep offline or unsynchronized changes in IndexedDB (with `pending_save_id` and `base_revision`) until the server acknowledges a successful save. On reconnect, retry pending changes.
- Use a `base_revision` guard on save. On `409` conflict, stop automatic saving, display a clear visual conflict banner without silently overwriting newer server state, keep the local state visible, and offer **Discard local changes and load latest** (replacing local state only after a successful fetch), consistent with [business-rules.md](business-rules.md).
- Across multiple tabs in the same browser profile, broadcast saved preference updates (e.g., via `BroadcastChannel`) so open tabs stay in sync and avoid self-conflicts.
- Keep preferences revisions completely independent of `class_blobs` `student_revision`. Tag or favorite changes never trigger class downloads, teacher workspace saves, or recompression; teacher edits or class archival never overwrite student preferences.

## 6. Authorization and server-side enforcement

- Server-side authorization enforces enrollment and draft filtering before sending class data (`class_blobs.student_data` already strips drafts, teacher notes, quiz answer keys, and other students' rosters). Never send full teacher class blobs to students.
- On preference reads/writes, authenticate the student (`student_id = user.id`), validate JSON structure and payload size, and honor release-version staleness checks. Do not fail an entire preference save solely because `classTags` or `favorites` still references a `class_id` that was unpublished, deleted, or removed—opaque `class_id` keys grant no data access, and retaining them avoids breaking saves or losing tags if a teacher temporarily unpublishes and republishes a class.
- Enforce Studio write permissions (enrollment, publication, schedule/cutoff + extensions, and `submission_student_ids` eligibility) on the server as well as in the UI.
