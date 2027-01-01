import test from 'node:test';
import assert from 'node:assert/strict';
import {hasPublishedStudentFeedback, isPublishedReviewViewer, resetStudentFeedbackPanel} from '../web/student-feedback-panel.js';
import {applyPublishedReview} from '../web/lifecycle-client.js';

test('teacher tile sync keeps published status when the stored review says In progress', () => {
  const item = {id: 'review-1', status: 'Published', published: true, published_at: 1000,
    in_progress_locked: true, submission_locked: true, feedback: []};
  const remote = {published: true, publication: {status: 'published'},
    review: {status: 'In progress', feedback: [{id: 'note', note: 'Nice work'}]}};
  assert.strictEqual(applyPublishedReview(item, remote), item);
  assert.equal(item.status, 'Published');
  assert.equal(item.published, true);
  assert.equal(item.in_progress_locked, true);
  assert.equal(item.submission_locked, true);
  assert.deepEqual(item.feedback, remote.review.feedback);
  assert.equal(isPublishedReviewViewer({cloud: true, teacher: true, submission: item}), true);
});

test('student feedback panel requires a published submission with feedback', () => {
  assert.equal(hasPublishedStudentFeedback(null), false);
  assert.equal(hasPublishedStudentFeedback({published_at: 1000, published_feedback_data: {comments: [], annotations: []}}), false);
  assert.equal(hasPublishedStudentFeedback({published_at: null, published_feedback_data: {comments: [{id: 'draft'}]}}), false);
  assert.equal(hasPublishedStudentFeedback({published_at: 1000, published_feedback_data: {comments: [{id: 'note'}]}}), true);
  assert.equal(hasPublishedStudentFeedback({published_at: 1000, published_feedback_data: {annotations: [{id: 'timed'}]}}), true);
  assert.equal(hasPublishedStudentFeedback({published_at: 1000}), false);
});

test('switching to assignment details or an empty submission clears old feedback', () => {
  const classes = new Set(['with-feedback', 'other-workspace-class']);
  const panel = {hidden: false};
  const editor = {hidden: false};
  const empty = {hidden: true};
  const note = {textContent: 'Previous assignment feedback', hidden: false};
  const calls = [];
  resetStudentFeedbackPanel({
    panel,
    workspace: {classList: {remove: name => classes.delete(name)}},
    editor, empty, note,
    cancelPlayback: () => calls.push('cancel-playback'),
    clearPreview: () => calls.push('clear-clip'),
  });
  assert.deepEqual(calls, ['cancel-playback', 'clear-clip']);
  assert.equal(panel.hidden, true);
  assert.equal(editor.hidden, true);
  assert.equal(empty.hidden, false);
  assert.equal(note.hidden, true);
  assert.equal(note.textContent, '');
  assert.equal(classes.has('with-feedback'), false);
  assert.equal(classes.has('other-workspace-class'), true);
});

test('published review playback is shared by teacher and student, never drafts', () => {
  const published = {published_at: 1000, published_feedback_data: {comments: [{id: 'f1', content: {richText: [{type: 'text', text: 'Practice this sign'}]}}]}};
  const draft = {...published, published_at: null};
  const viewer = (student, teacher, submission, cloud = true) =>
    isPublishedReviewViewer({student, teacher, submission, cloud});

  assert.equal(viewer(true, false, published), true);
  assert.equal(viewer(false, true, published), true);
  assert.equal(viewer(false, true, draft), false);
  assert.equal(viewer(true, false, draft), false);
  assert.equal(viewer(false, true, null), false);
  assert.equal(viewer(false, false, published), false);
  assert.equal(viewer(false, true, published, false), false);
  assert.equal(hasPublishedStudentFeedback(published), true);
  assert.equal(hasPublishedStudentFeedback({published_at: 1000, published_feedback_data: {comments: [], annotations: []}}), false);
});
