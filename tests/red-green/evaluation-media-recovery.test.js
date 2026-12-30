import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeIndexedDB} from '../helpers/fake-indexeddb.js';
import {createBrowserMediaStore} from '../../web/browser-media-store.js';

test('Media acceptance persists studioIntent atomically on the draft attachment', async () => {
  const store = createBrowserMediaStore({indexedDB: new FakeIndexedDB(), accountId: 'teacher-1'});
  const local = await store.saveLocal({blob: new Blob(['clip'], {type: 'video/webm'}), owner: 'teacher-1'});
  const target = {accountId: 'teacher-1', kind: 'teacher-feedback', id: JSON.stringify(['assignment', 'student'])};
  const intent = {
    type: 'teacher-feedback', class_id: 'class', assignment_id: 'assignment', student_id: 'student',
    client_request_id: 'rg-intent-1', expected_teacher_revision: 3, publish: false,
    annotation: {id: 'note', status: 'draft', privateNote: 'Internal'}
  };
  await store.acceptMedia({
    mediaId: local.media.id,
    target,
    destination: {kind: 'correction', class_id: 'class', assignment_id: 'assignment', filename: 'clip.webm'},
    mutation: {
      client_request_id: 'rg-intent-1',
      attachment_token: 'tok-1',
      filename: 'clip.webm',
      studioIntent: intent
    }
  });
  const draft = await store.getDraft(target, 'teacher-1');
  assert.deepEqual(
    draft?.attachments?.['tok-1']?.studioIntent,
    intent,
    'RED-GREEN: acceptMedia preserves studioIntent on durable attachment'
  );
});
