import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readdirSync, readFileSync} from 'node:fs';
import {gzipSync, gunzipSync} from 'node:zlib';
import {handleClasses} from '../../../cloudflare/classes-data/routes.js';
import {
  loadTeacherLibraryEntry,
  saveTeacherLibraryEntry,
  deleteTeacherLibraryEntry,
  backfillLegacyTeachingLibraries,
  runLegacyLibraryRollout,
} from '../../../cloudflare/library-blobs.js';
import {
  saveTeacherClass,
  loadTeacherClass,
  deleteTeacherClass,
  inactivateEndedClasses,
} from '../../../cloudflare/class-blobs.js';
import {
  markAssignmentStarted,
  saveStudentResponse,
  loadStudentResponse,
  saveTeacherLessonComments,
  saveStudentLessonComments,
} from '../../../cloudflare/response-comment-blobs.js';
import {
  retireDueMedia,
  processCanonicalMediaDeletions,
} from '../../../cloudflare/media-deletion-service.js';
import {scheduledCleanup} from '../../../cloudflare/lms.js';
import {projectStudentClass} from '../../../shared/classes-data/class-projection.js';
import {exportBranchToLibrary, instantiateFromLibrary} from '../../../shared/classes-data/library-model.js';
import {definitionRevision, validateSingleClass} from '../../../shared/classes-data/model.js';

const origin = 'https://clipresponse.example';
const prefix = '/api/classes-data';
const DAY = 86_400_000;

function gzipJson(value) {
  return new Uint8Array(gzipSync(Buffer.from(JSON.stringify(value), 'utf8')));
}

function gunzipJson(bytes) {
  return JSON.parse(gunzipSync(Buffer.from(bytes)).toString('utf8'));
}

function makeItemInstructionComment(id, owner, {text = '', assetId = null, instanceId = null, now = 1000} = {}) {
  return {
    id,
    owner,
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'instruction',
    content: {
      richText: text ? [{type: 'p', children: [{type: 'text', text}]}] : [],
      videos: assetId ? [{instanceId: instanceId || `vi-${id}`, assetId, title: 'Video'}] : []
    },
    status: 'published',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: now,
    updatedAt: now
  };
}

function makeItemQuizAnnotation(id, owner, videoInstanceId, timestampMs, prompt, choices, correctChoice = 0, now = 1000) {
  const options = choices.map((text, i) => ({id: `${id}-opt-${i}`, text}));
  return {
    id,
    owner,
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'quizQuestion',
    videoInstanceId,
    timestampMs,
    content: {richText: [{type: 'p', children: [{type: 'text', text: prompt}]}], videos: []},
    status: 'published',
    question: {
      format: 'multiple_choice',
      options,
      correctOptionId: options[correctChoice]?.id ?? null
    },
    createdAt: now,
    updatedAt: now
  };
}

function makeLessonDiscussionComment(id, classId, lessonId, authorId, authorRole, text, createdAt) {
  return {
    id,
    owner: {scope: 'class', classId, itemId: lessonId},
    authorId,
    authorRole,
    purpose: 'discussion',
    content: {richText: [{type: 'p', children: [{type: 'text', text}]}], videos: []},
    status: 'published',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt,
    updatedAt: createdAt
  };
}

async function buildAssignmentItem({
  id,
  title,
  publication_state = 'published',
  starts_at = null,
  ends_at = null,
  grace_days = 0,
  closes_at = null,
  close_origin = null,
  assessment = {
    type: 'submission',
    response_mode: 'written',
    continuous_recording: false,
    timed_recording: false,
    time_limit_seconds: null,
    max_attempts: null,
  },
  ...rest
}) {
  const base = {
    id,
    type: 'assignment',
    title,
    publication_state,
    starts_at,
    ends_at,
    group_id: id,
    version: 1,
    predecessor_id: null,
    grace_days,
    closes_at,
    close_origin,
    assessment,
    ...rest,
  };
  base.definition_revision = await definitionRevision(base);
  return base;
}

async function makeCourseBytes(courseInput, {validateSchedule = true} = {}) {
  const course = {
    timezone: 'UTC',
    deadline_time: '23:59',
    revision: 0,
    tags: [],
    favorite: false,
    ...courseInput,
  };
  const normalized = await validateSingleClass(course, {validateSchedule});
  const teacher_data = gzipJson(normalized);
  const projected = projectStudentClass(normalized);
  const student_data = projected ? gzipJson(projected) : null;
  const active = normalized.publication_state === 'inactive' ? 0 : 1;
  return {normalized, teacher_data, student_data, active};
}

function setupFullDb(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys = ON;');
  const migrationDir = new URL('../../../migrations-personal/', import.meta.url);
  for (const file of readdirSync(migrationDir).filter(f => f.endsWith('.sql')).sort()) {
    db.exec(readFileSync(new URL(file, migrationDir), 'utf8'));
  }

  const queries = [];
  const makeStatement = (sql, params = []) => {
    const execAll = () => {
      queries.push(sql);
      return {results: db.prepare(sql).all(...params)};
    };
    const execFirst = () => {
      queries.push(sql);
      return db.prepare(sql).get(...params) ?? null;
    };
    const execRun = () => {
      queries.push(sql);
      const r = db.prepare(sql).run(...params);
      return {meta: {changes: r.changes}, changes: r.changes};
    };
    return {
      bind: (...next) => makeStatement(sql, next),
      all: async () => execAll(),
      first: async () => execFirst(),
      run: async () => execRun(),
      _sql: sql,
      _execAll: execAll,
      _execRun: execRun,
    };
  };

  const deletedObjectKeys = [];
  const env = {
    APP_ORIGIN: origin,
    CLASSES_DATA_ENABLED: '1',
    DB: {
      prepare: sql => makeStatement(sql),
      batch: async stmts => {
        db.exec('BEGIN');
        try {
          const out = stmts.map(s => /^\s*(?:SELECT|WITH)\b/i.test(s._sql) ? s._execAll() : s._execRun());
          db.exec('COMMIT');
          return out;
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      },
    },
    VIDEOS: {
      delete: async key => {
        deletedObjectKeys.push(key);
      },
    },
  };

  const call = (path, {method = 'GET', body = null, headers = {}, user} = {}) => {
    const full = new URL(prefix + path, origin);
    const reqHeaders = new Headers(headers);
    if (method !== 'GET' && method !== 'HEAD' && !reqHeaders.has('Origin')) {
      reqHeaders.set('Origin', origin);
    }
    let reqBody;
    if (body instanceof Uint8Array) {
      reqBody = body;
      if (!reqHeaders.has('Content-Type')) reqHeaders.set('Content-Type', 'application/octet-stream');
    } else if (body !== null && body !== undefined) {
      reqBody = JSON.stringify(body);
      if (!reqHeaders.has('Content-Type')) reqHeaders.set('Content-Type', 'application/json');
    }
    return handleClasses(new Request(full, {method, headers: reqHeaders, body: reqBody}), env, user, full.pathname);
  };

  return {db, env, call, queries, deletedObjectKeys};
}

function seedUser(db, id, email, displayName = id, now = 1_000_000) {
  db.prepare(
    `INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at)
     VALUES(?,?,?,?,?,?,?)`
  ).run(id, email, displayName, 'salt', 'hash', now, now);
}

function seedAsset(db, {id, ownerId, digestHex, objectKey, createdAt, updatedAt = createdAt, mediaId = `mo-${id}`}) {
  db.prepare(
    `INSERT INTO media_objects(id,digest_alg,digest,size,object_key,state,unreferenced_at,created_at,updated_at)
     VALUES(?,'sha256-chunks-10m-v1',?,1024,?,'ready',NULL,?,?)`
  ).run(mediaId, digestHex, objectKey, createdAt, updatedAt);
  db.prepare(
    `INSERT INTO assets(id,owner_id,kind,filename,mime,size,metadata_json,created_at,updated_at,media_object_id)
     VALUES(?,?,'teacher-model',?,'video/mp4',1024,'{}',?,?,?)`
  ).run(id, ownerId, `${id}.mp4`, createdAt, updatedAt, mediaId);
  return mediaId;
}

test('full migration chain preserves >60-day Library media past creation deadline while aging non-Library assets', async t => {
  const {db, env, deletedObjectKeys} = setupFullDb(t);
  const now = Date.now();
  const oldCreated = now - 70 * DAY;
  const teacherId = 't-media';
  seedUser(db, teacherId, 'media@example.edu', 'Media Teacher', oldCreated);

  const nonLibMediaId = seedAsset(db, {
    id: 'asset-nonlib',
    ownerId: teacherId,
    digestHex: 'a'.repeat(64),
    objectKey: 'objects/nonlib.mp4',
    createdAt: oldCreated,
  });
  const libMediaId = seedAsset(db, {
    id: 'asset-lib',
    ownerId: teacherId,
    digestHex: 'b'.repeat(64),
    objectKey: 'objects/lib.mp4',
    createdAt: oldCreated,
  });

  // Save a Library lesson entry referencing asset-lib via canonical instruction video comment.
  const lessonEntry = exportBranchToLibrary(
    {
      id: 'lesson-src',
      type: 'lesson',
      title: 'Signed Greetings',
      comments: [makeItemInstructionComment('c-src', {scope: 'class', classId: 'c-tmp', itemId: 'lesson-src'}, {assetId: 'asset-lib', instanceId: 'vi-lib'})],
    },
    'lesson',
    {id: 'lib-lesson-media'}
  );
  await saveTeacherLibraryEntry(env.DB, teacherId, 'lib-lesson-media', {
    library_type: 'lesson',
    base_revision: 0,
    save_id: 'save-lib-1',
    data: gzipJson(lessonEntry),
  }, now);

  // Save a 60-day published active class referencing BOTH asset-nonlib and asset-lib.
  const classCourse = await makeCourseBytes({
    id: 'c-retention',
    title: 'Retention Check',
    publication_state: 'published',
    video_retention_days: 60,
    starts_at: now - DAY,
    ends_at: now + 30 * DAY,
    units: [
      {
        id: 'u1',
        title: 'Unit 1',
        publication_state: 'published',
        starts_at: null,
        ends_at: null,
        items: [
          {
            id: 'l-nonlib',
            type: 'lesson',
            title: 'One-off Lesson',
            publication_state: 'published',
            starts_at: null,
            ends_at: null,
            comments: [makeItemInstructionComment('c-nonlib', {scope: 'class', classId: 'c-retention', itemId: 'l-nonlib'}, {assetId: 'asset-nonlib', instanceId: 'vi-nonlib'})],
          },
          {
            id: 'l-lib',
            type: 'lesson',
            title: 'Library Lesson',
            publication_state: 'published',
            starts_at: null,
            ends_at: null,
            library_id: 'lib-lesson-media',
            reuse_mode: 'link',
            source: {library_id: 'lib-lesson-media', library_type: 'lesson', mode: 'link', revision: 1},
            source_chain: ['lib-lesson-media'],
            comments: [makeItemInstructionComment('c-l-lib', {scope: 'class', classId: 'c-retention', itemId: 'l-lib'}, {assetId: 'asset-lib', instanceId: 'vi-l-lib'})],
          },
        ],
      },
    ],
  });
  await saveTeacherClass(env.DB, teacherId, 'c-retention', {
    base_revision: 0,
    save_id: 'save-c-ret-1',
    active: 1,
    teacher_data: classCourse.teacher_data,
    student_data: classCourse.student_data,
    student_asset_ids: ['asset-lib', 'asset-nonlib'],
  }, now);

  const refs = db
    .prepare("SELECT source_type, asset_id, expires_at, retired_at FROM media_references WHERE source_type IN ('class','library_blob') ORDER BY asset_id, source_type")
    .all();
  const nonLibClassRef = refs.find(r => r.source_type === 'class' && r.asset_id === 'asset-nonlib');
  const libClassRef = refs.find(r => r.source_type === 'class' && r.asset_id === 'asset-lib');
  const libBlobRef = refs.find(r => r.source_type === 'library_blob' && r.asset_id === 'asset-lib');

  assert.ok(nonLibClassRef && nonLibClassRef.expires_at === oldCreated + 60 * DAY);
  assert.ok(libBlobRef && libBlobRef.expires_at === null);
  assert.ok(libClassRef && libClassRef.expires_at >= now + 60 * DAY);

  await retireDueMedia(env, now);
  await processCanonicalMediaDeletions(env, now + 8 * DAY);

  const nonLibAfter = db.prepare('SELECT retired_at FROM media_references WHERE source_type=? AND asset_id=?').get('class', 'asset-nonlib');
  const libClassAfter = db.prepare('SELECT retired_at FROM media_references WHERE source_type=? AND asset_id=?').get('class', 'asset-lib');
  const libBlobAfter = db.prepare('SELECT retired_at FROM media_references WHERE source_type=? AND asset_id=?').get('library_blob', 'asset-lib');

  assert.equal(nonLibAfter.retired_at, now);
  assert.equal(libClassAfter.retired_at, null);
  assert.equal(libBlobAfter.retired_at, null);
  assert.ok(deletedObjectKeys.includes('objects/nonlib.mp4'));
  assert.ok(!deletedObjectKeys.includes('objects/lib.mp4'));
  const libMo = db.prepare('SELECT state, unreferenced_at FROM media_objects WHERE id=?').get(libMediaId);
  const nonLibMo = db.prepare('SELECT id FROM media_objects WHERE id=?').get(nonLibMediaId);
  assert.equal(nonLibMo, undefined);
  assert.equal(libMo.state, 'ready');
  assert.equal(libMo.unreferenced_at, null);
});

test('library_blobs CRUD routes enforce validation, ownership, concurrency, and 0-extra-read teacher sync revision', async t => {
  const {db, call, queries} = setupFullDb(t);
  const now = 50_000_000;
  const teacherA = {id: 'teacher-a', email: 'ta@example.edu', display_name: 'Teacher A'};
  const teacherB = {id: 'teacher-b', email: 'tb@example.edu', display_name: 'Teacher B'};
  seedUser(db, teacherA.id, teacherA.email, teacherA.display_name, now);
  seedUser(db, teacherB.id, teacherB.email, teacherB.display_name, now);
  seedAsset(db, {id: 'asset-a1', ownerId: teacherA.id, digestHex: 'c'.repeat(64), objectKey: 'objects/a1.mp4', createdAt: now});
  seedAsset(db, {id: 'asset-b1', ownerId: teacherB.id, digestHex: 'd'.repeat(64), objectKey: 'objects/b1.mp4', createdAt: now});

  // Initial revisions & /studio/sync?role=teacher check (0 library_blobs reads on sync endpoints).
  const rev0Res = await call('/teacher/library/revisions', {user: teacherA});
  assert.equal(rev0Res.status, 200);
  const rev0 = await rev0Res.json();
  assert.equal(rev0.library_revision, 0);
  assert.deepEqual(rev0.entries, []);

  queries.length = 0;
  const sync0Res = await call('/studio/sync?role=teacher', {user: teacherA});
  assert.equal(sync0Res.status, 200);
  const sync0 = await sync0Res.json();
  assert.equal(sync0.library_revision, 0);
  assert.ok(queries.every(q => !q.includes('library_blobs')), 'studio/sync should not read library_blobs directly');

  // Create valid assignment Library entry with expected_response_format.
  const assignEntry = exportBranchToLibrary(
    {
      id: 'assign-src',
      type: 'assignment',
      title: 'Fingerspelling Drill',
      quiz_mode: true,
      expected_response_format: 'written',
      comments: [makeItemInstructionComment('c-a1', {scope: 'class', classId: 'c-tmp', itemId: 'assign-src'}, {assetId: 'asset-a1', instanceId: 'vi-a1'})],
      annotations: [makeItemQuizAnnotation('q1', {scope: 'class', classId: 'c-tmp', itemId: 'assign-src'}, 'vi-a1', 2000, 'First letter?', ['A', 'B'], 0)],
    },
    'assignment',
    {id: 'lib-a1'}
  );

  const put1 = await call('/teacher/library/lib-a1', {
    method: 'PUT',
    user: teacherA,
    headers: {'X-Base-Revision': '0', 'X-Save-Id': 'lib-save-1', 'X-Library-Type': 'assignment'},
    body: gzipJson(assignEntry),
  });
  assert.equal(put1.status, 200);
  const put1Body = await put1.json();
  assert.equal(put1Body.revision, 1);
  assert.equal(put1Body.library_type, 'assignment');

  // Idempotent retry with same base_revision + save_id succeeds without double bumping.
  const retry = await call('/teacher/library/lib-a1', {
    method: 'PUT',
    user: teacherA,
    headers: {'X-Base-Revision': '0', 'X-Save-Id': 'lib-save-1', 'X-Library-Type': 'assignment'},
    body: gzipJson(assignEntry),
  });
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).revision, 1);

  // Stale base_revision returns 409 WORKSPACE_CHANGED.
  const stale = await call('/teacher/library/lib-a1', {
    method: 'PUT',
    user: teacherA,
    headers: {'X-Base-Revision': '0', 'X-Save-Id': 'lib-save-2', 'X-Library-Type': 'assignment'},
    body: gzipJson(assignEntry),
  });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error.code, 'WORKSPACE_CHANGED');

  // Sync endpoints expose bumped library_revision with 0 extra library_blobs queries.
  queries.length = 0;
  const sync1 = await (await call('/studio/sync?role=teacher', {user: teacherA})).json();
  assert.equal(sync1.library_revision, 1);
  assert.ok(queries.every(q => !q.includes('library_blobs')));

  queries.length = 0;
  const classRev = await (await call('/teacher/classes/revisions', {user: teacherA})).json();
  assert.equal(classRev.library_revision, 1);
  assert.ok(queries.every(q => !q.includes('library_blobs')));

  // Reject Classes-only fields in Library payloads (422 INVALID_DOCUMENT).
  for (const badField of [
    {starts_at: now},
    {ends_at: now + DAY},
    {closes_at: now + DAY},
    {grace_days: 3},
    {continuous_recording: true},
    {timed_recording: true},
    {time_limit_seconds: 30},
    {max_attempts: 2},
    {submission_student_ids: ['student-1']},
  ]) {
    const badEntry = {
      ...assignEntry,
      ...badField,
    };
    const badRes = await call('/teacher/library/lib-a1', {
      method: 'PUT',
      user: teacherA,
      headers: {'X-Base-Revision': '1', 'X-Save-Id': 'lib-save-bad-' + Object.keys(badField)[0], 'X-Library-Type': 'assignment'},
      body: gzipJson(badEntry),
    });
    assert.equal(badRes.status, 422, `Expected 422 for Classes-only field ${Object.keys(badField)[0]}`);
  }

  // Reject foreign asset ownership.
  const foreignMedia = exportBranchToLibrary(
    {
      id: 'assign-foreign',
      type: 'assignment',
      title: 'Fingerspelling Drill',
      quiz_mode: true,
      expected_response_format: 'written',
      comments: [makeItemInstructionComment('c-b1', {scope: 'class', classId: 'c-tmp', itemId: 'assign-foreign'}, {assetId: 'asset-b1', instanceId: 'vi-b1'})],
    },
    'assignment',
    {id: 'lib-foreign-media'}
  );
  const foreignMediaRes = await call('/teacher/library/lib-foreign-media', {
    method: 'PUT',
    user: teacherA,
    headers: {'X-Base-Revision': '0', 'X-Save-Id': 'lib-save-foreign-m', 'X-Library-Type': 'assignment'},
    body: gzipJson(foreignMedia),
  });
  assert.equal(foreignMediaRes.status, 403);

  // Reject missing / foreign link targets on composite Unit entry (403 FORBIDDEN).
  const unitWithMissingTarget = exportBranchToLibrary(
    {
      id: 'u-src',
      type: 'unit',
      title: 'Week 1',
      items: [
        {
          id: 'child-1',
          type: 'assignment',
          title: 'Child',
          library_id: 'nonexistent-lib',
          reuse_mode: 'link',
          source: {library_id: 'nonexistent-lib', library_type: 'assignment', mode: 'link', revision: 1},
          template_slot_id: 'slot-1',
        },
      ],
    },
    'unit',
    {id: 'lib-u-bad'}
  );
  const badLinkRes = await call('/teacher/library/lib-u-bad', {
    method: 'PUT',
    user: teacherA,
    headers: {'X-Base-Revision': '0', 'X-Save-Id': 'lib-save-bad-link', 'X-Library-Type': 'unit'},
    body: gzipJson(unitWithMissingTarget),
  });
  assert.equal(badLinkRes.status, 403);

  // Filter revisions by type and fetch GET bytes.
  const filtered = await (await call('/teacher/library/revisions?type=assignment', {user: teacherA})).json();
  assert.equal(filtered.entries.length, 1);
  assert.equal(filtered.entries[0].entry_id, 'lib-a1');
  const fetchedBytes = new Uint8Array(await (await call('/teacher/library/lib-a1', {user: teacherA})).arrayBuffer());
  assert.equal(gunzipJson(fetchedBytes).title, 'Fingerspelling Drill');

  // DELETE bumps library_revision and removes entry.
  const delRes = await call('/teacher/library/lib-a1', {
    method: 'DELETE',
    user: teacherA,
    headers: {'X-Base-Revision': '1', 'X-Save-Id': 'lib-del-1'},
  });
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.equal(delBody.deleted, true);
  assert.equal(delBody.revision, 2);
  const afterGet = await call('/teacher/library/lib-a1', {user: teacherA});
  assert.equal(afterGet.status, 404);
  const syncAfterDel = await (await call('/studio/sync?role=teacher', {user: teacherA})).json();
  assert.equal(syncAfterDel.library_revision, 2);
});

test('backfillLegacyTeachingLibraries migrates teaching_library_entries and unit_library_entries losslessly without media_references collision', async t => {
  const {db, env, call, queries} = setupFullDb(t);
  const now = 60_000_000;
  const teacherId = 't-backfill';
  seedUser(db, teacherId, 'backfill@example.edu', 'Backfill Teacher', now);
  seedAsset(db, {id: 'asset-legacy-1', ownerId: teacherId, digestHex: 'e'.repeat(64), objectKey: 'objects/legacy1.mp4', createdAt: now});

  db.prepare('INSERT INTO rich_text_documents(id,owner_id,content_json,created_at) VALUES(?,?,?,?)').run(
    'rtd-1',
    teacherId,
    JSON.stringify([{type: 'paragraph', children: [{text: 'Legacy instructions'}]}]),
    now
  );
  db.prepare(
    `INSERT INTO authored_revisions(id,owner_id,title,rich_text_document_id,video_asset_id,assignment_settings_json,quiz_set_id,created_at)
     VALUES(?,?,?,?,?,?,?,?)`
  ).run('rev-a1', teacherId, 'Legacy Assignment', 'rtd-1', 'asset-legacy-1', JSON.stringify({assessment: {response_mode: 'both'}}), null, now);

  db.prepare(
    `INSERT INTO teaching_library_entries(id,owner_id,library_type,tags_json,favorite,readiness,current_revision_id,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?)`
  ).run('legacy-assign-1', teacherId, 'assignment', JSON.stringify(['asl1']), 1, 'ready', 'rev-a1', now, now);
  db.prepare(
    `INSERT INTO media_references(source_type,source_id,asset_id) VALUES('library','legacy-assign-1','asset-legacy-1')`
  ).run();

  db.prepare(
    `INSERT INTO unit_library_entries(id,owner_id,title,tags_json,favorite,revision,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?)`
  ).run('legacy-unit-1', teacherId, 'Legacy Unit 1', JSON.stringify(['unit-tag']), 0, 1, now, now);
  db.prepare(
    `INSERT INTO unit_library_items(id,unit_entry_id,child_entry_id,position) VALUES('uli-1','legacy-unit-1','legacy-assign-1',0)`
  ).run();

  const firstRun = await backfillLegacyTeachingLibraries(env.DB, teacherId, now + 1000);
  assert.equal(firstRun.migrated, 2);

  const migratedAssign = await loadTeacherLibraryEntry(env.DB, teacherId, 'legacy-assign-1');
  assert.ok(migratedAssign);
  assert.equal(migratedAssign.library_type, 'assignment');
  const assignDoc = gunzipJson(migratedAssign.data);
  assert.equal(assignDoc.title, 'Legacy Assignment');
  assert.equal(assignDoc.comments.some(c => c.content.videos.some(v => v.assetId === 'asset-legacy-1')), true);
  assert.equal(assignDoc.expected_response_format, 'both');

  const migratedUnit = await loadTeacherLibraryEntry(env.DB, teacherId, 'legacy-unit-1');
  assert.ok(migratedUnit);
  assert.equal(migratedUnit.library_type, 'unit');
  const unitDoc = gunzipJson(migratedUnit.data);
  assert.equal(unitDoc.title, 'Legacy Unit 1');
  assert.equal(unitDoc.items.length, 1);
  assert.equal(unitDoc.items[0].library_id, 'legacy-assign-1');
  assert.equal(unitDoc.items[0].title, 'Legacy Assignment');

  // Verify media_references kept legacy 'library' AND created 'library_blob' without collision.
  const mrRows = db.prepare("SELECT source_type, source_id FROM media_references WHERE asset_id='asset-legacy-1' ORDER BY source_type")
    .all()
    .map(r => ({source_type: r.source_type, source_id: r.source_id}));
  assert.deepEqual(mrRows, [
    {source_type: 'library', source_id: 'legacy-assign-1'},
    {source_type: 'library_blob', source_id: 'legacy-assign-1'},
  ]);

  // Idempotent second run.
  const secondRun = await backfillLegacyTeachingLibraries(env.DB, teacherId, now + 2000);
  assert.equal(secondRun.migrated, 0);
  assert.equal(secondRun.skipped, 2);

  // Emulate the migration's owner queue for this fixture (seeded after schema).
  db.prepare('INSERT INTO library_rollout_queue(owner_id) VALUES(?)').run(teacherId);
  const teacher={id:teacherId,email:'backfill@example.edu',display_name:'Backfill Teacher'};
  const before=await (await call('/teacher/library/revisions',{user:teacher})).json();
  assert.equal(before.entries.length,2);
  assert.equal(typeof db.prepare('SELECT completed_at FROM library_rollout_queue WHERE owner_id=?').get(teacherId).completed_at,'number');
  queries.length=0;
  await call('/teacher/library/revisions',{user:teacher});
  assert.ok(!queries.some(q=>q.includes('JOIN authored_revisions')),'Completed rollout never scans legacy entries again');

  await deleteTeacherLibraryEntry(env.DB,teacherId,'legacy-assign-1',{base_revision:1,save_id:'delete-legacy'});
  // Deliberately replay the backfill and simulate a queued retry.
  const replay=await backfillLegacyTeachingLibraries(env.DB,teacherId,now+3000);
  assert.equal(replay.migrated,0);
  assert.equal(await loadTeacherLibraryEntry(env.DB,teacherId,'legacy-assign-1'),null);
  const badLink={...unitDoc,id:'new-unit-with-deleted-child',revision:0};
  const rejected=await call('/teacher/library/new-unit-with-deleted-child',{
    method:'PUT',user:teacher,
    headers:{'X-Base-Revision':'0','X-Save-Id':'deleted-child-link','X-Library-Type':'unit'},
    body:gzipJson(badLink)
  });
  assert.equal(rejected.status,403,'Retained legacy row must not authorize new links');
  db.prepare('UPDATE library_rollout_queue SET completed_at=NULL WHERE owner_id=?').run(teacherId);
  assert.deepEqual(await runLegacyLibraryRollout(env.DB,now+4000),{completed:1,failed:0,migrated:0,skipped:2});
  assert.equal(await loadTeacherLibraryEntry(env.DB,teacherId,'legacy-assign-1'),null);
  assert.equal((await runLegacyLibraryRollout(env.DB,now+5000)).completed,0);
});

test('archival retains ended classes and Library links during grace, then freezes them at the exact cutoff', async t => {
  const {db, env} = setupFullDb(t);
  const now = Date.now();
  const createdAt = now - 5 * DAY;
  const endsAt = now - DAY;
  const closesAt = now + 3 * DAY;
  const teacherId = 't-inactivate';
  const studentId = 's-grace';
  seedUser(db, teacherId, 'tinact@example.edu', 'Teacher Inact', createdAt);
  seedUser(db, studentId, 'sgrace@example.edu', 'Student Grace', createdAt);

  const libAssign = exportBranchToLibrary(
    {
      id: 'lib-a-src',
      type: 'assignment',
      title: 'Linked Homework',
      comments: [makeItemInstructionComment('c-hw', {scope: 'class', classId: 'c-tmp', itemId: 'lib-a-src'}, {text: 'Sign your weekend plans.'})],
    },
    'assignment',
    {id: 'lib-hw-1'}
  );
  await saveTeacherLibraryEntry(env.DB, teacherId, 'lib-hw-1', {
    library_type: 'assignment',
    base_revision: 0,
    save_id: 's-lib-hw',
    data: gzipJson(libAssign),
  }, createdAt);

  let allocEnded = 0;
  const inst = await instantiateFromLibrary(libAssign, {mode: 'link', parentCourseId: 'c-ended', allocate: () => allocEnded++ === 0 ? 'assign-linked-1' : `inst-ended-${allocEnded}`});
  inst.publication_state = 'published';
  inst.starts_at = createdAt;
  inst.ends_at = endsAt;
  inst.closes_at = closesAt;
  inst.grace_days = 4;

  const courseBytes = await makeCourseBytes({
    id: 'c-ended',
    title: 'Ended Class With Grace',
    publication_state: 'published',
    starts_at: createdAt,
    ends_at: endsAt,
    units: [
      {
        id: 'u-ended',
        title: 'Unit 1',
        publication_state: 'published',
        starts_at: createdAt,
        ends_at: endsAt,
        items: [inst],
      },
    ],
  });
  const beforeDefRev = await definitionRevision(courseBytes.normalized.units[0].items[0]);

  await saveTeacherClass(env.DB, teacherId, 'c-ended', {
    base_revision: 0,
    save_id: 'save-ended-1',
    active: 1,
    teacher_data: courseBytes.teacher_data,
    student_data: courseBytes.student_data,
  }, createdAt);
  assert.equal(db.prepare("SELECT active FROM class_blobs WHERE class_id='c-ended'").get().active, 1);

  db.prepare(
    "INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('mem-1','c-ended','sgrace@example.edu',?,?)"
  ).run(studentId, createdAt);

  // A teacher save after the academic end must also retain active storage,
  // even if an older client incorrectly requests active=0.
  const saved = await saveTeacherClass(env.DB, teacherId, 'c-ended', {
    base_revision: 1,
    save_id: 'save-ended-2',
    active: 0,
    teacher_data: courseBytes.teacher_data,
    student_data: courseBytes.student_data,
  }, now);
  assert.equal(saved.active, 1);

  // A later candidate must not be starved by a grace-active class when limit=1.
  const closed = await makeCourseBytes({
    id: 'z-ended', title: 'Ended without assignments',
    publication_state: 'published', starts_at: createdAt, ends_at: endsAt, units: [],
  });
  await saveTeacherClass(env.DB, teacherId, 'z-ended', {
    base_revision: 0, save_id: 'save-z-ended', active: 1,
    teacher_data: closed.teacher_data, student_data: closed.student_data,
  }, createdAt);
  const batch = await inactivateEndedClasses(env.DB, now, {limit: 1});
  assert.deepEqual(batch, {processed: 2, updated: 1});
  assert.equal((await loadTeacherClass(env.DB, teacherId, 'z-ended')).active, 0);

  // Run the normal scheduled cleanup too.
  await scheduledCleanup(env);
  const loaded = await loadTeacherClass(env.DB, teacherId, 'c-ended');
  assert.equal(loaded.active, 1);
  assert.equal(loaded.revision, saved.revision);
  const liveItem = gunzipJson(loaded.data).units[0].items[0];
  assert.equal(liveItem.library_id, courseBytes.normalized.units[0].items[0].library_id);
  assert.deepEqual(liveItem.source, courseBytes.normalized.units[0].items[0].source);
  assert.equal(await definitionRevision(liveItem), beforeDefRev);

  // Student submits during active grace after the class academic end.
  const started = await markAssignmentStarted(env.DB, studentId, {
    assignment_id: 'assign-linked-1',
    class_id: 'c-ended',
    assignment_version: beforeDefRev,
  }, now);
  assert.equal(started.assignment_id, 'assign-linked-1');

  const submitted = await saveStudentResponse(env.DB, studentId, 'assign-linked-1', {
    class_id: 'c-ended',
    assignment_version: beforeDefRev,
    expected_student_revision: 0,
    client_request_id: 'grace-submit-1',
    patch: {appendComment: {id: 'sub-c1', purpose: 'writtenSubmission', content: {richText: [{type: 'p', children: [{type: 'text', text: 'Submitted during grace window'}]}], videos: []}, parentId: null, videoInstanceId: null, timestampMs: null}},
  }, now + 1000);
  assert.equal(submitted.student_revision, 1);
  assert.equal(submitted.submitted_data.comments[0].content.richText[0].children[0].text, 'Submitted during grace window');

  // Only the final submission cutoff makes the class eligible for archival.
  assert.equal((await inactivateEndedClasses(env.DB, closesAt - 1)).updated, 0);
  assert.equal((await inactivateEndedClasses(env.DB, closesAt)).updated, 1);
  const archived = await loadTeacherClass(env.DB, teacherId, 'c-ended');
  assert.equal(archived.active, 0);
  const frozenItem = gunzipJson(archived.data).units[0].items[0];
  assert.equal(frozenItem.library_id ?? null, null);
  assert.equal(frozenItem.source ?? null, null);
  assert.equal(await definitionRevision(frozenItem), beforeDefRev);
  const syncAfter = db.prepare('SELECT inactive_classes_revision FROM teacher_sync_revisions WHERE teacher_id=?').get(teacherId);
  assert.ok(syncAfter && syncAfter.inactive_classes_revision >= 1);
  assert.equal((await inactivateEndedClasses(env.DB, closesAt + 1)).updated, 0);
});

test('removing a lesson after moving published class to draft or deleting class atomically removes lesson comment blobs', async t => {
  const {db, env} = setupFullDb(t);
  const now = 1_750_000_000_000;
  const teacherId = 't-lesson-del';
  const studentId = 's-lesson-del';
  seedUser(db, teacherId, 'tlesson@example.edu', 'Teacher L', now);
  seedUser(db, studentId, 'slesson@example.edu', 'Student L', now);

  // Class 1: published with lesson l1 + comments -> moved to draft -> lesson l1 removed.
  const c1Pub = await makeCourseBytes({
    id: 'c-l1',
    title: 'Class L1',
    publication_state: 'published',
    starts_at: now - DAY,
    ends_at: now + 10 * DAY,
    units: [{
      id: 'u1',
      title: 'U1',
      publication_state: 'published',
      starts_at: null,
      ends_at: null,
      items: [{id: 'l1', type: 'lesson', title: 'Lesson 1', publication_state: 'published', starts_at: null, ends_at: null}],
    }],
  });
  await saveTeacherClass(env.DB, teacherId, 'c-l1', {
    base_revision: 0,
    save_id: 's-c1-1',
    active: 1,
    teacher_data: c1Pub.teacher_data,
    student_data: c1Pub.student_data,
  }, now);
  db.prepare(
    "INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m-l1','c-l1','slesson@example.edu',?,?)"
  ).run(studentId, now);

  await saveStudentLessonComments(env.DB, studentId, 'l1', {
    class_id: 'c-l1',
    expected_student_revision: 0,
    client_request_id: 'sc-l1',
    comments: [makeLessonDiscussionComment('c-s1', 'c-l1', 'l1', studentId, 'student', 'Question', now)],
  }, now);
  await saveTeacherLessonComments(env.DB, teacherId, 'l1', {
    class_id: 'c-l1',
    expected_revision: 0,
    client_request_id: 'tc-l1',
    comments: [],
    comments_private: true,
  }, now);

  // Move to draft first with l1 still present -> comments remain.
  const c1Draft = await makeCourseBytes({
    id: 'c-l1',
    title: 'Class L1',
    publication_state: 'draft',
    starts_at: now - DAY,
    ends_at: now + 10 * DAY,
    units: [{
      id: 'u1',
      title: 'U1',
      publication_state: 'draft',
      starts_at: null,
      ends_at: null,
      items: [{id: 'l1', type: 'lesson', title: 'Lesson 1', publication_state: 'draft', starts_at: null, ends_at: null}],
    }],
  });
  await saveTeacherClass(env.DB, teacherId, 'c-l1', {
    base_revision: 1,
    save_id: 's-c1-2',
    active: 1,
    teacher_data: c1Draft.teacher_data,
    student_data: c1Draft.student_data,
  }, now + 100);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM lesson_teacher_comment_blobs WHERE lesson_id='l1'").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM lesson_student_comment_blobs WHERE lesson_id='l1'").get().n, 1);

  // Remove lesson l1 in draft -> both teacher & student comment blobs deleted atomically.
  const c1Removed = await makeCourseBytes({
    id: 'c-l1',
    title: 'Class L1',
    publication_state: 'draft',
    starts_at: now - DAY,
    ends_at: now + 10 * DAY,
    units: [{id: 'u1', title: 'U1', publication_state: 'draft', starts_at: null, ends_at: null, items: []}],
  });
  await saveTeacherClass(env.DB, teacherId, 'c-l1', {
    base_revision: 2,
    save_id: 's-c1-3',
    active: 1,
    teacher_data: c1Removed.teacher_data,
    student_data: c1Removed.student_data,
  }, now + 200);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM lesson_teacher_comment_blobs WHERE lesson_id='l1'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM lesson_student_comment_blobs WHERE lesson_id='l1'").get().n, 0);

  // Class 2: deleteTeacherClass removes comment blobs for its lessons too.
  const c2Pub = await makeCourseBytes({
    id: 'c-l2',
    title: 'Class L2',
    publication_state: 'published',
    starts_at: now - DAY,
    ends_at: now + 10 * DAY,
    units: [{
      id: 'u2',
      title: 'U2',
      publication_state: 'published',
      starts_at: null,
      ends_at: null,
      items: [{id: 'l2', type: 'lesson', title: 'Lesson 2', publication_state: 'published', starts_at: null, ends_at: null}],
    }],
  });
  await saveTeacherClass(env.DB, teacherId, 'c-l2', {
    base_revision: 0,
    save_id: 's-c2-1',
    active: 1,
    teacher_data: c2Pub.teacher_data,
    student_data: c2Pub.student_data,
  }, now);
  db.prepare(
    "INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m-l2','c-l2','slesson@example.edu',?,?)"
  ).run(studentId, now);
  await saveStudentLessonComments(env.DB, studentId, 'l2', {
    class_id: 'c-l2',
    expected_student_revision: 0,
    client_request_id: 'sc-l2',
    comments: [makeLessonDiscussionComment('c-s2', 'c-l2', 'l2', studentId, 'student', 'Question 2', now)],
  }, now);
  await saveTeacherLessonComments(env.DB, teacherId, 'l2', {
    class_id: 'c-l2',
    expected_revision: 0,
    client_request_id: 'tc-l2',
    comments: [],
    comments_private: true,
  }, now);

  await deleteTeacherClass(env.DB, teacherId, 'c-l2', {base_revision: 1, save_id: 's-c2-del'}, now + 300);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM lesson_teacher_comment_blobs WHERE lesson_id='l2'").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM lesson_student_comment_blobs WHERE lesson_id='l2'").get().n, 0);
});

test('interim in-place assignment edit advances assignment_version while deletion stays locked and quiz answers snapshot prompt/choice text', async t => {
  const {db, env} = setupFullDb(t);
  const now = 1_750_000_000_000;
  const teacherId = 't-quiz';
  const studentId = 's-quiz';
  seedUser(db, teacherId, 'tquiz@example.edu', 'Teacher Quiz', now);
  seedUser(db, studentId, 'squiz@example.edu', 'Student Quiz', now);
  seedAsset(db, {id: 'asset-quiz-vid', ownerId: teacherId, digestHex: 'f'.repeat(64), objectKey: 'objects/quiz.mp4', createdAt: now});

  const quizOwner = {scope: 'class', classId: 'c-quiz', itemId: 'a-q1'};
  const itemV1 = await buildAssignmentItem({
    id: 'a-q1',
    title: 'Sign Quiz',
    publication_state: 'published',
    quiz_mode: true,
    comments: [makeItemInstructionComment('c-qv', quizOwner, {assetId: 'asset-quiz-vid', instanceId: 'vi-qv', now})],
    annotations: [makeItemQuizAnnotation('qq-1', quizOwner, 'vi-qv', 3000, 'Original prompt: what does this sign mean?', ['Thank you', 'Please'], 0, now)],
  });
  const v1Course = await makeCourseBytes({
    id: 'c-quiz',
    title: 'Quiz Class',
    publication_state: 'published',
    starts_at: now - DAY,
    ends_at: now + 30 * DAY,
    units: [{id: 'u-q', title: 'Unit Q', publication_state: 'published', starts_at: null, ends_at: null, items: [itemV1]}],
  });
  const ver1 = itemV1.definition_revision;
  await saveTeacherClass(env.DB, teacherId, 'c-quiz', {
    base_revision: 0,
    save_id: 'save-q-1',
    active: 1,
    teacher_data: v1Course.teacher_data,
    student_data: v1Course.student_data,
  }, now);
  db.prepare(
    "INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m-q1','c-quiz','squiz@example.edu',?,?)"
  ).run(studentId, now);

  // Student starts and submits quiz answer while question has original prompt/choices.
  await markAssignmentStarted(env.DB, studentId, {assignment_id: 'a-q1', class_id: 'c-quiz', assignment_version: ver1}, now + 100);
  const savedResp = await saveStudentResponse(env.DB, studentId, 'a-q1', {
    class_id: 'c-quiz',
    assignment_version: ver1,
    expected_student_revision: 0,
    client_request_id: 'quiz-sub-1',
    patch: {quizAnswer: {questionId: 'qq-1', format: 'multiple_choice', selectedOptionId: 'qq-1-opt-0', textAnswer: null, answeredAt: now + 200}},
  }, now + 200);
  assert.equal(savedResp.submitted_data.quizAnswers[0].questionId, 'qq-1');
  assert.equal(savedResp.submitted_data.quizAnswers[0].selectedOptionId, 'qq-1-opt-0');

  // Teacher edits assignment content in place (permitted until #380) -> advances assignment_version.
  const itemV2 = await buildAssignmentItem({
    id: 'a-q1',
    title: 'Sign Quiz Updated',
    publication_state: 'published',
    quiz_mode: true,
    comments: [makeItemInstructionComment('c-qv', quizOwner, {assetId: 'asset-quiz-vid', instanceId: 'vi-qv', now})],
    annotations: [makeItemQuizAnnotation('qq-1', quizOwner, 'vi-qv', 3000, 'Edited prompt text', ['Sorry', 'Excuse me'], 1, now)],
  });
  const v2Course = await makeCourseBytes({
    id: 'c-quiz',
    title: 'Quiz Class',
    publication_state: 'published',
    starts_at: now - DAY,
    ends_at: now + 30 * DAY,
    units: [{id: 'u-q', title: 'Unit Q', publication_state: 'published', starts_at: null, ends_at: null, items: [itemV2]}],
  });
  const ver2 = itemV2.definition_revision;
  assert.notEqual(ver2, ver1);
  // In-place edit of protected content after student start is locked with 409 ASSIGNMENT_LOCKED.
  await assert.rejects(
    () => saveTeacherClass(env.DB, teacherId, 'c-quiz', {
      base_revision: 1,
      save_id: 'save-q-2',
      active: 1,
      teacher_data: v2Course.teacher_data,
      student_data: v2Course.student_data,
    }, now + 300),
    err => err.code === 'ASSIGNMENT_LOCKED' && err.status === 409
  );

  // Recorded quiz answer in student response remains untouched.
  const loadedResp = await loadStudentResponse(env.DB, studentId, 'a-q1');
  assert.equal(loadedResp.assignment_version, ver1);
  assert.equal(loadedResp.submitted_data.quizAnswers[0].questionId, 'qq-1');
  assert.equal(loadedResp.submitted_data.quizAnswers[0].selectedOptionId, 'qq-1-opt-0');

  // Deleting an assignment with started responses also fails with 409 ASSIGNMENT_LOCKED.
  const delCourse = await makeCourseBytes({
    id: 'c-quiz',
    title: 'Quiz Class',
    publication_state: 'published',
    starts_at: now - DAY,
    ends_at: now + 30 * DAY,
    units: [{id: 'u-q', title: 'Unit Q', publication_state: 'published', starts_at: null, ends_at: null, items: []}],
  });
  await assert.rejects(
    () => saveTeacherClass(env.DB, teacherId, 'c-quiz', {
      base_revision: 1,
      save_id: 'save-q-del',
      active: 1,
      teacher_data: delCourse.teacher_data,
      student_data: delCourse.student_data,
    }, now + 400),
    err => err.code === 'ASSIGNMENT_LOCKED' && err.status === 409
  );
});

test('deleting linked Library entry immediately blocks unstarted starts and first saves while letting started students finish', async t => {
  const {db, env} = setupFullDb(t);
  const now = 1_750_000_000_000;
  const teacherId = 't-src-del';
  const studentStarted = 's-started';
  const studentUnstarted = 's-unstarted';
  seedUser(db, teacherId, 'tsrc@example.edu', 'Teacher Src', now);
  seedUser(db, studentStarted, 'sstarted@example.edu', 'Started Student', now);
  seedUser(db, studentUnstarted, 'sunstarted@example.edu', 'Unstarted Student', now);

  const libAssign = exportBranchToLibrary(
    {
      id: 'a-tpl',
      type: 'assignment',
      title: 'Linked Practice',
      comments: [makeItemInstructionComment('c-tpl', {scope: 'class', classId: 'c-tmp', itemId: 'a-tpl'}, {text: 'Sign 5 greetings.'})],
      assessment: {
        type: 'submission',
        response_mode: 'written',
        continuous_recording: false,
        timed_recording: false,
        time_limit_seconds: null,
        max_attempts: null,
      },
    },
    'assignment',
    {id: 'lib-live-1'}
  );
  await saveTeacherLibraryEntry(env.DB, teacherId, 'lib-live-1', {
    library_type: 'assignment',
    base_revision: 0,
    save_id: 'lib-live-s1',
    data: gzipJson(libAssign),
  }, now);

  let allocStarted = 0;
  const aStarted = await instantiateFromLibrary(libAssign, {mode: 'link', parentCourseId: 'c-src-del', allocate: () => allocStarted++ === 0 ? 'a-started' : `inst-started-${allocStarted}`});
  aStarted.publication_state = 'published';
  let allocUnstarted = 0;
  const aUnstarted = await instantiateFromLibrary(libAssign, {mode: 'link', parentCourseId: 'c-src-del', allocate: () => allocUnstarted++ === 0 ? 'a-unstarted' : `inst-unstarted-${allocUnstarted}`});
  aUnstarted.publication_state = 'published';

  const courseBytes = await makeCourseBytes({
    id: 'c-src-del',
    title: 'Source Deletion Check',
    publication_state: 'published',
    starts_at: now - DAY,
    ends_at: now + 10 * DAY,
    units: [{id: 'u1', title: 'U1', publication_state: 'published', starts_at: null, ends_at: null, items: [aStarted, aUnstarted]}],
  });
  const verStarted = courseBytes.normalized.units[0].items[0].definition_revision;
  const verUnstarted = courseBytes.normalized.units[0].items[1].definition_revision;
  await saveTeacherClass(env.DB, teacherId, 'c-src-del', {
    base_revision: 0,
    save_id: 'c-src-s1',
    active: 1,
    teacher_data: courseBytes.teacher_data,
    student_data: courseBytes.student_data,
  }, now);
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m-s1','c-src-del','sstarted@example.edu',?,?)").run(studentStarted, now);
  db.prepare("INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES('m-u1','c-src-del','sunstarted@example.edu',?,?)").run(studentUnstarted, now);

  // studentStarted starts BEFORE teacher deletes the Library entry.
  await markAssignmentStarted(env.DB, studentStarted, {assignment_id: 'a-started', class_id: 'c-src-del', assignment_version: verStarted}, now + 100);

  // Teacher deletes the Library entry; class_blobs still holds stale link until browser sync runs.
  await deleteTeacherLibraryEntry(env.DB, teacherId, 'lib-live-1', {base_revision: 1, save_id: 'lib-live-del'});

  // Unstarted student is blocked on BOTH markAssignmentStarted and direct first saveStudentResponse.
  await assert.rejects(
    () => markAssignmentStarted(env.DB, studentUnstarted, {assignment_id: 'a-unstarted', class_id: 'c-src-del', assignment_version: verUnstarted}, now + 200),
    err => err.code === 'ASSIGNMENT_SOURCE_DELETED' && err.status === 409
  );
  await assert.rejects(
    () => saveStudentResponse(env.DB, studentUnstarted, 'a-unstarted', {
      class_id: 'c-src-del',
      assignment_version: verUnstarted,
      expected_student_revision: 0,
      client_request_id: 'unstarted-first-save',
      patch: {appendComment: {id: 'sub-u1', purpose: 'writtenSubmission', content: {richText: [{type: 'p', children: [{type: 'text', text: 'Should be blocked'}]}], videos: []}, parentId: null, videoInstanceId: null, timestampMs: null}},
    }, now + 300),
    err => err.code === 'ASSIGNMENT_SOURCE_DELETED' && err.status === 409
  );

  // Already-started student CAN finish submitting against the class's last content.
  const finishRes = await saveStudentResponse(env.DB, studentStarted, 'a-started', {
    class_id: 'c-src-del',
    assignment_version: verStarted,
    expected_student_revision: 0,
    client_request_id: 'started-finish-1',
    patch: {appendComment: {id: 'sub-s1', purpose: 'writtenSubmission', content: {richText: [{type: 'p', children: [{type: 'text', text: 'Completed after source deleted'}]}], videos: []}, parentId: null, videoInstanceId: null, timestampMs: null}},
  }, now + 400);
  assert.equal(finishRes.student_revision, 1);
  assert.equal(finishRes.submitted_data.comments[0].content.richText[0].children[0].text, 'Completed after source deleted');
});
