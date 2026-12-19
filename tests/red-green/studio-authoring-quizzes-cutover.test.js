import test from 'node:test';
import assert from 'node:assert/strict';
import {supportsEmbeddedClassesAuthoring} from '../../web/classes-data/classes-authoring-source.js';
import {applyInstructionalPatch} from '../../web/classes-data/classes-instructional-patch.js';
import {patchLibraryEntryContent} from '../../web/classes-data/library-instructional-patch.js';
import {createClassesAdapter} from '../../web/classes-data/classes-adapter.js';
import {createClassStore, createMemoryClassStorage, teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {definitionRevision} from '../../shared/classes-data/model.js';

function fakeLocks() {
  return {
    request(_name, _options, callback) {
      return callback({name: _name});
    }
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

  const quizAssessment = {
    type: 'quiz',
    written_response_enabled: true,
    questions: [
      {
        id: 'q-1',
        timestamp_ms: 5000,
        type: 'multiple_choice',
        question: 'Which sign means hello?',
        choices: ['Wave', 'Nod'],
        correct_choice: 0
      }
    ]
  };

  // Both parent patch contracts preserve validated assignment quiz assessments without field loss.
  const assignmentItem = {id: 'assign-1', type: 'assignment', title: 'Quiz 1', publication_state: 'draft', asset_id: 'vid-1', comments: []};
  const patchedClassItem = applyInstructionalPatch(assignmentItem, {assessment: quizAssessment}, 1000);
  assert.equal(patchedClassItem.unchanged, false);
  assert.deepEqual(patchedClassItem.item.assessment, quizAssessment);

  // Lessons must reject quiz assessments.
  const lessonItem = {id: 'lesson-1', type: 'lesson', title: 'Lesson 1', publication_state: 'draft', comments: []};
  assert.throws(
    () => applyInstructionalPatch(lessonItem, {assessment: quizAssessment}, 1000),
    err => err.code === 'INVALID_REQUEST'
  );

  // Library patch contract preserves assignment assessment too.
  const libDoc = {id: 'lib-assign-1', library_type: 'assignment', title: 'Lib Quiz', asset_id: 'vid-1', comments: []};
  const patchedLib = patchLibraryEntryContent(libDoc, {assessment: quizAssessment}, {now: 1000});
  assert.deepEqual(patchedLib.assessment, quizAssessment);

  // Saved assignment protected writes require fresh participation verification and support authorized replacement.
  const baseAssignment = {
    id: 'assign-1',
    type: 'assignment',
    title: 'Quiz 1',
    publication_state: 'published',
    starts_at: null,
    ends_at: null,
    closes_at: null,
    asset_id: 'vid-1',
    description: 'Watch carefully',
    comments: []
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
    locks: fakeLocks(),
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
    () => adapter.patchInstructionalContent(target, {assessment: quizAssessment}, {
      verifyParticipation: async () => [{id: 'assign-1', retained: false, authorized: [], started: []}]
    }),
    err => err.code === 'PROTECTED_WRITE_DISABLED'
  );
  assert.equal(commits.length, 0);

  // Online with fresh participation check showing retained=false allows in-place update.
  online = true;
  const unlocked = await adapter.patchInstructionalContent(target, {assessment: quizAssessment}, {
    verifyParticipation: async () => [{id: 'assign-1', retained: false, authorized: ['s1'], started: []}]
  });
  assert.equal(unlocked.unchanged, false);
  assert.equal(unlocked.replaced, false);
  assert.deepEqual(unlocked.item.assessment, quizAssessment);
  assert.equal(commits.length, 1);

  // Participation starting between open and save (retained=true) refuses in-place edit and creates a draft replacement when authorized.
  const nextCheckpointPatch = {
    comments: [
      {
        id: 'cp-1',
        timestamp: 5,
        parent_comment_id: null,
        comment_kind: 'question',
        body: 'New checkpoint',
        question: {prompt: 'New checkpoint', choices: ['A', 'B'], correct_choice: 1},
        asset_id: null,
        status: 'published',
        created_at: 5000
      }
    ]
  };
  await assert.rejects(
    () => adapter.patchInstructionalContent(target, nextCheckpointPatch, {
      verifyParticipation: async () => [{id: 'assign-1', retained: true, authorized: ['s1'], started: ['s1']}],
      onReplacementRequired: async () => false
    }),
    err => err.code === 'ASSIGNMENT_LOCKED'
  );
  assert.equal(commits.length, 1);

  const replaced = await adapter.patchInstructionalContent(target, nextCheckpointPatch, {
    verifyParticipation: async () => [{id: 'assign-1', retained: true, authorized: ['s1'], started: ['s1']}],
    onReplacementRequired: async () => true
  });
  assert.equal(replaced.replaced, true);
  assert.equal(replaced.item.publication_state, 'draft');
  assert.equal(replaced.item.predecessor_id, 'assign-1');
  assert.equal(replaced.item.comments.length, 1);
  assert.equal(replaced.originalItem.id, 'assign-1');
  assert.equal(replaced.originalItem.comments.length, 0);
  assert.equal(replaced.originalItem.close_origin, 'manual_close');
  assert.equal(commits.length, 2);

  await adapter.close();
});
