import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeIndexedDB } from './helpers/fake-indexeddb.js';
import { createBrowserMediaStore } from '../web/browser-media-store.js';
import { createUploadManager } from '../web/upload-manager.js';

const blob = new Blob(['abcdef'], { type: 'video/mp4' });
const setup = (now = () => 1000) => {
  const idb = new FakeIndexedDB();
  const store = createBrowserMediaStore({ indexedDB: idb, accountId: 'alice', dbName: 'queue-test', now });
  const calls = [];
  const transport = {
    findUploadByClientRequest: async arg => { calls.push(['find', arg.clientRequestId]); return null; },
    reserveDeferredUpload: async arg => { calls.push(['reserve', arg.clientRequestId]); return { upload_id: 'upload-' + arg.clientRequestId, part_size: 3 }; },
    uploadPart: async arg => { calls.push(['part', arg.partNumber]); return { ok: true }; },
    completeUploadBytes: async arg => { calls.push(['complete', arg.uploadId]); return { status: 'committed', asset: { id: 'asset-1' } }; },
  };
  return { store, transport, calls, idb };
};
const job = id => ({ blob, mediaId: 'media-' + id, clientRequestId: id, destination: { kind: 'submission', assignment_id: 'homework' } });

test('restart recovers queued job and uploads parts once with the same idempotency key', async () => {
  const { store, transport, calls } = setup();
  const first = createUploadManager({ store, transport, accountId: 'alice', autoStart: false });
  await first.enqueue(job('req-1'));
  const second = createUploadManager({ store, transport, accountId: 'alice', autoStart: false });
  await second.pumpQueue();
  assert.deepEqual(calls.map(item => item[0]), ['find', 'reserve', 'part', 'part', 'complete']);
  assert.equal((await store.getJob('req-1')).status, 'synced');
  assert.deepEqual(await second.awaitSynced('req-1'), { status: 'committed', asset: { id: 'asset-1' } });
  assert.equal((await second.enqueue(job('req-1'))).id, 'req-1');
  await second.pumpQueue();
  assert.equal(calls.filter(item => item[0] === 'reserve').length, 1);
});

test('retry preserves local Blob and resumes after partial upload', async () => {
  const { store, transport, calls } = setup();
  let failed = false;
  const original = transport.uploadPart;
  transport.uploadPart = async arg => {
    if (arg.partNumber === 2 && !failed) { failed = true; throw Object.assign(new Error('Offline'), { status: 503 }); }
    return original(arg);
  };
  const queue = createUploadManager({ store, transport, accountId: 'alice', autoStart: false });
  await queue.enqueue(job('retry-request'));
  await queue.pumpQueue();
  const failedJob = await store.getJob('retry-request');
  assert.equal(failedJob.status, 'failed');
  assert.equal(failedJob.nextPart, 2);
  assert.ok(await store.readBlob(failedJob.mediaId));
  await queue.retry('retry-request');
  await queue.pumpQueue();
  assert.equal((await store.getJob('retry-request')).status, 'synced');
  assert.equal(calls.filter(item => item[0] === 'part' && item[1] === 1).length, 1);
});

test('expired lease may be taken over, but another tab cannot pump while lease is live', async () => {
  let clock = 100;
  const { store, transport, calls } = setup(() => clock);
  const queue = createUploadManager({ store, transport, accountId: 'alice', autoStart: false, now: () => clock, ownerId: 'new-tab', leaseMs: 50 });
  await queue.enqueue(job('takeover'));
  await store.acquireQueueLease('alice', 'old-tab', 50);
  assert.equal(await queue.pumpQueue(), false);
  assert.equal(calls.length, 0);
  clock = 151;
  assert.equal(await queue.pumpQueue(), true);
  assert.equal((await store.getJob('takeover')).status, 'synced');
});

test('account change aborts old work without deleting it and isolates new account queue', async () => {
  const { store, transport } = setup();
  let release;
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const hold = new Promise(resolve => { release = resolve; });
  const original = transport.reserveDeferredUpload;
  transport.reserveDeferredUpload = async arg => {
    if (arg.clientRequestId === 'old') { entered(); await hold; }
    return original(arg);
  };
  const queue = createUploadManager({ store, transport, accountId: 'alice', autoStart: false });
  await queue.enqueue(job('old'));
  const oldPump = queue.pumpQueue();
  await started;
  await queue.handleAccountChange('bob');
  await queue.enqueue(job('new'));
  release();
  await oldPump;
  await queue.pumpQueue();
  assert.equal((await store.getJob('old', 'alice')).status, 'uploading');
  assert.ok(await store.readBlob('media-old', 'alice'));
  assert.equal((await store.getJob('new', 'bob')).status, 'synced');
});

test('explicit discard deletes only unpinned local data', async () => {
  const { store, transport } = setup();
  const queue = createUploadManager({ store, transport, accountId: 'alice', autoStart: false });
  await queue.enqueue(job('discard'));
  await store.addPin('media-discard', 'user-save');
  assert.equal(await queue.discard('discard'), true);
  assert.equal(await store.getJob('discard'), undefined);
  assert.ok(await store.readBlob('media-discard'));
  await store.removePin('media-discard', 'user-save');
});


test('PR1 deferred upload is committed only after byte completion and records workflow ID', async () => {
  const { store, transport, calls } = setup();
  transport.reserveDeferredUpload = async arg => {
    calls.push(['reserve', arg.clientRequestId]);
    return { workflow_id: 'workflow-1', upload_id: 'upload-1', part_size: 3 };
  };
  transport.completeUploadBytes = async () => {
    calls.push(['bytes-complete']);
    return { workflow_id: 'workflow-1', bytes_complete: true, asset_id: 'asset-1' };
  };
  transport.commitMediaWorkflow = async arg => {
    calls.push(['commit', arg.workflowId]);
    return { workflow_id: arg.workflowId, status: 'committed', asset_id: 'asset-1' };
  };
  const manager = createUploadManager({ store, transport, accountId: 'alice', autoStart: false });
  await manager.enqueue(job('workflow-request'));
  await manager.pumpQueue();
  const saved = await store.getJob('workflow-request');
  assert.equal(saved.workflowId, 'workflow-1');
  assert.equal(saved.status, 'synced');
  assert.deepEqual(calls.slice(-2), [['bytes-complete'], ['commit', 'workflow-1']]);
});

test('ready workflow reconciliation commits after a lost response without resending bytes', async () => {
  const { store, transport, calls } = setup();
  transport.findUploadByClientRequest = async () => ({
    status: 'ready', workflow_id: 'workflow-recovered', upload_id: 'already-complete',
  });
  transport.commitMediaWorkflow = async arg => {
    calls.push(['commit', arg.workflowId]);
    return { status: 'committed', asset_id: 'asset-recovered' };
  };
  const manager = createUploadManager({ store, transport, accountId: 'alice', autoStart: false });
  await manager.enqueue(job('recover-ready'));
  await manager.pumpQueue();
  assert.equal((await store.getJob('recover-ready')).status, 'synced');
  assert.deepEqual(calls, [['commit', 'workflow-recovered']]);
});

test('restored failed recording inspects retained bytes before reservation with the same identity', async () => {
  const {store,transport} = setup();
  const first=createUploadManager({store,transport,accountId:'alice',autoStart:false});
  await first.enqueue(job('metadata-recovery'));
  await store.updateJob('metadata-recovery',{status:'failed',lastError:'[object Object]',nextAttemptAt:Number.MAX_SAFE_INTEGER});
  let inspected=0;
  const reserve=transport.reserveDeferredUpload;
  transport.reserveDeferredUpload=async arg => {
    assert.equal(arg.clientRequestId,'metadata-recovery');
    assert.deepEqual(arg.metadata,{duration:2,width:320,height:240});
    return reserve(arg);
  };
  const recovered=createUploadManager({store,transport,accountId:'alice',autoStart:false,
    inspectMetadata:async bytes => {inspected++; assert.equal(bytes.size,blob.size); return {duration:2,width:320,height:240};}});
  await recovered.retry('metadata-recovery');
  await recovered.pumpQueue();
  assert.equal(inspected,1);
  assert.equal((await store.getJob('metadata-recovery')).status,'synced');
});

test('inspection failure retains the recording and does not reserve an upload', async () => {
  const {store,transport,calls}=setup();
  const queue=createUploadManager({store,transport,accountId:'alice',autoStart:false,
    inspectMetadata:async()=>{throw new Error('Could not inspect video');}});
  await queue.enqueue(job('bad-video')); await queue.pumpQueue();
  const failed=await store.getJob('bad-video');
  assert.equal(failed.lastError,'Could not inspect video');
  assert.ok(await store.readBlob(failed.mediaId));
  assert.equal(calls.filter(call=>call[0]==='reserve').length,0);
});
test('valid persisted metadata is reused without inspecting again', async () => {
  const {store,transport}=setup();
  const queue=createUploadManager({store,transport,accountId:'alice',autoStart:false,
    inspectMetadata:async()=>{throw new Error('Unexpected inspection');}});
  await queue.enqueue({...job('valid-video'),metadata:{duration:1,width:160,height:120}});
  await queue.pumpQueue(); assert.equal((await store.getJob('valid-video')).status,'synced');
});
