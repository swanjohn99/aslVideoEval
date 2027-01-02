import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isStudioInstruction,
  isStudentSubmission,
  showStudioCommentAuthor,
  partitionStudioDiscussion,
  orderDiscussionThreads,
  studentTimedCommentVideo,
  studioStageAuthor,
  studioCommentOptions,
  studioCommentFormatAllowed,
  studioParticipationStart,
  studioParticipationEnd,
  studioParticipationMessage,
  studioResponseButtonLabel,
  studioParticipationNextChange,
  groupPrivateLessonReviews,
  groupPublicLessonDiscussion
} from '../../web/studio-discussion-order.js';
import {legacyLibraryType} from '../../web/library-route.js';
import {mediaActivities} from '../../web/background-activity.js';
import {makeFeedback} from '../../web/core.js';
import {renderTimedMarkers, createTimedMarkerPlayback} from '../../web/studio-timed-markers.js';
import {collectStudentPrefetchAssets} from '../../web/student-media-prefetch.js';

const NOW = Date.UTC(2026, 9, 10, 12, 0, 0);
const FUTURE = NOW + 86_400_000;
const PAST = NOW - 86_400_000;

test('web/studio-discussion-order.js covers all ordering, author visibility, participation, and grouping helpers', () => {
  const inst = {id: 'c1', purpose: 'instruction', authorRole: 'teacher', createdAt: 100, content: {videos: [{instanceId: 'v1', assetId: 'a1'}]}};
  const sub = {id: 'c2', purpose: 'writtenSubmission', authorRole: 'student', authorId: 's1', authorName: 'Alice', createdAt: 200};
  const reply = {id: 'c3', purpose: 'discussion', authorRole: 'teacher', parentId: 'c2', createdAt: 300};
  const timed = {id: 'c4', purpose: 'discussion', authorRole: 'student', authorId: 's2', videoInstanceId: 'v1', createdAt: 400};
  const cycA = {id: 'ca', purpose: 'discussion', parentId: 'cb', createdAt: 10};
  const cycB = {id: 'cb', purpose: 'discussion', parentId: 'ca', createdAt: 20};

  assert.equal(isStudioInstruction(inst), true);
  assert.equal(isStudentSubmission(sub), true);
  assert.equal(showStudioCommentAuthor(null), false);
  assert.equal(showStudioCommentAuthor(inst), false);
  assert.equal(showStudioCommentAuthor(reply), true);
  assert.equal(showStudioCommentAuthor(sub, {grouped: true}), false);
  assert.equal(showStudioCommentAuthor(sub, {isAssignment: true, isTeacher: false, viewerId: 's1'}), false);
  assert.equal(showStudioCommentAuthor(sub, {isAssignment: true, isTeacher: true, viewerId: 't1'}), true);

  const part = partitionStudioDiscussion([sub, null, inst]);
  assert.equal(part.instructions.length, 1);
  assert.equal(part.discussion.length, 1);

  const ordered = orderDiscussionThreads([reply, sub, cycA, cycB]);
  assert.equal(ordered[2].id, 'c2');
  assert.equal(ordered[3].id, 'c3');

  assert.equal(studentTimedCommentVideo(timed, [inst]).id, 'c1');
  assert.equal(studentTimedCommentVideo(sub, [inst]), undefined);

  assert.equal(studioStageAuthor(sub, false), '');
  assert.equal(studioStageAuthor(inst, true), 'Teacher');
  assert.equal(studioStageAuthor(sub, true), 'Alice');
  assert.equal(studioStageAuthor({authorRole: 'student'}, true), 'Student');

  const opts = studioCommentOptions({allow_video_comments: false, allow_text_comments: true});
  assert.deepEqual(opts, {video: false, text: true});
  assert.equal(studioCommentFormatAllowed(opts, {video: true}), false);
  assert.equal(studioCommentFormatAllowed(opts, {text: true}), true);

  const futureAssign = {is_assignment: true, starts_at: FUTURE, closes_at: FUTURE + 86_400_000, schedule_timezone: 'UTC'};
  const pastLesson = {is_assignment: false, starts_at: PAST - 86_400_000, ends_at: PAST, schedule_timezone: 'Bad/Zone'};
  const openAssign = {is_assignment: true, starts_at: PAST, closes_at: FUTURE, schedule_timezone: 'UTC'};
  const pastAssign = {is_assignment: true, starts_at: PAST - 86_400_000, closes_at: PAST, schedule_timezone: 'UTC'};

  assert.equal(studioParticipationStart(futureAssign, {now: NOW}), FUTURE);
  assert.equal(studioParticipationStart(futureAssign, {isTeacher: true, now: NOW}), null);
  assert.equal(studioParticipationEnd(pastLesson, {now: NOW}), PAST);
  assert.ok(studioParticipationMessage(futureAssign, {now: NOW}).includes('Class participation starts'));
  assert.ok(studioParticipationMessage(pastLesson, {now: NOW}).includes('Lesson participation ended'));
  assert.equal(studioParticipationMessage(openAssign, {now: NOW}), '');

  assert.equal(studioResponseButtonLabel(openAssign, {isTeacher: true, now: NOW}), '+ Add comment');
  assert.ok(studioResponseButtonLabel(futureAssign, {now: NOW}).startsWith('Starts on '));
  assert.ok(studioResponseButtonLabel(pastAssign, {now: NOW}).startsWith('Ended on '));
  assert.equal(studioResponseButtonLabel(openAssign, {now: NOW}), '+ Submit assignment');
  assert.equal(studioParticipationNextChange(futureAssign, {now: NOW}), FUTURE);

  const priv = groupPrivateLessonReviews([
    null,
    {student_id: 's1', student_name: 'Alice', student_revision: 1, teacher_revision: 0, reviewed_at: null, comments: [{id: 'm1', createdAt: 100, status: 'published'}], replies: []},
    {student_id: 's1', student_name: 'Alice', student_revision: 2, teacher_revision: 1, reviewed_at: null, comments: [{id: 'm2', createdAt: 200, status: 'published'}], replies: [{id: 'r1', parentId: 'm1', createdAt: 250}]},
    {student_id: 's2', student_name: 'Bob', student_revision: 1, teacher_revision: 1, reviewed_at: 500, comments: [{id: 'm3', createdAt: 150, status: 'published'}], replies: []},
    {student_id: 's3', comments: [{id: 'm4', createdAt: 100, status: 'draft'}]}
  ]);
  assert.equal(priv.groups.length, 2);
  assert.deepEqual(priv.counts, {remaining: 1, reviewed: 1, unknown: 0});

  const pub = groupPublicLessonDiscussion({
    teacherComments: [inst],
    studentThreads: [{student_id: 's1', comments: [{id: 'm1', createdAt: 100, status: 'draft'}], replies: []}]
  });
  assert.equal(pub.groups.length, 1);
  assert.equal(pub.legacyTeacherComments.length, 1);
});

test('library-route.js, background-activity.js, core.js, studio-timed-markers.js, and student-media-prefetch.js gaps', () => {
  assert.equal(legacyLibraryType('#unit-lesson-library'), 'unit');
  assert.equal(legacyLibraryType('#assignment-library'), 'assignment');
  assert.equal(legacyLibraryType(''), null);

  const rows = mediaActivities({
    jobs: [
      {id: '1', status: 'discarded'},
      {id: '2', status: 'failed', durable: true, direction: 'upload', name: 'clip.mp4', error: 'net', updatedAt: NOW},
      {id: '3', status: 'retrying', stage: 'retry_wait', type: 'attachment', name: 'pic.png', updatedAt: NOW},
      {id: '4', status: 'synced', direction: 'download', updatedAt: NOW},
      {id: '5', status: 'synced', updatedAt: 1},
      {id: '6', status: 'queued', updatedAt: NOW},
      {id: '7', status: 'uploading', updatedAt: NOW}
    ],
    error: 'worker down'
  }, false, NOW);
  assert.equal(rows.length, 6);
  const offlineRows = mediaActivities({jobs: [{id: '8', status: 'uploading', updatedAt: NOW}]}, true, NOW);
  assert.equal(offlineRows[0].status, 'waiting');

  const fb = makeFeedback(5);
  assert.equal(fb.start, 5);
  assert.equal(fb.end, 5);

  // studio-timed-markers.js
  const makeBtn = () => {
    const classes = new Set();
    return {
      type: '', dataset: {}, textContent: '', title: '',
      classList: {add: c => classes.add(c)},
      setAttribute() {}, focus() {}, onclick: null
    };
  };
  const list = {
    children: [],
    hidden: false,
    ownerDocument: {activeElement: null, createElement: () => makeBtn()},
    replaceChildren() { this.children = []; },
    append(n) { this.children.push(n); }
  };
  renderTimedMarkers(list, [
    {id: 'a1', timestampMs: 1000, status: 'published', content: {richText: [], videos: []}},
    {id: 'a2', timestampMs: 2000, endTimestampMs: 3000, status: 'draft', content: {richText: [], videos: []}}
  ], {
    selectedId: 'a1',
    getQuizCorrectness: id => id === 'a1' ? {isCorrect: true} : {isCorrect: false}
  });
  assert.equal(list.children[0].dataset.quizCorrectness, 'correct');
  assert.equal(list.children[1].dataset.quizCorrectness, 'incorrect');

  const listeners = new Map();
  const player = {
    currentTime: 0, paused: false, duration: 10,
    addEventListener(ev, fn) { listeners.set(ev, fn); },
    removeEventListener(ev) { listeners.delete(ev); },
    pause() { this.paused = true; }
  };
  const ctrl = createTimedMarkerPlayback({player});
  ctrl.renderMarkers?.();
  listeners.get('timeupdate')?.();
  ctrl.destroy?.();
  ctrl.dispose?.();

  // student-media-prefetch.js
  const imgAtt = {type: 'attachment', id: 'attachment:00000000-0000-4000-8000-000000000001', name: 'sign.png', size: 100, created_at: 1};
  const pdfAtt = {type: 'attachment', id: 'attachment:00000000-0000-4000-8000-000000000002', name: 'doc.pdf', size: 100, created_at: 1};
  const prefetched = collectStudentPrefetchAssets({
    knownAssetIds: ['a-sub', 'a-fb', 'a-cls', 'a-unit'],
    selectedAssignmentId: 'as1',
    selectedSubmissionId: 'sub1',
    selectedUnitVideoId: 'uv1',
    submissions: [{
      id: 'sub1',
      assignment_id: 'as1',
      submitted_data: {comments: [{status: 'published', content: {videos: [{assetId: 'a-sub'}, {assetId: 'local:1'}], richText: [imgAtt, pdfAtt]}}, {status: 'draft', content: {videos: [{assetId: 'a-fb'}]}}]},
      published_feedback_data: {annotations: [{status: 'published', content: {videos: [{assetId: 'a-fb'}]}}]}
    }],
    classes: [{
      units: [{
        assignments: [
          {id: 'as1', comments: [{status: 'published', content: {videos: [{assetId: 'a-cls'}]}}]},
          {id: 'as-old', response_policy: {history_only: true}, comments: [{status: 'published', content: {videos: [{assetId: 'a-unit'}]}}]}
        ]
      }]
    }],
    unitVideos: [{id: 'uv1', comments: [{status: 'published', content: {videos: [{assetId: 'a-unit'}]}}]}]
  });
  assert.ok(prefetched.includes('a-sub'));
  assert.ok(prefetched.includes('a-fb'));
  assert.ok(prefetched.includes('a-cls'));
  assert.ok(prefetched.includes('a-unit'));
  assert.ok(prefetched.includes(imgAtt.id));
  assert.ok(!prefetched.includes(pdfAtt.id));
});
