import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserMediaStore } from '../web/browser-media-store.js';
import { FakeIndexedDB } from './helpers/fake-indexeddb.js';

const sample = content => new Blob([content], { type: 'video/mp4' });
const make = (db, owner = 'student-a', now = () => 1000) =>
  createBrowserMediaStore({ indexedDB: db, dbName: 'media-test', accountId: owner, now });

test('blob and job commit atomically; failed write leaves neither record', async () => {
  const idb = new FakeIndexedDB(), store = make(idb);
  const job = { id: 'request-1', clientRequestId: 'request-1', destination: { kind: 'submission' }, status: 'queued' };
  const saved = await store.saveLocal({ id: 'video-1', blob: sample('first'), job });
  assert.equal(saved.job.mediaId, 'video-1');
  assert.equal((await store.readBlob('video-1')).size, 5);
  assert.equal((await make(idb).getJob('request-1')).status, 'queued');

  idb.failNextWrite = true;
  await assert.rejects(store.saveLocal({ id: 'video-2', blob: sample('second'),
    job: { ...job, id: 'request-2' } }));
  assert.equal(await store.readBlob('video-2'), null);
  assert.equal(await store.getJob('request-2'), undefined);

  await assert.rejects(store.saveLocal({ id: 'video-3', blob: sample('third'), job }));
  assert.equal(await store.readBlob('video-3'), null);
  assert.equal((await store.getJob('request-1')).mediaId, 'video-1');
});

test('reopening preserves local media and unsynced uploads across accounts', async () => {
  const idb = new FakeIndexedDB(), a = make(idb, 'a'), b = make(idb, 'b');
  await a.saveLocal({ id: 'same', blob: sample('alice'), job: { id: 'a', status: 'failed' } });
  await b.saveLocal({ id: 'same', blob: sample('bobby'), job: { id: 'b', status: 'queued' } });
  assert.equal(await (await make(idb, 'a').readBlob('same')).text(), 'alice');
  assert.equal(await (await make(idb, 'b').readBlob('same')).text(), 'bobby');
  assert.equal((await a.listJobs()).length, 1);
  assert.equal((await b.listJobs()).length, 1);
});

test('quota cleanup skips unsynced, pinned, and standalone local recordings', async () => {
  const idb = new FakeIndexedDB(), store = make(idb);
  await store.saveLocal({ id: 'unsynced', blob: sample('pending'), job: { id: 'job', status: 'queued' } });
  await store.saveLocal({ id: 'recording', blob: sample('saved'), kind: 'recording' });
  await store.saveLocal({ id: 'synced', blob: sample('removable'), job: { id: 'done', status: 'queued' } });
  await store.completeJob('done', { status: 'committed' });
  await store.addPin('synced', 'playback');
  assert.equal(await store.evictDisposableMedia(), 0);
  assert.ok(await store.readBlob('synced'));
  await store.removePin('synced', 'playback');
  assert.equal(await store.evictDisposableMedia(), 'removable'.length);
  assert.equal(await store.readBlob('synced'), null);
  assert.ok(await store.readBlob('unsynced'));
  assert.ok(await store.readBlob('recording'));
});

test('queue lease expires for a second tab and does not cross account boundaries', async () => {
  const idb = new FakeIndexedDB();
  let time = 1000;
  const a = make(idb, 'student', () => time), b = make(idb, 'student', () => time);
  assert.equal(await a.acquireQueueLease('student', 'tab-a', 100), true);
  assert.equal(await b.acquireQueueLease('student', 'tab-b', 100), false);
  assert.equal(await b.acquireQueueLease('different', 'tab-b', 100), true);
  time += 101;
  assert.equal(await b.acquireQueueLease('student', 'tab-b', 100), true);
  assert.equal(await a.releaseQueueLease('student', 'tab-a'), false);
  assert.equal(await b.releaseQueueLease('student', 'tab-b'), true);
});

test('legacy Cache Storage pending entries are imported before removal and only once', async () => {
  const idb = new FakeIndexedDB(), store = make(idb, 'student');
  const request = new Request('https://clipresponse.test/pending-submissions/assignment-1');
  const entries = new Map([[request.url, new Response(sample('legacy'), { headers: {
    'X-Filename': encodeURIComponent('student response.mp4'), 'X-Recording-Source': 'recorded',
  } })]]);
  const cache = {
    keys: async () => [...entries.keys()].map(url => new Request(url)),
    match: async req => entries.get(req.url)?.clone(),
    delete: async req => entries.delete(req.url),
  };
  const caches = { keys: async () => ['still-cloud-pending-v1-student'], open: async () => cache };
  assert.equal(await store.importLegacyPending({ cacheStorage: caches }), 1);
  assert.equal(entries.size, 0);
  assert.equal((await store.getJob('legacy-pending:assignment-1')).status, 'queued');
  assert.equal(await (await store.readBlob('pending:assignment-1')).text(), 'legacy');
  assert.equal(await store.importLegacyPending({ cacheStorage: caches }), 0);
});
