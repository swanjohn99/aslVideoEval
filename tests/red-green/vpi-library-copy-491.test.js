import test from 'node:test';
import assert from 'node:assert/strict';
import {handleClasses} from '../../cloudflare/classes-data/routes.js';

const MSG = 'RED-GREEN: library write route must reject mismatched X-Expected-Account with 401 ACCOUNT_CHANGED';

test('Additive Library copy rejects mismatched X-Expected-Account and rewrites staged local video references', async () => {
  const origin = 'https://app.example.test';
  const req = new Request(`${origin}/api/classes-data/teacher/library/entry-1`, {
    method: 'PUT',
    headers: {
      Origin: origin,
      'Content-Type': 'application/octet-stream',
      'X-Base-Revision': '0',
      'X-Save-Id': 'save-copy-1',
      'X-Expected-Account': 'teacher-original',
      'X-Library-Type': 'class',
    },
  });
  const env = {APP_ORIGIN: origin, CLASSES_DATA_ENABLED: '1', DB: {}};
  const user = {
    id: 'teacher-switched',
    email: 'other@example.test',
    display_name: 'Other Teacher',
    studio_view: 'teaching',
    onboarding_pending: false,
  };

  const res = await handleClasses(req, env, user, '/api/classes-data/teacher/library/entry-1');
  assert.equal(res.status, 401, MSG);
  const body = await res.json();
  assert.equal(body?.error?.code, 'ACCOUNT_CHANGED', MSG);

  const pendingMod = await import('../../web/classes-data/library-pending-media.js');
  const entry = {
    id: 'entry-1',
    video: {asset_id: 'local:media-1'},
    notes: [{type: 'attachment', id: 'attachment:att-1'}],
  };
  const refs = pendingMod.collectLocalMediaRefs(entry);
  assert.deepEqual([...refs.localVideos], ['local:media-1']);
  assert.deepEqual([...refs.attachments], ['attachment:att-1']);
  const rewritten = pendingMod.rewriteLocalVideoIds(entry, new Map([['local:media-1', 'asset-server-9']]));
  assert.equal(rewritten.video.asset_id, 'asset-server-9');
});
