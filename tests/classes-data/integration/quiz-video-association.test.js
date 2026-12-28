import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultAssessment,
  validateInstructionalContent,
  publicAssessment
} from '../../../shared/classes-data/instructional-content.js';
import {
  listQuizVideoCandidates,
  resolveQuizVideoSelection,
  quizSwitchBlocker,
  buildAssignmentTypeSwitchPatch,
  buildQuizAssessmentPatch
} from '../../../web/studio-question-controls.js';
import {applyInstructionalPatch} from '../../../web/classes-data/classes-instructional-patch.js';
import {applyCommand} from '../../../web/classes-data/render-model.js';
import {resolveClassesAuthoringSource} from '../../../web/classes-data/classes-authoring-source.js';
import {authoringItemInstructions} from '../../../web/studio-authoring-instructions.js';
import {createTimedMarkerPlayback} from '../../../web/studio-timed-markers.js';

function makeWorkspaceWithAssignment(assignmentOverrides = {}) {
  const assignment = {
    id: 'a-1',
    type: 'assignment',
    title: 'ASL Quiz Assignment',
    publication_state: 'draft',
    starts_at: null,
    ends_at: null,
    group_id: 'a-1',
    version: 1,
    predecessor_id: null,
    grace_days: 0,
    closes_at: null,
    close_origin: null,
    asset_id: null,
    comments: [],
    assessment: defaultAssessment('submission'),
    ...assignmentOverrides
  };
  const unit = {
    id: 'u-1',
    title: 'Unit 1',
    publication_state: 'draft',
    starts_at: null,
    ends_at: null,
    items: [assignment]
  };
  const course = {
    id: 'c-1',
    title: 'ASL 1',
    publication_state: 'draft',
    starts_at: null,
    ends_at: null,
    revision: 1,
    timezone: 'UTC',
    deadline_time: '23:59',
    tags: [],
    favorite: false,
    units: [unit]
  };
  return {
    workspace: {schema_version: 1, teacher_id: 't-1', revision: 1, classes: [course]},
    course,
    unit,
    assignment
  };
}

test('end-to-end: attachment -> quiz mode -> add question -> publish -> reopen -> playback', () => {
  const {workspace, assignment} = makeWorkspaceWithAssignment();

  // 1. Attachment saved as instruction video comment with asset_id still null (exact bug shape)
  applyInstructionalPatch(assignment, {
    comments: [
      {
        id: 'vid-comment-1',
        comment_kind: 'video',
        asset_id: 'video-123',
        body: 'Signed prompt video',
        timestamp: null,
        status: 'published',
        created_at: 1000
      }
    ]
  });
  assert.equal(assignment.asset_id, null);

  // 2. Switch to Quiz mode associates video-123 with assignment.asset_id
  const switched = buildAssignmentTypeSwitchPatch(assignment, 'quiz');
  assert.equal(switched.staged, false);
  assert.equal(switched.asset_id, 'video-123');
  assert.equal(switched.patch.asset_id, 'video-123');
  applyInstructionalPatch(assignment, switched.patch);
  assert.equal(assignment.asset_id, 'video-123');
  assert.equal(assignment.assessment.type, 'quiz');

  // 3. Add a quiz question at 12.5 seconds
  const qPatch = buildQuizAssessmentPatch(assignment, {
    written_response_enabled: false,
    questions: [{
      id: 'q-1',
      timestamp_ms: 12500,
      type: 'multiple_choice',
      question: 'Which sign was used?',
      choices: ['Hello', 'Thank you'],
      correct_choice: 0
    }]
  });
  applyInstructionalPatch(assignment, qPatch.patch);

  // 4. Publish succeeds with existing publication validation intact
  const {workspace: publishedWs} = applyCommand(workspace, {
    type: 'lifecycle',
    target_id: 'a-1',
    operation: 'publish'
  });
  const publishedCourse = publishedWs.classes[0];
  const publishedUnit = publishedCourse.units[0];
  const publishedItem = publishedUnit.items[0];
  assert.equal(publishedItem.publication_state, 'published');
  assert.equal(publishedItem.asset_id, 'video-123');
  assert.doesNotThrow(() => validateInstructionalContent(publishedItem));

  // 5. Reopen in Studio resolves the saved quiz video and instructions
  const dashboardCourse = {
    ...publishedCourse,
    units: [{...publishedUnit, content_items: [publishedItem]}]
  };
  const reopened = resolveClassesAuthoringSource({
    accountId: 't-1',
    editable: true,
    readOnly: false,
    dashboard: {classes_teaching: [dashboardCourse]},
    classStates: {'c-1': {revision: 2}}
  }, {
    accountId: 't-1',
    kind: 'assignment',
    classId: 'c-1',
    unitId: 'u-1',
    itemId: 'a-1'
  });
  assert.equal(reopened.item.asset_id, 'video-123');
  const instructions = authoringItemInstructions(reopened.item);
  assert.ok(instructions.some(row => row.asset_id === 'video-123'));
  assert.equal(publicAssessment(reopened.item.assessment).questions.length, 1);

  // 6. Playback hits the saved quiz checkpoint at 12.5s
  const listeners = new Map();
  let paused = false;
  const fakePlayer = {
    currentTime: 0,
    paused: false,
    pause() { paused = true; this.paused = true; },
    addEventListener(type, fn) { listeners.set(type, fn); }
  };
  const hits = [];
  createTimedMarkerPlayback({
    player: fakePlayer,
    markerList: null,
    getEntries: () => reopened.item.assessment.questions.map(q => ({
      id: q.id,
      start: q.timestamp_ms / 1000,
      end: q.timestamp_ms / 1000,
      note: q.question
    })),
    isActive: () => true,
    onHit: hit => { hits.push(hit.id); return true; }
  });
  fakePlayer.currentTime = 12.6;
  listeners.get('timeupdate')?.();
  assert.equal(paused, true);
  assert.deepEqual(hits, ['q-1']);
});

test('published assignment with comment-only video stages asset_id and validates on first question save', () => {
  const {assignment} = makeWorkspaceWithAssignment({
    publication_state: 'published',
    asset_id: null,
    comments: [{id: 'c-1', comment_kind: 'video', asset_id: 'video-456', body: 'Prompt video', timestamp: null}]
  });

  assert.equal(quizSwitchBlocker(assignment, 'quiz'), '');
  const staged = buildAssignmentTypeSwitchPatch(assignment, 'quiz');
  assert.equal(staged.staged, true);
  assert.equal(staged.asset_id, 'video-456');

  const qPatch = buildQuizAssessmentPatch(assignment, {
    written_response_enabled: false,
    questions: [{
      id: 'q-1',
      timestamp_ms: 5000,
      type: 'written_response',
      question: 'Summarize the clip'
    }]
  });
  applyInstructionalPatch(assignment, {
    ...qPatch.patch,
    comments: staged.comments,
    asset_id: staged.asset_id
  });
  assert.equal(assignment.asset_id, 'video-456');
  assert.doesNotThrow(() => validateInstructionalContent(assignment));
});

test('multiple instruction videos require explicit teacher selection and bind chosen asset_id', () => {
  const {assignment} = makeWorkspaceWithAssignment({
    asset_id: null,
    comments: [
      {id: 'c-1', comment_kind: 'video', asset_id: 'video-A', body: 'Intro video', timestamp: null},
      {id: 'c-2', comment_kind: 'video', asset_id: 'video-B', body: 'Quiz video', timestamp: null},
      {id: 'c-timed', comment_kind: 'video', asset_id: 'video-timed', body: 'Timed note', timestamp: 4}
    ]
  });

  // Timed video comments are excluded from quiz video candidates
  const candidates = listQuizVideoCandidates(assignment);
  assert.deepEqual(candidates.map(c => c.asset_id), ['video-A', 'video-B']);

  const selection = resolveQuizVideoSelection(assignment);
  assert.equal(selection.status, 'selection_required');
  assert.match(quizSwitchBlocker(assignment, 'quiz'), /Select which instruction video/i);
  assert.throws(() => buildAssignmentTypeSwitchPatch(assignment, 'quiz'), /Select which instruction video/i);

  // Explicit selection resolves cleanly and sets asset_id
  const chosen = buildAssignmentTypeSwitchPatch(assignment, 'quiz', {selectedVideoAssetId: 'video-B'});
  assert.equal(chosen.asset_id, 'video-B');
  assert.equal(chosen.patch.asset_id, 'video-B');

  // Invalid video selection is rejected
  assert.throws(
    () => buildAssignmentTypeSwitchPatch(assignment, 'quiz', {selectedVideoAssetId: 'video-missing'}),
    /no longer available/i
  );
});

test('pending video upload is distinguished from missing video and existing publication validation is preserved', () => {
  const {assignment} = makeWorkspaceWithAssignment({
    publication_state: 'draft',
    asset_id: null,
    comments: []
  });

  // Pending upload blocks with a clear upload-in-progress message
  const pendingSel = resolveQuizVideoSelection(assignment, {hasPendingVideo: true});
  assert.equal(pendingSel.status, 'pending');
  assert.match(quizSwitchBlocker(assignment, 'quiz', {hasPendingVideo: true}), /pending instruction video upload/i);

  // Missing video is distinct from pending upload
  const missingSel = resolveQuizVideoSelection(assignment, {hasPendingVideo: false});
  assert.equal(missingSel.status, 'missing');
  assert.match(
    quizSwitchBlocker({...assignment, publication_state: 'published'}, 'quiz', {hasPendingVideo: false}),
    /Add an instruction video/i
  );

  // Existing publication validator still rejects published quiz with asset_id === null
  const invalidPublishedQuiz = {
    ...assignment,
    publication_state: 'published',
    asset_id: null,
    assessment: {
      type: 'quiz',
      written_response_enabled: false,
      questions: [{id: 'q-1', timestamp_ms: 1000, type: 'written_response', question: 'Q?'}]
    }
  };
  assert.throws(() => validateInstructionalContent(invalidPublishedQuiz), /A published video quiz requires a video reference/);
});
