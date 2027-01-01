import test from 'node:test';
import assert from 'node:assert/strict';
import {supportsEmbeddedClassesAuthoring} from '../../web/classes-data/classes-authoring-source.js';
import {applyInstructionalPatch} from '../../web/classes-data/classes-instructional-patch.js';
import {patchLibraryEntryContent} from '../../web/classes-data/library-instructional-patch.js';
import {createClassesAdapter} from '../../web/classes-data/classes-adapter.js';
import {createClassStore, createMemoryClassStorage, teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {definitionRevision} from '../../shared/classes-data/model.js';
import {createRichTextParagraph} from '../../shared/classes-data/studio-records.js';

function fakeGate() {
  return {acquire: async () => true, release() {}, snapshot: () => ({active: true})};
}

function instructionVideoComment(owner, {id = 'inst-video-1', instanceId = 'vid-inst-1', assetId = 'vid-1', now = 1000} = {}) {
  return {
    id,
    owner,
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'instruction',
    status: 'published',
    content: {richText: [], videos: [{instanceId, assetId}]},
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: now,
    updatedAt: now
  };
}

function quizQuestionAnnotation(owner, {
  id = 'qa-1',
  videoInstanceId = 'vid-inst-1',
  timestampMs = 5000,
  prompt = 'Which sign means hello?',
  options = [{id: 'opt-1', text: 'Wave'}, {id: 'opt-2', text: 'Nod'}],
  correctOptionId = 'opt-1',
  now = 1000
} = {}) {
  return {
    id,
    owner,
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'quizQuestion',
    videoInstanceId,
    timestampMs,
    content: {richText: createRichTextParagraph(prompt), videos: []},
    status: 'published',
    question: {format: 'multiple_choice', options, correctOptionId},
    createdAt: now,
    updatedAt: now
  };
}

function makeCourse(assignment) {
  return {
    id: 'class-1',
    title: 'ASL 101',
    timezone: 'UTC',
    deadline_time: '23:59',
    publication_state: 'published',
    starts_at: null,
    ends_at: null,
    revision: 1,
    units: [
      {
        id: 'unit-1',
        title: 'Unit 1',
        publication_state: 'published',
        starts_at: null,
        ends_at: null,
        items: [assignment]
      }
    ]
  };
}

test('Embedded Classes Authoring enables assignments, preserves quiz assessments in both patch contracts, and enforces fresh participation checks and authorized replacement', async () => {
  assert.equal(
    supportsEmbeddedClassesAuthoring({kind: 'assignment'}),
    true,
    'RED-GREEN: supportsEmbeddedClassesAuthoring must enable embedded Classes authoring for assignments'
  );
  assert.equal(supportsEmbeddedClassesAuthoring({kind: 'lesson'}), true);
  assert.equal(supportsEmbeddedClassesAuthoring({kind: 'unit'}), false);

  const classOwner = {scope: 'class', classId: 'class-1', itemId: 'assign-1'};
  const libOwner = {scope: 'library', libraryType: 'assignment', entryId: 'lib-assign-1'};
  const classVideo = instructionVideoComment(classOwner);
  const libVideo = instructionVideoComment(libOwner, {id: 'lib-inst-video-1', instanceId: 'lib-vid-inst-1'});
  const classQuizAnnotation = quizQuestionAnnotation(classOwner);
  const libQuizAnnotation = quizQuestionAnnotation(libOwner, {id: 'lib-qa-1', videoInstanceId: 'lib-vid-inst-1'});

  // Both parent patch contracts preserve validated assignment quiz mode and annotations without field loss.
  const assignmentItem = {id: 'assign-1', type: 'assignment', title: 'Quiz 1', publication_state: 'draft', comments: [classVideo], annotations: []};
  const patchedClassItem = applyInstructionalPatch(assignmentItem, {quiz_mode: true, annotations: [classQuizAnnotation]}, 1000);
  assert.equal(patchedClassItem.unchanged, false);
  assert.equal(patchedClassItem.item.quiz_mode, true);
  assert.deepEqual(patchedClassItem.item.annotations, [classQuizAnnotation]);

  // Lessons must reject quiz mode.
  const lessonItem = {id: 'lesson-1', type: 'lesson', title: 'Lesson 1', publication_state: 'draft', comments: []};
  assert.throws(
    () => applyInstructionalPatch(lessonItem, {quiz_mode: true}, 1000),
    err => err.code === 'INVALID_REQUEST'
  );

  // Library patch contract preserves assignment quiz mode and annotations too.
  const libDoc = {id: 'lib-assign-1', library_type: 'assignment', title: 'Lib Quiz', comments: [libVideo], annotations: []};
  const patchedLib = patchLibraryEntryContent(libDoc, {quiz_mode: true, annotations: [libQuizAnnotation]}, {now: 1000});
  assert.equal(patchedLib.quiz_mode, true);
  assert.deepEqual(patchedLib.annotations, [libQuizAnnotation]);

  // Saved assignment protected writes require fresh participation verification and support authorized replacement.
  const baseAssignment = {
    id: 'assign-1',
    type: 'assignment',
    title: 'Quiz 1',
    publication_state: 'published',
    starts_at: null,
    ends_at: null,
    closes_at: null,
    comments: [classVideo],
    annotations: []
  };
  baseAssignment.definition_revision = await definitionRevision(baseAssignment);
  let serverCourse = makeCourse(baseAssignment);
  let serverRevision = 1;
  let online = false;
  const commits = [];

  const storage = createMemoryClassStorage();
  const namespace = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const store = createClassStore(namespace, {storage});
  online = true;

  const adapter = createClassesAdapter({
    store,
    namespace,
    gate: fakeGate(),
    online: () => online,
    autosave: true,
    now: () => 5000,
    prepareSave: async rec => ({
      class_id: rec.class_id,
      base_revision: rec.revision,
      save_id: 'save-' + commits.length,
      action: 'save',
      active: 1,
      teacher_bytes: new Uint8Array([1]),
      student_bytes: null
    }),
    transport: {
      readRevisions: async () => [{class_id: 'class-1', revision: serverRevision, active: 1, student_revision: 0}],
      readClass: async () => ({class_id: 'class-1', revision: serverRevision, active: 1, student_revision: 0, course: structuredClone(serverCourse)}),
      commitClass: async payload => {
        commits.push(payload);
        serverRevision += 1;
        return {revision: serverRevision, active: 1, student_revision: 0, accepted_at: 5000};
      }
    }
  });

  await adapter.load();
  online = false;
  const target = {accountId: 'teacher-1', classId: 'class-1', unitId: 'unit-1', itemId: 'assign-1', kind: 'assignment'};

  // Offline / unavailable participation check must leave protected content unchanged.
  await assert.rejects(
    () => adapter.patchInstructionalContent(target, {quiz_mode: true, annotations: [classQuizAnnotation]}, {
      verifyParticipation: async () => [{id: 'assign-1', retained: false, authorized: [], started: []}]
    }),
    err => err.code === 'PROTECTED_WRITE_DISABLED'
  );
  assert.equal(commits.length, 0);

  // Online with fresh participation check showing retained=false allows in-place update.
  online = true;
  const unlocked = await adapter.patchInstructionalContent(target, {quiz_mode: true, annotations: [classQuizAnnotation]}, {
    verifyParticipation: async () => [{id: 'assign-1', retained: false, authorized: ['s1'], started: []}]
  });
  assert.equal(unlocked.unchanged, false);
  assert.equal(unlocked.replaced, false);
  assert.equal(unlocked.item.quiz_mode, true);
  assert.deepEqual(unlocked.item.annotations, [classQuizAnnotation]);
  assert.equal(commits.length, 1);

  // Participation starting between open and save (retained=true) refuses in-place edit and creates a draft replacement when authorized.
  const nextCheckpointAnnotation = quizQuestionAnnotation(classOwner, {
    id: 'cp-1',
    timestampMs: 5000,
    prompt: 'New checkpoint',
    options: [{id: 'opt-a', text: 'A'}, {id: 'opt-b', text: 'B'}],
    correctOptionId: 'opt-b',
    now: 5000
  });
  const nextCheckpointPatch = {annotations: [classQuizAnnotation, nextCheckpointAnnotation]};
  await assert.rejects(
    () => adapter.patchInstructionalContent(target, nextCheckpointPatch, {
      verifyParticipation: async () => [{id: 'assign-1', retained: true, authorized: ['s1'], started: ['s1']}],
      onReplacementRequired: async () => false
    }),
    err => err.code === 'ASSIGNMENT_LOCKED'
  );
  assert.equal(commits.length, 1);

  const replaced = await adapter.patchInstructionalContent(target, nextCheckpointPatch, {
    verifyParticipation: async () => [{id: 'assign-1', retained: true, authorized: ['s1', 's2'], started: ['s1']}],
    onReplacementRequired: async () => true
  });
  assert.equal(replaced.replaced, true);
  assert.equal(replaced.item.publication_state, 'draft');
  assert.equal(replaced.item.predecessor_id, 'assign-1');
  assert.equal(replaced.item.annotations.length, 2);
  assert.equal(replaced.originalItem.id, 'assign-1');
  assert.equal(replaced.originalItem.annotations.length, 1);
  assert.equal(replaced.originalItem.publication_state, 'published');
  assert.equal(replaced.splitSummary?.originalCount, 1);
  assert.equal(replaced.splitSummary?.draftCount, 1);
  assert.equal(commits.length, 2);

  await adapter.close();
});
