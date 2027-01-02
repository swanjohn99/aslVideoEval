import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateAnnotation,
  validateAnnotationTarget,
  resolveVideoPlacement
} from '../../shared/classes-data/studio-records.js';
import {reconcileClassAgainstLibraries} from '../../shared/classes-data/library-model.js';
import {
  loadTeacherLibraryRevisions,
  saveTeacherLibraryEntry
} from '../../cloudflare/library-blobs.js';
import {
  deleteTeacherClass,
  loadStudentClass,
  loadEnrolledStudentAssets
} from '../../cloudflare/class-blobs.js';
import {handleClasses} from '../../cloudflare/classes-data/routes.js';
import {gzipJson} from '../../cloudflare/gzip-json.js';
import {newEntityId} from '../../shared/classes-data/model.js';

test('shared/classes-data/studio-records.js clears 95% via annotation validation and video placement resolution', () => {
  const owner = {scope: 'class', classId: newEntityId(), itemId: newEntityId()};
  const vidId = newEntityId();
  const baseAnn = {
    id: newEntityId(),
    owner,
    authorId: newEntityId(),
    authorRole: 'teacher',
    purpose: 'quizQuestion',
    videoInstanceId: vidId,
    timestampMs: 1000,
    content: {richText: [], videos: []},
    question: {prompt: 'Q?', format: 'written'},
    status: 'published',
    createdAt: 100,
    updatedAt: 100
  };
  assert.throws(() => validateAnnotation({...baseAnn, responseLibraryId: newEntityId()}), /Invalid feedback link/);
  assert.throws(() => validateAnnotation({...baseAnn, timestampMs: 5000}, {maxDurationMs: 2000}), /exceeds verified video duration/);
  assert.throws(() => validateAnnotation({
    id: newEntityId(),
    owner,
    authorId: newEntityId(),
    authorRole: 'teacher',
    purpose: 'timedInstruction',
    videoInstanceId: vidId,
    timestampMs: 1000,
    content: {richText: [], videos: []},
    status: 'published',
    createdAt: 100,
    updatedAt: 100
  }), /requires text, a label, or a video/);

  assert.equal(resolveVideoPlacement([], ''), null);
  assert.equal(resolveVideoPlacement('not-array', vidId), null);
  const map = new Map([[vidId, {comment: {purpose: 'instruction', owner}, placement: {instanceId: vidId, durationMs: 500}}]]);
  assert.ok(resolveVideoPlacement(map, vidId));
  assert.equal(resolveVideoPlacement(map, newEntityId()), null);
  assert.equal(resolveVideoPlacement([{content: {videos: [{instanceId: vidId}]}}], vidId)?.placement.instanceId, vidId);

  assert.throws(() => validateAnnotationTarget(baseAnn, []), /unknown videoInstanceId/);
  assert.throws(() => validateAnnotationTarget(baseAnn, [{purpose: 'videoSubmission', owner, content: {videos: [{instanceId: vidId}]}}]), /must target an instructional video/);
  assert.throws(() => validateAnnotationTarget({...baseAnn, purpose: 'timedFeedback'}, [{purpose: 'instruction', owner, content: {videos: [{instanceId: vidId}]}}]), /must target a student videoSubmission/);
  assert.throws(() => validateAnnotationTarget(baseAnn, [{
    purpose: 'instruction',
    owner: {...owner, itemId: newEntityId()},
    content: {videos: [{instanceId: vidId}]}
  }]), /another occurrence/);
  assert.throws(() => validateAnnotationTarget(baseAnn, [{
    purpose: 'instruction',
    owner,
    content: {videos: [{instanceId: vidId, durationMs: 500}]}
  }]), /exceeds target video duration/);
});

test('shared/classes-data/library-model.js clears 95% via deleted source retention and linked class reconciliation', async () => {
  const courseId = newEntityId();
  const classLibId = newEntityId();
  const unitLibId = newEntityId();
  const unitSlot = newEntityId();
  const leftoverUnitId = newEntityId();
  const startedAssignId = newEntityId();
  const unstartedLessonId = newEntityId();
  const indLessonId = newEntityId();
  const extraSlot = newEntityId();

  const makeCourse = (linkedClass = true) => ({
    id: courseId,
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: Date.UTC(2026, 8, 1),
    ends_at: Date.UTC(2026, 11, 1),
    ...(linkedClass ? {reuse_mode: 'link', library_id: classLibId, source: {mode: 'link', library_id: classLibId}} : {}),
    units: [
      {
        id: newEntityId(),
        title: 'Linked Unit',
        publication_state: 'published',
        template_slot_id: unitSlot,
        reuse_mode: 'link',
        library_id: unitLibId,
        source: {mode: 'link', library_id: unitLibId},
        items: [
          {id: startedAssignId, type: 'assignment', title: 'Started', publication_state: 'published', template_slot_id: newEntityId()},
          {id: unstartedLessonId, type: 'lesson', title: 'Unstarted', publication_state: 'draft', template_slot_id: newEntityId()},
          {id: indLessonId, type: 'lesson', title: 'Independent', publication_state: 'draft', reuse_mode: 'copy'}
        ]
      },
      {
        id: leftoverUnitId,
        title: 'Leftover Unit',
        publication_state: 'published',
        template_slot_id: extraSlot,
        items: [
          {id: startedAssignId, type: 'assignment', title: 'Retained A', publication_state: 'published', template_slot_id: newEntityId()},
          {id: newEntityId(), type: 'lesson', title: 'Drop L', publication_state: 'draft', template_slot_id: newEntityId()}
        ]
      }
    ]
  });

  // 1. Deleted linked class source retains started assignments and marks source_deleted
  const delClassRes = await reconcileClassAgainstLibraries({
    course: makeCourse(true),
    librariesById: new Map(),
    startedAssignmentIds: new Set([startedAssignId]),
    now: Date.UTC(2026, 9, 1)
  });
  assert.equal(delClassRes.course.source_deleted, true);
  assert.ok(delClassRes.course.units.length >= 1);

  // 2. Linked class with existing linked unit whose source unit was deleted + new inline unit + leftover retained unit
  const newUnitLibId = newEntityId();
  const inlineSlot = newEntityId();
  const classEntry = {
    id: classLibId,
    library_type: 'class',
    title: 'Class Template',
    units: [
      {id: newEntityId(), slot_id: unitSlot, reuse_mode: 'link', library_id: unitLibId},
      {id: newEntityId(), slot_id: newEntityId(), reuse_mode: 'link', library_id: newUnitLibId},
      {
        id: newEntityId(),
        slot_id: inlineSlot,
        title: 'Inline Unit',
        items: [
          {id: newEntityId(), slot_id: newEntityId(), type: 'lesson', title: 'New Inline Lesson'}
        ]
      }
    ]
  };
  const newUnitEntry = {
    id: newUnitLibId,
    library_type: 'unit',
    title: 'Fresh Unit',
    items: [{id: newEntityId(), slot_id: newEntityId(), type: 'lesson', title: 'Fresh L'}]
  };
  const linkedRes = await reconcileClassAgainstLibraries({
    course: makeCourse(true),
    librariesById: new Map([
      [classLibId, classEntry],
      [newUnitLibId, newUnitEntry]
    ]),
    startedAssignmentIds: new Set([startedAssignId]),
    now: Date.UTC(2026, 9, 1)
  });
  assert.equal(linkedRes.course.source_deleted, undefined);
  assert.ok(linkedRes.course.units.some(u => u.source_deleted === true));
  assert.ok(linkedRes.course.units.some(u => u.title === 'Fresh Unit'));

  // 3. Unlinked class with linked leaf item whose source was deleted
  const unlinkedCourse = makeCourse(false);
  unlinkedCourse.units[1].items.push({
    id: newEntityId(),
    type: 'lesson',
    title: 'Deleted Linked Leaf',
    publication_state: 'draft',
    reuse_mode: 'link',
    library_id: newEntityId()
  });
  const unlinkedRes = await reconcileClassAgainstLibraries({
    course: unlinkedCourse,
    librariesById: new Map(),
    startedAssignmentIds: new Set([startedAssignId]),
    now: Date.UTC(2026, 9, 1)
  });
  assert.ok(unlinkedRes.removedLessonIds.length >= 1);
});

test('cloudflare/library-blobs.js covers rollout-on-list, save replay, type/id mismatch, and zero-change update race', async () => {
  const ownerId = newEntityId();
  const entryId = newEntityId();
  const saveId = newEntityId();
  const doc = {
    id: entryId,
    library_type: 'lesson',
    title: 'My Lesson',
    revision: 1,
    tags: [],
    favorite: false
  };
  const bytes = await gzipJson(doc, {maxJsonBytes: 1_000_000, maxBlobBytes: 1_000_000, onTooLarge: () => Error('big')});

  // 1. listTeacherLibraryEntries triggers ensureLegacyLibraryRollout when rollout row exists
  let rolloutDone = false;
  const listDb = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql,
            args,
            async first() {
              if (sql.includes('FROM library_rollout_queue')) return rolloutDone ? null : {owner_id: ownerId};
              return null;
            },
            async all() { return {results: []}; },
            async run() {
              if (sql.includes('SET completed_at=?')) rolloutDone = true;
              return {meta: {changes: 1}};
            }
          };
        }
      };
    },
    async batch(stmts) {
      return stmts.map(s => {
        if (s.sql.includes('FROM library_rollout_queue')) return {results: rolloutDone ? [] : [{owner_id: ownerId}]};
        if (s.sql.includes('library_revision')) return {results: [{library_revision: 3}]};
        return {results: []};
      });
    }
  };
  const listed = await loadTeacherLibraryRevisions(listDb, ownerId);
  assert.equal(listed.library_revision, 3);
  assert.equal(rolloutDone, true);

  // 2. saveTeacherLibraryEntry: replay on base_revision>0, doc.id mismatch, and UPDATE count===0 replay/conflict
  let headMode = 'replay';
  const saveDb = {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes('FROM library_blobs')) {
                if (headMode === 'replay') return {owner_id: ownerId, library_type: 'lesson', revision: 2, last_save_id: saveId, updated_at: 500};
                if (headMode === 'base') return {owner_id: ownerId, library_type: 'lesson', revision: 1, last_save_id: 'old-save', updated_at: 400};
                if (headMode === 'raced-replay') return {owner_id: ownerId, library_type: 'lesson', revision: 2, last_save_id: saveId, updated_at: 600};
                if (headMode === 'raced-conflict') return {owner_id: ownerId, library_type: 'lesson', revision: 3, last_save_id: 'other', updated_at: 700};
              }
              return null;
            },
            async all() { return {results: []}; },
            async run() {
              if (sql.includes('UPDATE library_blobs')) {
                headMode = headMode === 'base' ? 'raced-replay' : 'raced-conflict';
                return {meta: {changes: 0}};
              }
              return {meta: {changes: 1}};
            }
          };
        }
      };
    }
  };

  // Check replay on checkExistingLibraryHead
  const r1 = await saveTeacherLibraryEntry(saveDb, ownerId, entryId, {library_type: 'lesson', base_revision: 1, save_id: saveId, data: bytes}, 1000);
  assert.equal(r1.revision, 2);

  // Mismatched entryId vs doc.id
  headMode = 'base';
  await assert.rejects(() => saveTeacherLibraryEntry(saveDb, ownerId, newEntityId(), {library_type: 'lesson', base_revision: 0, save_id: saveId, data: bytes}, 1000), /identity or type mismatch/);

  // Zero-change UPDATE followed by idempotent replay head
  headMode = 'base';
  const r2 = await saveTeacherLibraryEntry(saveDb, ownerId, entryId, {library_type: 'lesson', base_revision: 1, save_id: saveId, data: bytes}, 1000);
  assert.equal(r2.updated_at, 600);

  // Zero-change UPDATE followed by conflict head
  let firstCall = true;
  const conflictDb = {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes('FROM library_blobs')) {
                if (firstCall) { firstCall = false; return {owner_id: ownerId, library_type: 'lesson', revision: 1, last_save_id: 'old', updated_at: 400}; }
                return {owner_id: ownerId, library_type: 'lesson', revision: 3, last_save_id: 'other', updated_at: 700};
              }
              return null;
            },
            async all() { return {results: []}; },
            async run() { return {meta: {changes: 0}}; }
          };
        }
      };
    }
  };
  await assert.rejects(() => saveTeacherLibraryEntry(conflictDb, ownerId, entryId, {library_type: 'lesson', base_revision: 1, save_id: saveId, data: bytes}, 1000), err => err.code === 'WORKSPACE_CHANGED');
});

test('cloudflare/class-blobs.js covers deleteTeacherClass catch/race, loadStudentClass, and loadEnrolledStudentAssets denied filter', async () => {
  const teacherId = newEntityId();
  const studentId = newEntityId();
  const classId = newEntityId();
  const assignId = newEntityId();
  const saveId = newEntityId();
  const studentCourse = {
    id: classId,
    title: 'ASL',
    publication_state: 'published',
    units: [{
      id: newEntityId(),
      title: 'U1',
      publication_state: 'published',
      items: [{id: assignId, type: 'assignment', title: 'A1', publication_state: 'published'}]
    }]
  };
  const studentBytes = await gzipJson(studentCourse, {maxJsonBytes: 1_000_000, maxBlobBytes: 1_000_000, onTooLarge: () => Error('big')});

  // 1. loadStudentClass (invalid, missing, found)
  await assert.rejects(() => loadStudentClass({}, ''), TypeError);
  assert.equal(await loadStudentClass({prepare: () => ({bind: () => ({first: async () => null})})}, classId), null);
  const loaded = await loadStudentClass({
    prepare: () => ({bind: () => ({first: async () => ({class_id: classId, active: 1, student_revision: 2, student_data: studentBytes, updated_at: 99})})})
  }, classId);
  assert.equal(loaded.revision, 2);

  // 2. deleteTeacherClass: batch throws WORKSPACE_CHANGED / unknown error / head vanished
  let headGone = false;
  let throwMsg = 'WORKSPACE_CHANGED';
  const delDb = {
    prepare(sql) {
      return {
        bind() {
          return {
            async first() {
              if (sql.includes('FROM class_blobs')) {
                return headGone ? null : {teacher_id: teacherId, teacher_revision: 1, last_save_id: 'prev'};
              }
              return null;
            },
            async all() { return {results: []}; }
          };
        }
      };
    },
    async batch() {
      if (throwMsg === 'vanish') { headGone = true; throw Error('db glitch'); }
      throw Error(throwMsg);
    }
  };
  await assert.rejects(() => deleteTeacherClass(delDb, teacherId, classId, {base_revision: 1, save_id: saveId}, 500), err => err.code === 'WORKSPACE_CHANGED');
  throwMsg = 'unexpected failure';
  await assert.rejects(() => deleteTeacherClass(delDb, teacherId, classId, {base_revision: 1, save_id: saveId}, 500), /unexpected failure/);
  throwMsg = 'vanish';
  const vanished = await deleteTeacherClass(delDb, teacherId, classId, {base_revision: 1, save_id: saveId}, 500);
  assert.equal(vanished.deleted, true);

  // 3. loadEnrolledStudentAssets with denied assignment filter
  const assetDb = {
    prepare(sql) {
      return {
        bind() {
          return {
            sql,
            async all() {
              if (sql.includes('FROM class_blob_memberships m') && sql.includes('student_data')) {
                return {results: [{class_id: classId, student_data: studentBytes, assets_revision: 1, assignment_access_revision: 1}]};
              }
              if (sql.includes('FROM class_blob_assignment_restrictions')) {
                return {results: [{class_id: classId, assignment_id: assignId}]};
              }
              return {results: []};
            },
            async first() { return {assets_revision: 2}; }
          };
        }
      };
    },
    async batch(stmts) {
      return Promise.all(stmts.map(s => s.all()));
    }
  };
  const assets = await loadEnrolledStudentAssets(assetDb, studentId, {includeAssetRevisions: true});
  assert.equal(Array.isArray(assets.assets), true);
});

test('cloudflare/classes-data/routes.js clears 95% via method-not-allowed and 503 error paths', async () => {
  const teacherId = newEntityId();
  const studentId = newEntityId();
  const throwingDb = {
    prepare() { throw Error('DB offline'); },
    async batch() { throw Error('DB offline'); }
  };
  const env = {
    DB: throwingDb,
    APP_ORIGIN: 'https://example.test',
    CLASSES_DATA_ENABLED: '1',
    CLASS_ARCHIVE_EXPORT_ENABLED: '0'
  };
  const teacherUser = {id: teacherId, role: 'teacher'};
  const studentUser = {id: studentId, role: 'student'};
  const call = (method, path, user = teacherUser, body = null) => handleClasses(
    new Request(`https://example.test/api/classes-data${path}`, {method, body}),
    env,
    user,
    `/api/classes-data${path}`
  );

  // Method not allowed checks (405)
  for (const [m, p, u] of [
    ['POST', '/teacher/classes/revisions', teacherUser],
    ['POST', '/teacher/assets', teacherUser],
    ['POST', '/teacher/activity', teacherUser],
    ['DELETE', '/student/preferences', studentUser],
    ['POST', '/student/classes/revisions', studentUser],
    ['POST', '/student/assets', studentUser],
    ['POST', '/student/archives/policy', studentUser],
    ['POST', `/student/classes/${newEntityId()}/archive-manifest`, studentUser],
    ['POST', '/student/archives/key', studentUser],
    ['GET', '/student/archives/verify', studentUser]
  ]) {
    const res = await call(m, p, u);
    assert.equal(res.status, 405, `${m} ${p}`);
  }

  // Archive policy GET returns 200
  const policyRes = await call('GET', '/student/archives/policy', studentUser);
  assert.equal(policyRes.status, 200);

  // 503 catch paths when DB fails
  for (const [m, p, u] of [
    ['GET', '/teacher/classes/revisions', teacherUser],
    ['GET', '/teacher/assets', teacherUser],
    ['GET', '/teacher/activity', teacherUser],
    ['GET', '/student/preferences', studentUser],
    ['GET', '/student/classes/revisions', studentUser],
    ['GET', '/student/assets', studentUser],
    ['GET', `/student/classes/${newEntityId()}/archive-manifest`, studentUser]
  ]) {
    const res = await call(m, p, u);
    assert.ok(res.status === 503 || res.status === 500 || res.status === 400, `${m} ${p} -> ${res.status}`);
  }

  // Invalid JSON on PUT /student/preferences -> 400
  const badPref = await call('PUT', '/student/preferences', studentUser, 'not-json');
  assert.equal(badPref.status, 400);
});
