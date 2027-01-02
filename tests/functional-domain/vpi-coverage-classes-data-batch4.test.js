import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {planChildDates} from '../../web/classes-data/child-dates.js';
import {studioDisabledReason} from '../../web/classes-data/classes-authoring-source.js';
import {applyInstructionalPatch} from '../../web/classes-data/classes-instructional-patch.js';
import {patchLibraryEntryContent} from '../../web/classes-data/library-instructional-patch.js';
import {saveLibraryAuthoringPatch} from '../../web/classes-data/library-authoring-source.js';
import {encodeLibraryEntry, decodeLibraryEntry, encodeClass, decodeClass, decodeStudentClass} from '../../web/classes-data/workspace-compression-worker.js';
import {defaultAssessment} from '../../shared/classes-data/instructional-content.js';
import {newEntityId} from '../../shared/classes-data/model.js';

const START = Date.UTC(2026, 8, 1, 12, 0, 0);
const END = Date.UTC(2026, 10, 1, 23, 59, 0);
const DAY = 86_400_000;

test('child-dates.js covers class timezone rebase, child date conflicts, and unit planning', () => {
  const course = {
    id: 'c1',
    timezone: 'America/New_York',
    starts_at: START,
    ends_at: END,
    units: [
      {
        id: 'u1',
        starts_at: START,
        ends_at: END,
        items: [
          {id: 'i1', type: 'lesson', starts_at: START + DAY, ends_at: END - DAY},
          {id: 'i2', type: 'assignment', starts_at: null, ends_at: null}
        ]
      }
    ]
  };
  // Narrowing class dates causes u1 and i1 to conflict
  const res = planChildDates(course, course, {
    starts_at: START + 10 * DAY,
    ends_at: END - 10 * DAY,
    timezone: 'America/Los_Angeles'
  }, START);
  assert.ok(res.all.length >= 2);
  assert.ok(res.conflicts.length >= 1);

  // Unit-level planChildDates
  const uRes = planChildDates(course, course.units[0], {
    starts_at: START + 5 * DAY,
    ends_at: END - 5 * DAY
  }, START);
  assert.equal(uRes.conflicts.length, 1);
});

test('classes-authoring-source.js, classes-instructional-patch.js, library-instructional-patch.js, and library-authoring-source.js gaps', async () => {
  // classes-authoring-source.js
  assert.equal(studioDisabledReason({editable: true, course: {}, state: {}}), '');
  assert.ok(studioDisabledReason({editable: false, course: {}, state: {}}).includes('read-only'));
  assert.ok(studioDisabledReason({editable: true, course: {read_only: true}, state: {}}).includes('read-only'));
  assert.ok(studioDisabledReason({editable: true, course: {}, state: {conflict: true}}).includes('save issue'));

  // classes-instructional-patch.js
  const assign = {id: newEntityId(), type: 'assignment', comments: []};
  const lesson = {id: newEntityId(), type: 'lesson', comments: []};
  applyInstructionalPatch(assign, {quiz_mode: true, assessment: defaultAssessment()});
  assert.equal(assign.quiz_mode, true);
  assert.equal(assign.assessment.type, 'submission');
  applyInstructionalPatch(assign, {quiz_mode: false, assessment: null});
  assert.equal('quiz_mode' in assign, false);
  assert.equal('assessment' in assign, false);
  assert.throws(() => applyInstructionalPatch(lesson, {quiz_mode: true}), e => e.code === 'INVALID_REQUEST');
  assert.throws(() => applyInstructionalPatch(assign, {quiz_mode: 'yes'}), e => e.code === 'INVALID_REQUEST');
  assert.throws(() => applyInstructionalPatch(lesson, {assessment: defaultAssessment()}), e => e.code === 'INVALID_REQUEST');
  assert.throws(() => applyInstructionalPatch(assign, {assessment: {type: 'bad'}}), e => e.code === 'INVALID_REQUEST');
  assert.throws(() => applyInstructionalPatch(assign, {appendComment: {}}), e => e.code === 'INVALID_REQUEST');

  // library-instructional-patch.js (non-null assessment)
  const libAssignId = newEntityId();
  const libEntry = {id: libAssignId, library_type: 'assignment', title: 'A', tags: [], favorite: false, revision: 1, comments: []};
  const patched = patchLibraryEntryContent(libEntry, {assessment: defaultAssessment()}, {nodeId: libAssignId});
  assert.equal(patched.assessment.type, 'submission');

  // library-authoring-source.js (records() fallback blocked check)
  await assert.rejects(() => saveLibraryAuthoringPatch({
    accountId: 't1',
    entryId: libAssignId,
    nodeId: libAssignId,
    patch: {quiz_mode: true},
    isActive: () => true,
    workspace: {
      isReadOnly: () => false,
      records: async () => [{id: libAssignId, outbox: {save_id: 's1'}, attempted: true}],
      get: async () => libEntry
    }
  }), /Retry or resolve/);
});

test('library-catalog.js dependencies() covers nested links, circular link error, and missing target error', async t => {
  const unitId = newEntityId();
  const lessonId = newEntityId();
  const cycleA = newEntityId();
  const cycleB = newEntityId();
  const lessonEntry = {id: lessonId, library_type: 'lesson', title: 'L', tags: [], favorite: false, revision: 1, comments: []};
  const unitEntry = {
    id: unitId, library_type: 'unit', title: 'U', tags: [], favorite: false, revision: 1,
    items: [{id: newEntityId(), slot_id: newEntityId(), type: 'lesson', title: 'L', library_id: lessonId, reuse_mode: 'link'}]
  };
  const entryA = {
    id: cycleA, library_type: 'unit', title: 'A', tags: [], favorite: false, revision: 1,
    items: [{id: newEntityId(), slot_id: newEntityId(), type: 'lesson', title: 'B', library_id: cycleB, reuse_mode: 'link'}]
  };
  const entryB = {
    id: cycleB, library_type: 'unit', title: 'B', tags: [], favorite: false, revision: 1,
    items: [{id: newEntityId(), slot_id: newEntityId(), type: 'lesson', title: 'A', library_id: cycleA, reuse_mode: 'link'}]
  };
  globalThis.__catStore = new Map([[lessonId, lessonEntry], [unitId, unitEntry], [cycleA, entryA], [cycleB, entryB]]);
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      if (ctx.parentURL?.includes('/library-catalog.js') && url.endsWith('/library-workspace.js')) {
        return {
          shortCircuit: true,
          url: 'data:text/javascript,' + encodeURIComponent(`
            export const libraryLockPrefix = t => 'lock:' + t;
            export const createLibraryWorkspace = () => ({
              list: async () => [],
              refresh: async () => [],
              getAccepted: async id => globalThis.__catStore.get(id) || null,
              close() {}
            });
          `)
        };
      }
      return next(url, ctx);
    }
  });
  t.after(() => { hooks.deregister(); delete globalThis.__catStore; });

  const {createLibraryCatalog} = await import('../../web/classes-data/library-catalog.js?cov-cat=1');
  const catalog = createLibraryCatalog({accountId: 't1', canExport: () => true});

  const deps = await catalog.dependencies(unitEntry);
  assert.equal(deps.has(lessonId), true);

  await assert.rejects(() => catalog.dependencies(entryA), /Circular Library link/);
  await assert.rejects(() => catalog.dependencies({
    id: newEntityId(), library_type: 'unit', title: 'Missing', tags: [], favorite: false, revision: 1,
    items: [{id: newEntityId(), slot_id: newEntityId(), type: 'lesson', title: 'Gone', library_id: newEntityId(), reuse_mode: 'link'}]
  }), /unavailable/);
  catalog.close();
});

test('workspace-compression-worker.js covers encode/decode for class, student class, and library entry', async () => {
  const libEntry = {id: newEntityId(), library_type: 'lesson', title: 'L', tags: [], favorite: false, revision: 1, comments: []};
  const libBytes = await encodeLibraryEntry(libEntry);
  assert.equal((await decodeLibraryEntry(libBytes)).id, libEntry.id);

  const course = {
    id: newEntityId(),
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: START,
    ends_at: END,
    revision: 1,
    timezone: 'UTC',
    deadline_time: '23:59',
    tags: [],
    favorite: false,
    units: [{id: newEntityId(), title: 'U1', publication_state: 'published', starts_at: START, ends_at: END, items: []}]
  };
  const enc = await encodeClass(course, START);
  assert.equal((await decodeClass(enc.teacher_bytes)).id, course.id);
  assert.equal((await decodeStudentClass(enc.student_bytes)).id, course.id);
});
