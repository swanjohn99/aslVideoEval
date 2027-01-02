import test from 'node:test';
import assert from 'node:assert/strict';
import {createClassesAdapter} from '../../web/classes-data/classes-adapter.js';
import {createClassStore, createMemoryClassStorage, teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {createRichTextParagraph} from '../../shared/classes-data/studio-records.js';
import {newEntityId} from '../../shared/classes-data/model.js';

function makeComment(text, classId, itemId, videos = []) {
  return [{
    id: newEntityId(),
    owner: {scope: 'class', classId, itemId},
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'instruction',
    status: 'published',
    content: {richText: videos.length ? [] : createRichTextParagraph(text), videos},
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: 1000,
    updatedAt: 1000
  }];
}

function createMockGate() {
  let active = false;
  return {
    async acquire() { active = true; return true; },
    release() { active = false; },
    snapshot() { return {active}; }
  };
}

test('web/classes-data/classes-adapter.js covers findClassIdForTarget, participation verification, and deferred revalidation', async () => {
  const classId = newEntityId();
  const unitId = newEntityId();
  const lessonId = newEntityId();
  const assignId = newEntityId();
  const linkedLessonId = newEntityId();
  const now = Date.UTC(2026, 9, 15, 12, 0, 0);

  let serverRev = 1;
  let online = true;
  let participationMode = 'ok';
  let mediaResolverMode = 'ready';

  const course = {
    id: classId,
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: now - 86_400_000 * 10,
    ends_at: now + 86_400_000 * 30,
    timezone: 'UTC',
    deadline_time: '23:59',
    tags: [],
    favorite: false,
    units: [{
      id: unitId,
      title: 'Unit 1',
      publication_state: 'published',
      starts_at: now - 86_400_000 * 5,
      ends_at: now + 86_400_000 * 20,
      items: [
        {id: lessonId, type: 'lesson', title: 'Lesson 1', publication_state: 'published', comments: makeComment('L1', classId, lessonId)},
        {
          id: linkedLessonId,
          type: 'lesson',
          title: 'Linked',
          publication_state: 'published',
          reuse_mode: 'link',
          library_id: newEntityId(),
          comments: makeComment('Linked', classId, linkedLessonId)
        },
        {
          id: assignId,
          type: 'assignment',
          title: 'Assign 1',
          publication_state: 'published',
          starts_at: now - 86_400_000 * 5,
          ends_at: now + 86_400_000 * 15,
          group_id: assignId,
          version: 1,
          predecessor_id: null,
          grace_days: 0,
          closes_at: now + 86_400_000 * 15,
          close_origin: null,
          comments: makeComment('Prompt 1', classId, assignId)
        }
      ]
    }]
  };

  const namespace = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const store = createClassStore(namespace, {storage: createMemoryClassStorage()});
  const adapter = createClassesAdapter({
    store,
    namespace,
    gate: createMockGate(),
    online: () => online,
    autosave: false,
    now: () => now,
    resolveMedia: async () => {
      if (mediaResolverMode === 'pending') return {ready: false, status: 'pending'};
      if (mediaResolverMode === 'failed') return {ready: false, status: 'failed', failedVideos: [{code: 'MEDIA_UPLOAD_FAILED', message: 'Upload failed'}]};
      return {ready: true};
    },
    prepareSave: async rec => ({
      class_id: rec.class_id,
      base_revision: rec.revision,
      save_id: newEntityId(),
      action: 'save',
      active: 1,
      teacher_bytes: new Uint8Array([1, 2]),
      student_bytes: null
    }),
    transport: {
      readRevisions: async () => [{class_id: classId, revision: serverRev, active: 1, student_revision: 0}],
      readClass: async () => ({class_id: classId, revision: serverRev, active: 1, student_revision: 0, course: structuredClone(course)}),
      commitClass: async () => ({revision: ++serverRev, active: 1, student_revision: 0, accepted_at: now}),
      readParticipation: async () => {
        if (participationMode === 'throw') throw Error('network down');
        if (participationMode === 'empty') return [];
        if (participationMode === 'retained') return [{id: assignId, retained: true, authorized: ['s1'], started: ['s1'], submitted: []}];
        return [{id: assignId, retained: false, authorized: [], started: [], submitted: []}];
      }
    }
  });

  await adapter.load();

  // 1. findClassIdForTarget via unitId and lessonId (no class_id supplied)
  await adapter.edit({type: 'rename', target_id: unitId, title: 'Unit 1 Renamed'});
  await adapter.edit({type: 'rename', target_id: lessonId, title: 'Lesson 1 Renamed'});
  await adapter.save(classId);

  // 2. validateInstructionalTarget & resolvePatchItem guards
  const assignTarget = {accountId: 'teacher-1', classId, unitId, itemId: assignId, kind: 'assignment'};
  await assert.rejects(
    () => adapter.patchInstructionalContent({...assignTarget, accountId: 'other'}, {comments: makeComment('X', classId, assignId)}),
    err => err.code === 'READ_ONLY'
  );
  await assert.rejects(
    () => adapter.patchInstructionalContent(assignTarget, {comments: makeComment('X', classId, assignId)}, {isActive: () => false}),
    err => err.code === 'STALE_SESSION'
  );
  await assert.rejects(
    () => adapter.patchInstructionalContent({accountId: 'teacher-1', classId, unitId, itemId: newEntityId(), kind: 'lesson'}, {comments: []}),
    err => err.code === 'NOT_FOUND'
  );
  await assert.rejects(
    () => adapter.patchInstructionalContent({accountId: 'teacher-1', classId, unitId, itemId: linkedLessonId, kind: 'lesson'}, {comments: makeComment('Edit', classId, linkedLessonId)}),
    err => err.code === 'READ_ONLY'
  );

  // 3. verifyAssignmentParticipation error branches
  participationMode = 'throw';
  await assert.rejects(
    () => adapter.patchInstructionalContent(assignTarget, {comments: makeComment('Prompt 2', classId, assignId)}),
    err => err.code === 'PROTECTED_WRITE_DISABLED'
  );
  participationMode = 'empty';
  await assert.rejects(
    () => adapter.patchInstructionalContent(assignTarget, {comments: makeComment('Prompt 2', classId, assignId)}),
    err => err.code === 'PROTECTED_WRITE_DISABLED'
  );

  // 4. Deferred participation verification + media pending/failed + participation throw/empty/ok
  online = false;
  await adapter.patchInstructionalContent(
    assignTarget,
    {comments: makeComment('Deferred with local vid', classId, assignId, [{instanceId: newEntityId(), assetId: 'local:vid-1'}])},
    {deferParticipationVerification: true}
  );
  online = true;
  mediaResolverMode = 'pending';
  const rPending = await adapter.save(classId);
  assert.ok(rPending.classStates[classId]);

  mediaResolverMode = 'failed';
  const rFailed = await adapter.save(classId);
  assert.ok(rFailed.classStates[classId]);

  mediaResolverMode = 'ready';
  participationMode = 'throw';
  const rAwait1 = await adapter.save(classId);
  assert.ok(rAwait1.classStates[classId]);

  participationMode = 'empty';
  const rAwait2 = await adapter.save(classId);
  assert.ok(rAwait2.classStates[classId]);

  participationMode = 'ok';
  await adapter.save(classId);
  await adapter.patchInstructionalContent(
    assignTarget,
    {comments: makeComment('Ready to commit', classId, assignId)},
    {deferParticipationVerification: true}
  );
  const rSaved = await adapter.save(classId);
  assert.equal(rSaved.classStates[classId].dirty, false);

  // 5. Deferred verification conflict when students started before sync
  online = false;
  await adapter.patchInstructionalContent(
    assignTarget,
    {comments: makeComment('Deferred conflict', classId, assignId)},
    {deferParticipationVerification: true}
  );
  online = true;
  participationMode = 'retained';
  const rConflict = await adapter.save(classId);
  assert.equal(rConflict.classStates[classId].conflict?.code, 'ASSIGNMENT_LOCKED');
});
