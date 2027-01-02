import test from 'node:test';
import assert from 'node:assert/strict';
import {
  backfillLegacyTeachingLibraries,
  ensureLegacyLibraryRollout,
  runLegacyLibraryRollout
} from '../../cloudflare/library-blobs.js';
import {
  loadTeacherClassAssignmentAccessMap,
  inactivateEndedClasses,
  mutateTeacherAssignmentAccess
} from '../../cloudflare/class-blobs.js';
import {handleClasses} from '../../cloudflare/classes-data/routes.js';
import {gzipJson} from '../../cloudflare/gzip-json.js';
import {newEntityId} from '../../shared/classes-data/model.js';

test('cloudflare/library-blobs.js covers backfillLegacyTeachingLibraries, ensureLegacyLibraryRollout, and runLegacyLibraryRollout', async () => {
  const ownerOk = newEntityId();
  const ownerFail = newEntityId();
  const lessonId = newEntityId();
  const assignId = newEntityId();
  const unitId = newEntityId();
  const unitChildId = newEntityId();
  const skippedId = newEntityId();
  const quizSetId = newEntityId();
  const q1Id = newEntityId();
  const q2Id = newEntityId();
  const inserted = [];
  const completedOwners = new Set();

  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes('FROM library_rollout_queue WHERE owner_id=?')) {
                return args[0] === ownerOk || args[0] === ownerFail ? {owner_id: args[0]} : null;
              }
              return null;
            },
            async all() {
              if (sql.includes('SELECT entry_id FROM library_blobs')) {
                return {results: [{entry_id: skippedId}]};
              }
              if (sql.includes('FROM teaching_library_entries l')) {
                if (args[0] === ownerFail) {
                  return {results: []};
                }
                return {
                  results: [
                    {
                      id: skippedId,
                      library_type: 'unit',
                      tags_json: '[]',
                      favorite: 0,
                      updated_at: 1000,
                      title: 'Already Migrated',
                      video_asset_id: null,
                      assignment_settings_json: '{}',
                      quiz_set_id: null,
                      content_json: '[]'
                    },
                    {
                      id: lessonId,
                      library_type: 'unit',
                      tags_json: '["Core"]',
                      favorite: 1,
                      updated_at: 2000,
                      title: 'Legacy Lesson',
                      video_asset_id: null,
                      assignment_settings_json: '{}',
                      quiz_set_id: null,
                      content_json: JSON.stringify([{type: 'p', children: [{type: 'text', text: 'Watch this'}]}])
                    },
                    {
                      id: assignId,
                      library_type: 'assignment',
                      tags_json: '["Quiz"]',
                      favorite: 0,
                      updated_at: 3000,
                      title: 'Legacy Quiz Assignment',
                      video_asset_id: 'asset-vid-1',
                      assignment_settings_json: JSON.stringify({response_mode: 'video'}),
                      quiz_set_id: quizSetId,
                      content_json: '[]'
                    }
                  ]
                };
              }
              if (sql.includes('FROM quiz_questions')) {
                return {
                  results: [
                    {id: q1Id, quiz_set_id: quizSetId, at_seconds: 1.5, prompt: 'Which sign?', question_type: 'multiple_choice', options_json: '["Wave","Bow"]', correct_option: 0},
                    {id: q2Id, quiz_set_id: quizSetId, at_seconds: 4, prompt: 'Explain', question_type: 'written', options_json: '[]', correct_option: null}
                  ]
                };
              }
              if (sql.includes('FROM unit_library_entries')) {
                if (args[0] === ownerFail) {
                  return {results: [{id: newEntityId(), title: 'Broken Unit', tags_json: '[]', favorite: 0, updated_at: 4000}]};
                }
                return {results: [{id: unitId, title: 'Legacy Unit', tags_json: '["U1"]', favorite: 1, updated_at: 4000}]};
              }
              if (sql.includes('FROM unit_library_items')) {
                if (args[0] === unitId) {
                  return {results: [{id: unitChildId, unit_entry_id: unitId, child_entry_id: lessonId, position: 0}]};
                }
                return {results: [{id: newEntityId(), unit_entry_id: args[0], child_entry_id: newEntityId(), position: 0}]};
              }
              return {results: []};
            },
            async run() {
              if (sql.includes('INSERT OR IGNORE INTO library_blobs')) {
                inserted.push({id: args[0], owner: args[1], type: args[2]});
                return {meta: {changes: 1}};
              }
              if (sql.includes('SET completed_at=?')) {
                completedOwners.add(args[1]);
              }
              return {meta: {changes: 1}};
            }
          };
        },
        async all() {
          if (sql.includes('FROM library_rollout_queue WHERE completed_at IS NULL')) {
            return {results: [{owner_id: ownerOk}, {owner_id: ownerFail}]};
          }
          return {results: []};
        }
      };
    }
  };

  await assert.rejects(() => backfillLegacyTeachingLibraries(db, ''));
  assert.equal(await ensureLegacyLibraryRollout(db, newEntityId(), 5000), null);

  const summary = await runLegacyLibraryRollout(db, 5000);
  assert.equal(summary.completed, 1);
  assert.equal(summary.failed, 1);
  assert.equal(summary.migrated, 3);
  assert.equal(summary.skipped, 1);
  assert.equal(completedOwners.has(ownerOk), true);
  assert.equal(inserted.length, 3);
});

test('cloudflare/class-blobs.js covers loadTeacherClassAssignmentAccessMap, inactivateEndedClasses, and mutateTeacherAssignmentAccess', async () => {
  const teacherId = newEntityId();
  const classId = newEntityId();
  const assignId = newEntityId();
  const studentId = newEntityId();
  const NOW = Date.UTC(2026, 9, 10, 12, 0, 0);
  const PAST = Date.UTC(2026, 8, 1, 0, 0, 0);

  const endedCourse = {
    id: classId,
    title: 'Ended ASL',
    publication_state: 'published',
    starts_at: PAST - 86_400_000 * 30,
    ends_at: PAST,
    revision: 1,
    timezone: 'UTC',
    deadline_time: '23:59',
    tags: [],
    favorite: false,
    units: [{id: newEntityId(), title: 'U1', publication_state: 'published', starts_at: PAST - 86_400_000 * 10, ends_at: PAST, items: [{id: assignId, type: 'assignment', title: 'A1', publication_state: 'published', starts_at: PAST - 86_400_000 * 10, ends_at: PAST, group_id: assignId, version: 1, predecessor_id: null, grace_days: 0, closes_at: PAST, close_origin: null, definition_revision: 'a'.repeat(64)}]}]
  };
  const teacherBytes = await gzipJson(endedCourse, {maxJsonBytes: 1_000_000, maxBlobBytes: 1_000_000, onTooLarge: () => Error('big')});

  let batchCalls = 0;
  let restricted = true;
  let listedEnded = false;
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql,
            args,
            async all() {
              if (sql.includes('FROM class_blob_assignment_restrictions r')) {
                return {results: [{class_id: classId, assignment_id: assignId, grant_count: 2}]};
              }
              if (sql.includes('FROM class_blobs') && sql.includes('ends_at<=')) {
                if (listedEnded) return {results: []};
                listedEnded = true;
                return {
                  results: [
                    {class_id: classId, teacher_id: teacherId, teacher_revision: 1, student_revision: 1, teacher_data: teacherBytes, student_data: null},
                    {class_id: newEntityId(), teacher_id: teacherId, teacher_revision: 1, student_revision: 1, teacher_data: new Uint8Array([1, 2, 3]), student_data: null}
                  ]
                };
              }
              if (sql.includes('FROM class_blob_memberships m')) {
                return {results: [{user_id: studentId, display_name: 'Stu', enrolled_at: 100, has_grant: 1}]};
              }
              return {results: []};
            },
            async first() {
              if (sql.includes('FROM class_blobs') && sql.includes('class_id=?')) {
                return {class_id: classId, teacher_id: teacherId, active: 1, marked_for_deletion: 0, teacher_data: teacherBytes};
              }
              if (sql.includes('FROM class_blob_assignment_restrictions')) {
                return restricted ? {1: 1} : null;
              }
              if (sql.includes('FROM class_blob_memberships')) {
                return {user_id: studentId};
              }
              return null;
            },
            async run() {
              return {meta: {changes: 1}};
            }
          };
        }
      };
    },
    async batch(stmts) {
      batchCalls += stmts.length;
      return stmts.map(() => ({meta: {changes: 1}}));
    }
  };

  // loadTeacherClassAssignmentAccessMap: classId, active: 1, active: 0, default
  assert.equal((await loadTeacherClassAssignmentAccessMap(db, teacherId, {classId})).get(classId)[assignId], 2);
  assert.equal((await loadTeacherClassAssignmentAccessMap(db, teacherId, {active: 1})).get(classId)[assignId], 2);
  assert.equal((await loadTeacherClassAssignmentAccessMap(db, teacherId, {active: 0})).get(classId)[assignId], 2);
  assert.equal((await loadTeacherClassAssignmentAccessMap(db, teacherId)).get(classId)[assignId], 2);
  await assert.rejects(() => loadTeacherClassAssignmentAccessMap(db, ''));

  // inactivateEndedClasses (covers 1 valid ended class + 1 corrupted blob error catch)
  const inact = await inactivateEndedClasses(db, NOW, {limit: 10});
  assert.equal(inact.processed, 2);
  assert.equal(inact.updated, 1);

  // mutateTeacherAssignmentAccess: set_mode (all + selected), grant, remove, remove_all
  await mutateTeacherAssignmentAccess(db, teacherId, classId, assignId, {action: 'set_mode', mode: 'all'}, NOW);
  restricted = false;
  await mutateTeacherAssignmentAccess(db, teacherId, classId, assignId, {action: 'set_mode', mode: 'selected'}, NOW);
  restricted = true;
  await mutateTeacherAssignmentAccess(db, teacherId, classId, assignId, {action: 'grant', user_id: studentId}, NOW);
  await mutateTeacherAssignmentAccess(db, teacherId, classId, assignId, {action: 'remove', user_id: studentId}, NOW);
  await mutateTeacherAssignmentAccess(db, teacherId, classId, assignId, {action: 'remove_all'}, NOW);
  assert.ok(batchCalls > 0);
});

test('cloudflare/classes-data/routes.js covers student preferences, revisions, assets, and archive routes', async () => {
  const user = {id: newEntityId(), role: 'student'};
  const classId = newEntityId();
  const db = {
    prepare() {
      return {
        bind() {
          return {
            async first() { return null; },
            async all() { return {results: []}; },
            async run() { return {meta: {changes: 1}}; }
          };
        }
      };
    },
    async batch(stmts) { return stmts.map(() => ({meta: {changes: 1}})); }
  };
  const env = {
    APP_ORIGIN: 'https://app.example',
    CLASSES_DATA_ENABLED: '1',
    CLASSES_DATA_ALLOWED_ORIGINS: '*',
    DB: db,
    CLASS_ARCHIVE_SECRET: '0123456789abcdef0123456789abcdef',
    CLASS_ARCHIVE_EXPORT_ENABLED: '0'
  };
  const h = {Origin: 'https://app.example'};
  const req = (path, init = {}) => handleClasses(new Request('https://app.example' + path, {headers: h, ...init}), env, user, path.split('?')[0]);

  // Student preferences: GET, GET ?meta=1, POST 405, PUT bad JSON 400, PUT valid JSON
  assert.equal((await req('/api/classes-data/student/preferences')).status, 200);
  assert.equal((await req('/api/classes-data/student/preferences?meta=1')).status, 200);
  assert.equal((await req('/api/classes-data/student/preferences', {method: 'POST'})).status, 405);
  assert.equal((await req('/api/classes-data/student/preferences', {method: 'PUT', body: '{bad'})).status, 400);
  await req('/api/classes-data/student/preferences', {method: 'PUT', body: JSON.stringify({base_revision: 0, save_id: 's1', preferences: {}})});

  // Student revisions & assets: GET + 405
  assert.equal((await req('/api/classes-data/student/classes/revisions')).status, 200);
  assert.equal((await req('/api/classes-data/student/classes/revisions', {method: 'POST'})).status, 405);
  assert.equal((await req('/api/classes-data/student/assets')).status, 200);
  assert.equal((await req('/api/classes-data/student/assets', {method: 'POST'})).status, 405);

  // Student archives: policy, key, verify (invalid), manifest (invalid instructions / disabled / 503)
  assert.equal((await req('/api/classes-data/student/archives/policy')).status, 200);
  assert.equal((await req('/api/classes-data/student/archives/policy', {method: 'POST'})).status, 405);
  assert.equal((await req('/api/classes-data/student/archives/key')).status, 200);
  assert.equal((await req('/api/classes-data/student/archives/key', {method: 'POST'})).status, 405);
  assert.equal((await req('/api/classes-data/student/archives/verify', {method: 'POST', body: '{}'})).status, 400);
  assert.equal((await req(`/api/classes-data/student/classes/${classId}/archive-manifest?instructions=bad`)).status, 400);
  assert.equal((await req(`/api/classes-data/student/classes/${classId}/archive-manifest?instructions=1`)).status, 403);
  assert.equal((await req(`/api/classes-data/student/classes/${classId}/archive-manifest?instructions=0`)).status, 503);
});
