import test from 'node:test';
import assert from 'node:assert/strict';
import {hasPublishedStudentFeedback, isPublishedReviewViewer, resetStudentFeedbackPanel} from '../web/student-feedback-panel.js';

test('student feedback panel requires a published submission with feedback', () => {
  assert.equal(hasPublishedStudentFeedback(null), false);
  assert.equal(hasPublishedStudentFeedback({published: true, feedback: []}), false);
  assert.equal(hasPublishedStudentFeedback({published: false, feedback: [{id: 'draft'}]}), false);
  assert.equal(hasPublishedStudentFeedback({published: true, feedback: [{id: 'note'}]}), true);
  assert.equal(hasPublishedStudentFeedback({published: true}), false);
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
  const published = {published: true, feedback: [{id: 'f1', start: 5, note: 'Practice this sign'}]};
  const draft = {...published, published: false};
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
  assert.equal(hasPublishedStudentFeedback({published: true, feedback: []}), false);
});
