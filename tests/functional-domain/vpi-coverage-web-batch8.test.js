import test from 'node:test';
import assert from 'node:assert/strict';
import {probeVideo} from '../../web/cloudflare-storage.js';
import {projectStudentStudioData} from '../../web/classes-data/student-studio-projection.js';
import {resolveClassesAuthoringSource, launchClassesAuthoringSource} from '../../web/classes-data/classes-authoring-source.js';
import {newEntityId} from '../../shared/classes-data/model.js';

test('web/cloudflare-storage.js covers probeVideo', async () => {
  await assert.rejects(() => probeVideo(new Blob([new Uint8Array([0, 1, 2, 3])])));
});

test('web/classes-data/student-studio-projection.js covers canonical quizQuestion, submission, and default assessment projections', () => {
  const classId = newEntityId();
  const unitId = newEntityId();
  const a1 = newEntityId();
  const a2 = newEntityId();
  const a3 = newEntityId();
  const now = Date.UTC(2026, 9, 15);

  const projected = projectStudentStudioData([{
    id: classId,
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: now - 86_400_000 * 10,
    ends_at: now + 86_400_000 * 10,
    units: [{
      id: unitId,
      title: 'Unit 1',
      publication_state: 'published',
      starts_at: now - 86_400_000 * 5,
      ends_at: now + 86_400_000 * 5,
      items: [
        {
          id: a1,
          type: 'assignment',
          title: 'Quiz',
          publication_state: 'published',
          annotations: [{id: newEntityId(), purpose: 'quizQuestion', timestampMs: 1000, status: 'published'}]
        },
        {
          id: a2,
          type: 'assignment',
          title: 'Timed Sub',
          publication_state: 'published',
          assessment: {type: 'submission', response_mode: 'video', timed_recording: true, time_limit_seconds: 90, continuous_recording: true, max_attempts: 2}
        },
        {
          id: a3,
          type: 'assignment',
          title: 'Plain Sub',
          publication_state: 'published'
        }
      ]
    }]
  }], [], now);

  const assignments = projected.assignments;
  assert.equal(assignments[0].is_canonical_quiz, true);
  assert.equal(assignments[1].extra_time_seconds, 90);
  assert.equal(assignments[1].continuous_recording_only, true);
  assert.equal(assignments[2].response_mode, 'choice');
});

test('web/classes-data/classes-authoring-source.js covers linked missing comments and shouldMount false fallback', async () => {
  const classId = newEntityId();
  const unitId = newEntityId();
  const lessonId = newEntityId();
  const libId = newEntityId();

  const current = {
    accountId: 't1',
    editable: true,
    readOnly: false,
    dashboard: {
      classes_teaching: [{
        id: classId,
        title: 'C1',
        units: [{
          id: unitId,
          title: 'U1',
          content_items: [{
            id: lessonId,
            type: 'lesson',
            title: 'Linked',
            reuse_mode: 'link',
            library_id: libId
          }]
        }]
      }]
    },
    classStates: {
      [classId]: {dirty: false, pending: false, sending: false, conflict: false, rejected: false, revision: 1}
    }
  };

  assert.throws(
    () => resolveClassesAuthoringSource(current, {accountId: 't1', classId, unitId, itemId: lessonId, kind: 'lesson'}),
    /no longer available/
  );

  // Now with materialized comments and independent item, test shouldMount: () => false
  const editableCurrent = structuredClone(current);
  delete editableCurrent.dashboard.classes_teaching[0].units[0].content_items[0].reuse_mode;
  delete editableCurrent.dashboard.classes_teaching[0].units[0].content_items[0].library_id;
  editableCurrent.dashboard.classes_teaching[0].units[0].content_items[0].comments = [];

  let launchedUrl = null;
  await launchClassesAuthoringSource(
    {accountId: 't1', classId, unitId, itemId: lessonId, kind: 'lesson'},
    {
      current: () => editableCurrent,
      online: () => true,
      save: async () => {},
      mount: () => { throw Error('should not mount'); },
      shouldMount: () => false,
      launch: url => { launchedUrl = url; }
    }
  );
  assert.ok(launchedUrl);
});
