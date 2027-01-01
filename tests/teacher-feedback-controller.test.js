import test from 'node:test';
import assert from 'node:assert/strict';
import {createRichTextParagraph} from '../shared/classes-data/studio-records.js';
import {createTeacherFeedbackController, createReviewDraftStore, feedbackDocument, hasPublicFeedback} from '../web/teacher-feedback-controller.js';

const identity = {accountId: 'teacher', classId: 'class', assignmentId: 'assignment', studentId: 'student'};
const content = (text, videos = []) => ({richText: text ? createRichTextParagraph(text) : [], videos});
const section = {
  id: 'feedback', owner: {scope: 'class', classId: 'class', itemId: 'assignment', studentId: 'student'},
  authorId: 'teacher', authorRole: 'teacher', purpose: 'timedFeedback', videoInstanceId: 'submission',
  timestampMs: 2000, endTimestampMs: 3000, content: content('Original'), privateNote: 'Private',
  status: 'draft', createdAt: 1000, updatedAt: 1000
};
const initial = {annotations: [section]};
const receipt = payload => ({
  teacher_revision: payload.expected_teacher_revision + 1,
  teacher_feedback_data: payload.teacher_feedback,
  published_at: payload.publish ? 1700000000000 : null
});

function setup({send = async payload => receipt(payload), requestId = () => 'request-1'} = {}) {
  const values = new Map();
  const store = createReviewDraftStore({storage: {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key)
  }});
  const sent = [];
  const saved = [];
  const controller = createTeacherFeedbackController({
    store, makeRequestId: requestId,
    sendFeedback: async (scope, payload) => {
      assert.deepEqual(scope, identity);
      sent.push(payload);
      return send(payload);
    },
    onSaved: value => saved.push(value)
  });
  controller.open({...identity, canonicalFeedback: initial, teacherRevision: 1});
  return {controller, store, sent, saved};
}

function editText(controller, text) {
  controller.upsertTimedFeedback({...section, content: content(text)});
}

test('an unsent draft is durable locally and the explicit save advances the accepted feedback revision', async () => {
  const {controller, store, sent, saved} = setup();
  editText(controller, 'Completed offline');
  assert.equal(sent.length, 0);
  assert.deepEqual(store.load(identity).document.annotations[0].content, content('Completed offline'));
  assert.deepEqual(controller.snapshot().canonical.annotations[0], section);
  await controller.saveDraft();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].publish, false);
  assert.deepEqual(sent[0].teacher_feedback.annotations[0].content, content('Completed offline'));
  assert.equal(controller.snapshot().teacherRevision, 2);
  assert.equal(controller.snapshot().pendingRequest, null);
  assert.equal(saved.length, 1);
  assert.equal(store.load(identity), null);
});

test('timed metadata, clip, and private text edits and deletion stay off the server until saved', async () => {
  const {controller, sent} = setup();
  const revised = {
    ...section, timestampMs: 8000, endTimestampMs: 10000, privateNote: 'Revised private note',
    category: 'Grammar', label: 'Review', content: content('Revised', [{instanceId: 'clip', assetId: 'a'}])
  };
  controller.upsertTimedFeedback(revised);
  assert.deepEqual(controller.snapshot().canonical.annotations, [section]);
  assert.deepEqual(controller.snapshot().draft.annotations, [revised]);
  assert.equal(sent.length, 0);
  controller.deleteTimedFeedback(section.id);
  assert.deepEqual(controller.snapshot().draft.annotations, []);
  assert.equal(controller.snapshot().canSave, true);
  assert.equal(controller.snapshot().canPublish, false);
  await controller.saveDraft();
  assert.deepEqual(sent[0].teacher_feedback.annotations, []);
  assert.equal(controller.snapshot().dirty, false);
});

test('blank entries disappear and a private note is saved without enabling Publish', async () => {
  const {controller, sent} = setup();
  controller.upsertTimedFeedback({...section, content: content(''), privateNote: ''});
  assert.deepEqual(controller.snapshot().draft.annotations, []);
  await controller.saveDraft();
  assert.deepEqual(sent[0].teacher_feedback.annotations, []);
  controller.upsertTimedFeedback({...section, content: content('')});
  assert.equal(hasPublicFeedback(controller.snapshot().draft), false);
  await assert.rejects(controller.publish(), /Add public feedback before publishing/);
  assert.equal(sent.length, 1);
  await controller.saveDraft();
  assert.equal(sent[1].teacher_feedback.annotations[0].privateNote, 'Private');
  assert.equal(sent[1].publish, false);
});

test('explicit Publish submits only the selected entry and records server confirmation', async () => {
  const {controller, sent} = setup();
  controller.upsertTimedFeedback({...section, id: 'another'});
  await controller.publish({publishIds: [section.id]});
  assert.equal(sent.length, 1);
  assert.equal(sent[0].publish, true);
  assert.equal(sent[0].publish_all, false);
  assert.deepEqual(sent[0].publish_ids, [section.id]);
  assert.equal(controller.snapshot().publishedAt, 1700000000000);
});

test('a workspace update at the same revision does not acknowledge a local draft', () => {
  const {controller} = setup();
  editText(controller, 'Local draft');
  controller.onWorkspaceUpdate({teacherRevision: 1, canonicalFeedback: {annotations: [{...section, content: content('Stale')}] }});
  const state = controller.snapshot();
  assert.equal(state.dirty, true);
  assert.deepEqual(state.canonical.annotations, [section]);
  assert.deepEqual(state.draft.annotations[0].content, content('Local draft'));
});

test('a save in flight blocks editing, repeat saves and Publish until the receipt arrives', async () => {
  let finish;
  const {controller, sent} = setup({send: payload => new Promise(resolve => { finish = () => resolve(receipt(payload)); })});
  const clip = {instanceId: 'clip', assetId: 'accepted-clip'};
  controller.upsertTimedFeedback({...section, content: content('Original', [clip])});
  const pendingSave = controller.saveDraft();
  assert.equal(controller.snapshot().saving, true);
  assert.equal(controller.snapshot().canPublish, false);
  assert.throws(() => controller.deleteTimedFeedback(section.id), /until saving/);
  await assert.rejects(controller.saveDraft(), /busy/);
  await assert.rejects(controller.publish(), /busy/);
  assert.equal(sent.length, 1);
  finish();
  const saved = await pendingSave;
  assert.equal(saved.saving, false);
  assert.deepEqual(saved.canonical.annotations[0].content.videos, [clip]);
});

test('a failed save unfreezes the editor and retry reuses the persisted request ID', async () => {
  let fail = true;
  let count = 0;
  const {controller, sent, store} = setup({
    requestId: () => 'request-' + ++count,
    send: async payload => {
      if (fail) throw Error('Network lost');
      return receipt(payload);
    }
  });
  editText(controller, 'Keep this');
  await assert.rejects(controller.saveDraft(), /Network lost/);
  const offline = controller.snapshot();
  assert.equal(offline.saving, false);
  assert.deepEqual(offline.draft.annotations[0].content, content('Keep this'));
  assert.equal(store.load(identity).pendingRequest.client_request_id, 'request-1');
  fail = false;
  await controller.saveDraft();
  assert.deepEqual(sent.map(payload => payload.client_request_id), ['request-1', 'request-1']);
});

test('reopening after a failed request replays the same draft until the server acknowledges it', async () => {
  const {controller, store} = setup({send: async () => { throw Error('Network lost'); }});
  editText(controller, 'Unacknowledged draft');
  await assert.rejects(controller.saveDraft(), /Network lost/);
  const replacement = createTeacherFeedbackController({
    store, makeRequestId: () => 'wrong-new-id',
    sendFeedback: async (_scope, payload) => {
      assert.equal(payload.client_request_id, 'request-1');
      return receipt(payload);
    }
  });
  replacement.open({...identity, canonicalFeedback: initial, teacherRevision: 1});
  assert.equal(replacement.snapshot().dirty, true);
  await replacement.saveDraft();
  assert.deepEqual(replacement.snapshot().canonical.annotations[0].content, content('Unacknowledged draft'));
});

test('a newer server revision with the matching request ID clears the lost acknowledgement', async () => {
  const {controller, store} = setup({send: async () => { throw Error('Network lost'); }});
  editText(controller, 'Accepted before disconnect');
  await assert.rejects(controller.saveDraft(), /Network lost/);
  const accepted = {annotations: [{...section, content: content('Accepted before disconnect')}]};
  const reopened = controller.open({...identity, canonicalFeedback: accepted, teacherRevision: 2, lastTeacherRequestId: 'request-1'});
  assert.equal(reopened.dirty, false);
  assert.equal(reopened.conflicted, false);
  assert.equal(reopened.pendingRequest, null);
  assert.deepEqual(reopened.canonical.annotations, accepted.annotations);
  assert.equal(store.load(identity), null);
});

test('conflicts preserve the local draft and block save and Publish until explicitly resolved', async () => {
  const {controller, sent, store} = setup();
  editText(controller, 'Local');
  const remote = {annotations: [{...section, content: content('Remote')}]};
  controller.onWorkspaceUpdate({canonicalFeedback: remote, teacherRevision: 3});
  assert.equal(controller.snapshot().conflicted, true);
  assert.equal(controller.snapshot().canPublish, false);
  await assert.rejects(controller.saveDraft(), /unresolved conflict/);
  await assert.rejects(controller.publish(), /unresolved conflict/);
  assert.equal(sent.length, 0);
  assert.deepEqual(store.load(identity).document.annotations[0].content, content('Local'));
  const reloaded = controller.reloadServer({canonicalFeedback: remote, teacherRevision: 3});
  assert.equal(reloaded.dirty, false);
  assert.equal(reloaded.conflicted, false);
  assert.deepEqual(reloaded.draft.annotations, remote.annotations);
});

test('switching submissions leaves a pending draft scoped to its original student and video', () => {
  const {controller, store} = setup();
  editText(controller, 'Original student only');
  const alternate = controller.open({...identity, studentId: 'other', canonicalFeedback: {}, teacherRevision: 1});
  assert.deepEqual(alternate.draft.annotations, []);
  const [draft] = store.load(identity).document.annotations;
  assert.equal(draft.videoInstanceId, section.videoInstanceId);
  assert.deepEqual(draft.content, content('Original student only'));
});

test('feedback transport documents exclude workspace metadata and preserve the private teacher note', () => {
  const doc = feedbackDocument({
    ...initial, assignment_id: 'assignment', library: [{id: 'other'}], session: {seek: 30},
    comments: [{id: 'instruction', purpose: 'instruction'}]
  });
  assert.deepEqual(Object.keys(doc).sort(), ['annotations', 'comments', 'schemaVersion']);
  assert.deepEqual(doc.comments, []);
  assert.deepEqual(doc.annotations, [section]);
  assert.equal(doc.annotations[0].privateNote, 'Private');
});
