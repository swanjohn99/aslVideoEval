import test from 'node:test';
import assert from 'node:assert/strict';
import {
  composerDraftKey,
  saveComposerDraft,
  loadComposerDraft,
  clearComposerDraft,
  hasUnsavedComposerDraft,
  isPromptEditorDirty
} from '../web/studio-draft-state.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key)
  };
}

test('composer drafts persist text, video metadata, and replyTarget locally and clear when empty', () => {
  const store = memoryStorage();
  const key = composerDraftKey('teacher-1', 'assignment:a-1');
  assert.equal(key, 'clipresponse:studio-composer-draft:teacher-1:assignment:a-1');

  const draft = {
    body: 'Nice signing clarity at 0:12',
    timestamp: 12.5,
    captured: true,
    commentId: 'c-1',
    localId: 'local-vid-1',
    jobId: 'job-1',
    file: {name: 'feedback.webm'}
  };
  const replyTarget = {student_id: 'stu-1', comment_id: 'sc-1', author_name: 'Alice'};

  assert.equal(hasUnsavedComposerDraft(draft), true);
  saveComposerDraft(store, 'teacher-1', 'assignment:a-1', draft, replyTarget);

  const loaded = loadComposerDraft(store, 'teacher-1', 'assignment:a-1');
  assert.deepEqual(loaded, {
    body: 'Nice signing clarity at 0:12',
    timestamp: 12.5,
    captured: true,
    commentId: 'c-1',
    localId: 'local-vid-1',
    jobId: 'job-1',
    assetId: null,
    fileName: 'feedback.webm',
    replyTarget
  });

  // Saving an empty draft with no replyTarget removes the persisted record.
  saveComposerDraft(store, 'teacher-1', 'assignment:a-1', {body: '   '}, null);
  assert.equal(loadComposerDraft(store, 'teacher-1', 'assignment:a-1'), null);
  assert.equal(hasUnsavedComposerDraft({body: '   '}), false);

  saveComposerDraft(store, 'teacher-1', 'assignment:a-1', {body: 'Draft'}, null);
  clearComposerDraft(store, 'teacher-1', 'assignment:a-1');
  assert.equal(loadComposerDraft(store, 'teacher-1', 'assignment:a-1'), null);
});

test('isPromptEditorDirty detects unsaved title, body, or prompt video changes', () => {
  const baseline = {title: 'Week 1', body: 'Sign hello', assetId: 'asset-1'};
  assert.equal(isPromptEditorDirty(baseline, {title: 'Week 1', body: 'Sign hello', assetId: 'asset-1'}), false);
  assert.equal(isPromptEditorDirty(baseline, {title: ' Week 1 ', body: 'Sign hello', assetId: 'asset-1'}), false);
  assert.equal(isPromptEditorDirty(baseline, {title: 'Week 2', body: 'Sign hello', assetId: 'asset-1'}), true);
  assert.equal(isPromptEditorDirty(baseline, {title: 'Week 1', body: 'Sign goodbye', assetId: 'asset-1'}), true);
  assert.equal(isPromptEditorDirty(baseline, {title: 'Week 1', body: 'Sign hello', assetId: 'asset-2'}), true);
  assert.equal(isPromptEditorDirty(baseline, {title: 'Week 1', body: 'Sign hello', assetId: null}), true);
  assert.equal(isPromptEditorDirty(null, baseline), false);
});
