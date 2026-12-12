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

test('stopping a document releases its lease before a stalled network request finishes',async()=>{
  const {store,transport}=setup();let entered,release;
  const started=new Promise(resolve=>{entered=resolve;}),hold=new Promise(resolve=>{release=resolve;});
  transport.reserveDeferredUpload=async()=>{entered();await hold;return {upload_id:'stalled',part_size:3};};
  const queue=createUploadManager({store,transport,accountId:'alice',ownerId:'closing-tab',autoStart:false});
  await queue.enqueue(job('closing'));
  const pump=queue.pumpQueue();await started;
  await queue.stop();
  const lease=await store.claimQueueLease('alice','replacement-tab',30000);
  assert.ok(lease,'replacement tab should not wait for the old network request or lease expiry');
  release();await pump;
  assert.equal(await store.renewQueueLease('alice',lease.holder,lease.token,30000),true,
    'old finally must not release the replacement lease');
});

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
  transport.findUploadByClientRequest = async arg => {
    calls.push(['find', arg.clientRequestId]);
    return failed ? { upload_id: 'upload-' + arg.clientRequestId, part_size: 3,
      uploaded_parts: [{ part_number: 1, size: 3 }] } : null;
  };
  transport.uploadPart = async arg => {
    if (arg.partNumber === 2 && !failed) { failed = true; throw Object.assign(new Error('Offline'), { status: 503 }); }
    return original(arg);
  };
  const queue = createUploadManager({ store, transport, accountId: 'alice', autoStart: false });
  await queue.enqueue(job('retry-request'));
  await queue.pumpQueue();
  const failedJob = await store.getJob('retry-request');
  assert.equal(failedJob.status, 'failed');
  assert.deepEqual(failedJob.acknowledgedParts.map(part => part.number), [1]);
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
  assert.equal((await store.getJob('old', 'alice')).stage, 'workflow_registering');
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


test('Done/Submit registration hashes persistently but sends zero bytes', async () => {
  const { store, transport } = setup();
  let begun = 0, sent = 0;
  transport.beginMediaWorkflow = async args => {
    begun++;
    assert.equal(args.manifest.parts.length, 2);
    assert.ok(args.manifest.parts.every(part => /^[a-f0-9]{64}$/.test(part.sha256)));
    return { workflow_id: 'wf-done' };
  };
  transport.uploadPart = async () => { sent++; };
  const queue = createUploadManager({ store, transport, accountId: 'alice',
    autoStart: false, partSize: 3 });
  await queue.enqueue({ ...job('done'), attemptMetadata: { attemptId: 'attempt-3' },
    recordingSource: 'camera', submitIntent: { requested: true } });
  const result = await queue.ensureWorkflow('done');
  assert.equal(result.workflowId, 'wf-done');
  assert.equal(result.stage, 'workflow_registered');
  assert.equal(result.attemptMetadata.attemptId, 'attempt-3');
  assert.equal(result.recordingSource, 'camera');
  assert.equal(result.submitIntent.requested, true);
  assert.equal(begun, 1);
  assert.equal(sent, 0);
  assert.ok((await store.getMedia(result.mediaId)).pins.some(pin => pin.startsWith('final-submission:')));
});

test('a gap in verified part acknowledgements uploads only the missing middle part', async () => {
  const { store, transport, calls } = setup();
  transport.beginMediaWorkflow = async () => ({ workflow_id: 'wf-gap' });
  transport.findUploadByClientRequest = async () => ({
    workflow_id: 'wf-gap', upload_id: 'session-gap', part_size: 2,
    verified_parts: [{ part_number: 1, size: 2 }, { part_number: 3, size: 2 }],
  });
  transport.completeUploadBytes = async () => ({ status: 'committed' });
  const queue = createUploadManager({ store, transport, accountId: 'alice',
    autoStart: false, partSize: 2 });
  await queue.enqueue(job('gap'));
  await queue.ensureWorkflow('gap');
  await queue.pumpQueue();
  assert.deepEqual(calls.filter(call => call[0] === 'part').map(call => call[1]), [2]);
  assert.equal((await store.getJob('gap')).stage, 'media_committed');
});

test('asset ID alone never marks local media as durably committed', async () => {
  const { store, transport } = setup();
  transport.completeUploadBytes = async () => ({ asset_id: 'asset-123' });
  const queue = createUploadManager({ store, transport, accountId: 'alice',
    autoStart: false, random: () => 0.5 });
  await queue.enqueue(job('bare-asset'));
  await queue.pumpQueue();
  const result = await store.getJob('bare-asset');
  assert.equal(result.stage, 'retry_wait');
  assert.notEqual(result.status, 'synced');
  assert.ok(await store.readBlob(result.mediaId));
});

test('sign-in errors pause, while workflow-busy and Retry-After retry', async () => {
  let now = 1000;
  const { store, transport } = setup(() => now);
  transport.reserveDeferredUpload = async () => {
    throw Object.assign(new Error('Please sign in'), { status: 401 });
  };
  const queue = createUploadManager({ store, transport, accountId: 'alice',
    now: () => now, random: () => 0.5, autoStart: false });
  await queue.enqueue(job('auth'));
  await queue.pumpQueue();
  assert.equal((await store.getJob('auth')).stage, 'authentication_required');

  await queue.enqueue(job('busy'));
  transport.reserveDeferredUpload = async () => {
    throw Object.assign(new Error('busy'), {
      status: 409, code: 'WORKFLOW_BUSY', retryAfter: '7',
    });
  };
  await queue.pumpQueue();
  const waiting = await store.getJob('busy');
  assert.equal(waiting.stage, 'retry_wait');
  assert.equal(waiting.nextAttemptAt, 8000);
});

test('expired sessions renew under the original request with acknowledged parts reset', async () => {
  const { store, transport, calls } = setup();
  let ticket = 0, expired = false;
  transport.reserveDeferredUpload = async args => {
    calls.push(['reserve', args.clientRequestId]);
    ticket++;
    return { workflow_id: 'same-workflow', upload_id: 'session-' + ticket, part_size: 3 };
  };
  transport.uploadPart = async args => {
    calls.push(['part', args.uploadId, args.partNumber]);
    if (!expired) {
      expired = true;
      throw Object.assign(new Error('Expired'), { status: 409, code: 'UPLOAD_EXPIRED' });
    }
    return { verified: true };
  };
  transport.completeUploadBytes = async () => ({ status: 'committed' });
  const queue = createUploadManager({ store, transport, accountId: 'alice', autoStart: false });
  await queue.enqueue(job('expiry'));
  await queue.pumpQueue();
  const renewed = await store.getJob('expiry');
  assert.equal(renewed.status, 'queued');
  assert.equal(renewed.uploadId, null);
  assert.equal(renewed.workflowId, 'same-workflow');
  await queue.pumpQueue();
  assert.equal((await store.getJob('expiry')).stage, 'media_committed');
  assert.deepEqual(calls.filter(x => x[0] === 'reserve').map(x => x[1]), ['expiry', 'expiry']);
  assert.equal((await store.getJob('expiry')).attemptMetadata, null);
});

test('completion conflict renews a resumed v2 upload under the original request', async () => {
  const clock = fakeClock();
  const { store, transport, calls } = setup(clock.now);
  const requestId = 'recover-invalid-part';
  const workflowId = 'recover-workflow';
  const workflowGeneration = 3;
  transport.beginMediaWorkflow = async args => {
    calls.push(['register', args.clientRequestId]);
    return { workflow_id: workflowId, workflow_generation: workflowGeneration };
  };
  transport.reserveDeferredUpload = async args => {
    calls.push(['reserve', args.clientRequestId, args.workflowId]);
    return { workflow_id: workflowId, upload_id: 'fresh-session', part_size: 10485760 };
  };
  transport.uploadPart = async args => {
    calls.push(['part', args.uploadId, args.partNumber, args.clientRequestId, args.workflowId]);
    assert.equal(await args.blob.text(), await blob.text());
    return { etag: 'fresh-etag' };
  };
  transport.completeUploadBytes = async args => {
    calls.push(['complete', args.uploadId]);
    if (args.uploadId === 'stale-session') {
      throw Object.assign(new Error('Upload session changed.'), { status: 409, code: 'UPLOAD_EXPIRED' });
    }
    return { status: 'committed', asset_id: 'recovered-asset',
      workflow_id: workflowId, workflow_generation: workflowGeneration };
  };
  const queue = createUploadManager({ store, transport, accountId: 'alice',
    protocolVersion: 2, autoStart: false, now: clock.now, timers: clock.timers });
  try {
    await queue.enqueue(job(requestId));
    const registered = await queue.ensureWorkflow(requestId);
    // Even a stale lookup on the retry must not restore invalidated receipts.
    transport.findUploadByClientRequest = async () => ({
      workflow_id: workflowId, workflow_generation: workflowGeneration,
      upload_id: 'stale-session', status: 'uploading', part_size: registered.manifest.part_size,
      verified_parts: [{ part_number: 1, size: blob.size, etag: 'old-etag',
        sha256: registered.manifest.sha256_parts[0] }],
    });

    queue.start();
    await waitFor(() => clock.timerCount() === 1);
    const queued = await store.getJob(requestId);
    assert.equal(queued.uploadId, null);
    assert.equal(queued.renewUpload, true);
    assert.deepEqual(queued.acknowledgedParts, []);
    assert.equal(queued.bytesSent, 0);
    assert.deepEqual(calls, [['register', requestId], ['complete', 'stale-session']]);

    clock.advance(0);
    await waitFor(async () => (await store.getJob(requestId)).status === 'synced');
    const recovered = await store.getJob(requestId);
    assert.equal(recovered.clientRequestId, requestId);
    assert.equal(recovered.workflowId, workflowId);
    assert.equal(recovered.workflowGeneration, workflowGeneration);
    assert.equal(recovered.manifest,null);
    assert.deepEqual(recovered.acknowledgedParts,[]);
    assert.equal(recovered.digest,(await store.getMedia(registered.mediaId)).digest);
    assert.deepEqual(calls.slice(2), [
      ['reserve', requestId, workflowId],
      ['part', 'fresh-session', 1, requestId, workflowId],
      ['complete', 'fresh-session'],
    ]);
    assert.equal((await store.listJobs()).length, 1);
    assert.equal((await store.getAssetAlias('recovered-asset')).mediaId, registered.mediaId);
  } finally { await queue.stop(); }
});

test('new jobs enqueued during a controlled upload are rescanned in the same pump', async () => {
  const { store, transport, calls } = setup();
  let unblock, entered;
  const begun = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { unblock = resolve; });
  const upload = transport.uploadPart;
  transport.uploadPart = async args => {
    if (args.clientRequestId === 'first' && args.partNumber === 1) {
      entered(); await held;
    }
    return upload(args);
  };
  const queue = createUploadManager({ store, transport, accountId: 'alice', autoStart: false });
  await queue.enqueue(job('first'));
  const pump = queue.pumpQueue();
  await begun;
  await queue.enqueue(job('second'));
  unblock();
  await pump;
  assert.equal((await store.getJob('first')).stage, 'media_committed');
  assert.equal((await store.getJob('second')).stage, 'media_committed');
  assert.equal(calls.filter(c => c[0] === 'reserve').length, 2);
});

test('lease takeover fences a late part acknowledgement from the former owner', async () => {
  let now = 1000;
  const { store, transport } = setup(() => now);
  let unblock, entered;
  const begun = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { unblock = resolve; });
  transport.uploadPart = async () => { entered(); await held; return { verified: true }; };
  const first = createUploadManager({ store, transport, accountId: 'alice',
    now: () => now, leaseMs: 30, renewalMs: 10_000, ownerId: 'tab-1', autoStart: false });
  await first.enqueue(job('takeover-fenced'));
  const pending = first.pumpQueue();
  await begun;
  now = 1031;
  const lease = await store.claimQueueLease('alice', 'tab-2', 30);
  assert.ok(lease?.token);
  unblock();
  await pending;
  assert.equal((await store.getJob('takeover-fenced')).status, 'uploading');
  assert.deepEqual((await store.getJob('takeover-fenced')).acknowledgedParts, []);
  await store.releaseQueueLease('alice', 'tab-2', lease.token);
});

test('permanent content errors keep media and disable automatic retry', async () => {
  const { store, transport } = setup();
  transport.reserveDeferredUpload = async () => {
    throw Object.assign(new Error('Wrong digest'), { status: 409, code: 'CONTENT_MISMATCH' });
  };
  const queue = createUploadManager({ store, transport, accountId: 'alice', autoStart: false });
  await queue.enqueue(job('wrong-bytes'));
  await queue.pumpQueue();
  const saved = await store.getJob('wrong-bytes');
  assert.equal(saved.stage, 'terminal_failure');
  assert.ok(await store.readBlob(saved.mediaId));
  assert.equal(saved.nextAttemptAt, Number.MAX_SAFE_INTEGER);
});



function fakeClock(initial = 1000) {
  let time = initial, serial = 0;
  const pending = new Map();
  const create = (fn, delay, repeat = 0) => {
    const id = ++serial;
    pending.set(id, { fn, at: time + delay, repeat });
    return id;
  };
  const timers = {
    setTimeout: (fn, delay) => create(fn, delay),
    clearTimeout: id => pending.delete(id),
    setInterval: (fn, delay) => create(fn, delay, delay),
    clearInterval: id => pending.delete(id),
  };
  return {
    now: () => time, timers,
    advance(ms) {
      time += ms;
      for (const [id, task] of [...pending]) {
        if (task.at > time) continue;
        if (task.repeat) task.at = time + task.repeat;
        else pending.delete(id);
        task.fn();
      }
    },
    timerCount: () => [...pending.values()].filter(t => !t.repeat).length,
  };
}
async function waitFor(predicate, message = 'Condition was not reached') {
  for (let i = 0; i < 100; i++) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error(message);
}

test('fake-clock backoff wakes once at 2s then 4s; offline pauses retry timers', async () => {
  const clock = fakeClock();
  const { store, transport } = setup(clock.now);
  let attempts = 0;
  transport.reserveDeferredUpload = async () => {
    attempts++;
    if (attempts <= 2) throw Object.assign(new Error('temporary'), { status: 503 });
    return { upload_id: 'recovered', part_size: 6 };
  };
  const listeners = new Map();
  const environment = {
    navigator: { onLine: true },
    addEventListener: (event, fn) => listeners.set(event, fn),
    removeEventListener: event => listeners.delete(event),
  };
  const queue = createUploadManager({ store, transport, accountId: 'alice',
    now: clock.now, timers: clock.timers, random: () => 0.5, environment });
  try {
    await queue.enqueue(job('clock'));
    await waitFor(async () => (await store.getJob('clock'))?.stage === 'retry_wait');
    assert.equal((await store.getJob('clock')).nextAttemptAt, clock.now() + 2000);
    await waitFor(() => clock.timerCount() === 1, 'First retry timer was not scheduled');
    environment.navigator.onLine = false;
    listeners.get('offline')();
    assert.equal(clock.timerCount(), 0);
    clock.advance(10000);
    assert.equal(attempts, 1);
    environment.navigator.onLine = true;
    listeners.get('online')();
    await waitFor(async () => (await store.getJob('clock'))?.attempts === 2);
    assert.equal((await store.getJob('clock')).nextAttemptAt, clock.now() + 4000);
    await waitFor(() => clock.timerCount() === 1, 'Second retry timer was not scheduled');
    clock.advance(4000);
    await waitFor(async () => (await store.getJob('clock'))?.stage === 'media_committed');
    assert.equal(attempts, 3);
    assert.equal(clock.timerCount(), 0);
  } finally { queue.stop(); }
});

test('progress-aware wait survives a healthy upload longer than two minutes', async () => {
  const clock = fakeClock();
  const { store, transport } = setup(clock.now);
  let progress, finish;
  const uploaded = new Promise(resolve => { finish = resolve; });
  transport.uploadPart = async args => {
    progress = args.onProgress;
    await uploaded;
    return { verified: true };
  };
  const queue = createUploadManager({ store, transport, accountId: 'alice',
    autoStart: false, now: clock.now, timers: clock.timers,
    leaseMs: 1_000_000, renewalMs: 1_000_000 });
  try {
    await queue.enqueue(job('long'));
    const pump = queue.pumpQueue();
    await waitFor(() => !!progress);
    const waiting = queue.awaitSynced('long', { timeoutMs: 120000, pollMs: 1000 });
    let rejected = false;
    void waiting.catch(() => { rejected = true; });
    for (let i = 1; i <= 3; i++) {
      progress(i, 6);
      clock.advance(90000);
      await new Promise(resolve => setTimeout(resolve, 5));
      assert.equal(rejected, false, 'healthy transfer must not time out');
    }
    progress(6, 6);
    finish();
    await pump;
    clock.advance(1000);
    assert.equal((await waiting).status, 'committed');
  } finally { queue.stop(); }
});

test('v2 atomic acceptance persists the scheduler protocol before reload',async()=>{
  const {store,transport}=setup();
  await store.saveLocal({id:'v2-recording',blob,kind:'recording'});
  const scheduler=createUploadManager({store,transport,accountId:'alice',protocolVersion:2,autoStart:false});
  try {
    await scheduler.acceptMedia({mediaId:'v2-recording',target:{kind:'review',id:'v2-review'},
      destination:{kind:'feedback',feedback_id:'v2-review'},
      mutation:{client_request_id:'v2-accept',filename:'feedback.mp4'}});
    assert.equal((await store.getJob('v2-accept')).protocolVersion,2);
  } finally {scheduler.stop();}
});

test('local-first acceptance reuses persisted Blob and starts the scheduler only after acceptance',async()=>{
  const {store,transport,calls}=setup();
  await store.saveLocal({id:'recording',blob,kind:'recording'});
  const scheduler=createUploadManager({store,transport,accountId:'alice',autoStart:false});
  assert.equal((await store.listJobs()).length,0);
  const args={mediaId:'recording',target:{kind:'review',id:'feedback-1'},
    destination:{kind:'feedback',feedback_id:'feedback-1'},
    mutation:{client_request_id:'accept-1',filename:'feedback.mp4',
      metadata:{duration:2,width:320,height:240}}};
  const receipt=await scheduler.acceptMedia(args);
  assert.equal(receipt.jobId,'accept-1');
  assert.equal((await store.getJob('accept-1')).status,'queued');
  assert.equal(calls.length,0);
  await scheduler.pumpQueue();
  assert.equal((await store.getJob('accept-1')).status,'synced');
  assert.equal(await (await store.readBlob('recording')).text(),'abcdef');
  assert.ok((await store.getMedia('recording')).pins.some(x=>x.startsWith('attachment:')));
  scheduler.stop();
});

test('opt-in protocol v2 freezes a canonical 10 MiB manifest and registers generation before bytes',async()=>{
  const {store,transport}=setup();
  let registration=null,parts=0;
  transport.beginMediaWorkflow=async args=>{
    registration=args;
    assert.equal(args.protocolVersion,2);
    assert.deepEqual(Object.keys(args.manifest).sort(),
      ['part_size','sha256_parts','total_size','version']);
    assert.equal(args.manifest.part_size,10485760);
    assert.equal(args.manifest.total_size,blob.size);
    assert.equal(args.manifest.sha256_parts.length,1);
    return {workflow_id:'wf-v2',workflow_generation:3};
  };
  transport.uploadPart=async()=>{parts++;return {verified:true};};
  const scheduler=createUploadManager({store,transport,accountId:'alice',
    protocolVersion:2,partSize:3,autoStart:false});
  await scheduler.enqueue(job('v2-test'));
  const registered=await scheduler.ensureWorkflow('v2-test');
  assert.equal(registered.workflowId,'wf-v2');
  assert.equal(registered.workflowGeneration,3);
  assert.equal(registered.manifestFrozen,true);
  assert.equal(parts,0);
  assert.ok(registration);
  await scheduler.ensureWorkflow('v2-test');
  assert.equal((await store.getJob('v2-test')).manifest.sha256_parts[0],
    registered.manifest.sha256_parts[0]);
  scheduler.stop();
});

test('v2 cannot claim remote commit from a bare success or missing canonical identity',async()=>{
  const {store,transport}=setup();
  transport.beginMediaWorkflow=async()=>({workflow_id:'wf-v2',workflow_generation:4});
  transport.reserveDeferredUpload=async()=>({
    workflow_id:'wf-v2',upload_id:'up-v2',part_size:10485760});
  transport.completeUploadBytes=async()=>({status:'committed',asset_id:'asset-v2'});
  const scheduler=createUploadManager({store,transport,accountId:'alice',protocolVersion:2,
    autoStart:false,random:()=>.5});
  await scheduler.enqueue(job('v2-strict'));
  await scheduler.pumpQueue();
  assert.notEqual((await store.getJob('v2-strict')).status,'synced');
  transport.findUploadByClientRequest=async()=>({
    status:'committed',asset_id:'asset-v2',workflow_id:'wf-v2',workflow_generation:4});
  await scheduler.retry('v2-strict');
  await scheduler.pumpQueue();
  assert.equal((await store.getJob('v2-strict')).status,'synced');
  assert.equal((await store.getAssetAlias('asset-v2')).mediaId,'media-v2-strict');
  scheduler.stop();
});

test('v2 rejects reusing a workflow request ID with different immutable intent',async()=>{
  const {store,transport}=setup();
  const scheduler=createUploadManager({store,transport,accountId:'alice',protocolVersion:2,autoStart:false});
  await scheduler.enqueue(job('reuse-v2'));
  await assert.rejects(scheduler.enqueue({...job('reuse-v2'),destination:{kind:'assignment'}}),
    /IDEMPOTENCY_KEY_REUSED/);
  scheduler.stop();
});

test('queue batches eligible registered videos and completes hits without uploading bytes',async()=>{
  const {store,transport}=setup();
  const batches=[],registrations=new Map();
  transport.beginMediaWorkflow=async args=>{
    const wf={workflow_id:'wf-'+args.clientRequestId,workflow_generation:1};
    registrations.set(args.clientRequestId,wf);return wf;
  };
  transport.preflightMedia=async ({accountId,intents})=>{
    assert.equal(accountId,'alice');batches.push(intents);
    return {results:intents.map(i=>({status:'committed',workflow_id:i.workflowId,
      generation:1,asset_id:'asset-'+i.workflowId}))};
  };
  transport.uploadPart=async()=>assert.fail('Preflight hit must not transfer bytes');
  transport.reserveDeferredUpload=async()=>assert.fail('Preflight hit must not reserve R2 multipart');
  const manager=createUploadManager({store,transport,accountId:'alice',protocolVersion:2,autoStart:false});
  try{
    await manager.enqueue(job('a'));await manager.enqueue(job('b'));await manager.pumpQueue();
    assert.equal(batches.length,1);assert.equal(batches[0].length,2);
    assert.equal(batches[0][0].digest,batches[0][1].digest);
    assert.equal((await store.getJob('a')).status,'synced');
    assert.equal((await store.getJob('b')).status,'synced');
    assert.equal((await store.getJob('a')).manifest,null);
  }finally{await manager.stop();}
});
