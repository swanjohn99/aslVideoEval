import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserMediaStore } from '../web/browser-media-store.js';
import { FakeIndexedDB } from './helpers/fake-indexeddb.js';

const sample = content => new Blob([content], { type: 'video/mp4' });
const make = (db, owner = 'student-a', now = () => 1000) =>
  createBrowserMediaStore({ indexedDB: db, dbName: 'media-test', accountId: owner, now });

test('acknowledged Done can advance to a new immutable action and cancelled Publish unfreezes acceptance',async()=>{
  const store=make(new FakeIndexedDB()),target={accountId:'student-a',reviewId:'r1'};
  await store.requestDone({...target,payload:{client_request_id:'first',note:'one'}});
  await store.acknowledgeAction('done',target,'first',{edit_revision:1});
  await store.requestDone({...target,payload:{client_request_id:'second',note:'two'}});
  assert.equal((await store.getDraft(target)).pendingActions.done.requestId,'second');
  await store.requestPublish({...target,payload:{client_request_id:'publish'}});
  await store.acknowledgeAction('publish',target,'publish',{status:'cancelled'});
  assert.equal((await store.getDraft(target)).frozenPublish,false);
});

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


test('attempt, source, local final intent and all distinct pins survive an atomic reload', async () => {
  const idb = new FakeIndexedDB();
  const store = make(idb, 'student');
  await store.saveLocal({
    id: 'camera-recording', blob: sample('video'),
    job: { id: 'draft-1', clientRequestId: 'draft-1', status: 'queued' },
    attemptMetadata: { attemptId: 'timed-4', playbackManifest: { slices: [1, 2] } },
    recordingSource: 'camera',
    submitIntent: { requested: true },
    pins: ['unsaved-feedback:feedback-2', 'queued-publication:pub-3'],
  });
  const recovered = make(idb, 'student');
  const job = await recovered.getJob('draft-1');
  assert.equal(job.stage, 'local_persisted');
  assert.equal(job.recordingSource, 'camera');
  assert.equal(job.attemptMetadata.attemptId, 'timed-4');
  assert.deepEqual(job.attemptMetadata.playbackManifest.slices, [1, 2]);
  assert.deepEqual(job.submitIntent, { requested: true });
  assert.equal(await (await recovered.readBlob('camera-recording')).text(), 'video');
  assert.deepEqual((await recovered.getMedia('camera-recording')).pins.sort(),
    ['final-submission:student:draft-1', 'queued-publication:pub-3',
      'unsaved-feedback:feedback-2', 'upload:student:draft-1'].sort());
  await recovered.completeJob('draft-1', { status: 'committed' });
  const media = await recovered.getMedia('camera-recording');
  assert.equal(media.pins.length, 3);
  assert.ok(!media.pins.some(pin => pin.startsWith('upload:')));
  assert.equal(await recovered.evictDisposableMedia(), 0);
});

test('lease takeover rejects stale mutation even if its network response arrives later', async () => {
  const idb = new FakeIndexedDB();
  let now = 100;
  const a = make(idb, 'a', () => now), b = make(idb, 'a', () => now);
  await a.saveLocal({ id: 'media', blob: sample('data'),
    job: { id: 'job', status: 'uploading', uploadId: 'session-1' } });
  const previous = await a.claimQueueLease('a', 'tab-1', 30);
  const part = { number: 1, size: 4, sha256: 'abcd' };
  await a.acknowledgePart('job', 'session-1', part, 'a', previous);
  now = 131;
  const replacement = await b.claimQueueLease('a', 'tab-2', 30);
  assert.notEqual(replacement.token, previous.token);
  await assert.rejects(a.updateJob('job', { bytesSent: 99 }, 'a', previous));
  await assert.rejects(a.completeJob('job', { status: 'committed' }, 'a', previous));
  await assert.rejects(a.acknowledgePart('job', 'session-1',
    { number: 2, size: 4, sha256: 'zzzz' }, 'a', previous));
  assert.equal((await b.getJob('job')).bytesSent, 4);
  await b.releaseQueueLease('a', 'tab-2', replacement.token);
});

test('downloaded disposable bytes are evicted, but not pinned or standalone recordings', async () => {
  const store = make(new FakeIndexedDB());
  await store.saveLocal({ id: 'remote', blob: sample('downloaded'), kind: 'download', disposable: true });
  await store.saveLocal({ id: 'protected', blob: sample('protected'), kind: 'download',
    disposable: true, pins: ['unsaved-feedback'] });
  await store.saveLocal({ id: 'local-recording', blob: sample('local'),
    kind: 'recording', disposable: false });
  assert.equal((await store.getMedia('remote')).status, 'downloaded');
  assert.equal(await store.evictDisposableMedia(), 'downloaded'.length);
  assert.equal(await store.readBlob('remote'), null);
  assert.ok(await store.readBlob('protected'));
  assert.ok(await store.readBlob('local-recording'));
});

test('legacy migration preserves timed manifest and attempt metadata before deletion', async () => {
  const store = make(new FakeIndexedDB(), 'student');
  const url = 'https://clipresponse.test/pending-submissions/exam-2';
  const cacheEntries = new Map([[url, new Response(sample('recorded bytes'), { headers: {
    'X-Filename': encodeURIComponent('exam two.mp4'),
    'X-Recording-Source': 'camera',
    'X-Evaluation-Attempt-Id': 'attempt-7',
    'X-Timed-Playback-Manifest': encodeURIComponent(JSON.stringify({ playCount: 3 })),
    'X-Local-Submit-Intent': encodeURIComponent(JSON.stringify({ requested: true })),
  } })]]);
  const cache = { keys: async () => [...cacheEntries.keys()].map(x => new Request(x)),
    match: async req => cacheEntries.get(req.url)?.clone(),
    delete: async req => cacheEntries.delete(req.url) };
  const caches = { keys: async () => ['still-cloud-pending-v1-student'], open: async () => cache };
  assert.equal(await store.importLegacyPending({ cacheStorage: caches }), 1);
  assert.equal(cacheEntries.size, 0);
  const job = await store.getJob('legacy-pending:exam-2');
  assert.equal(job.filename, 'exam two.mp4');
  assert.equal(job.recordingSource, 'camera');
  assert.equal(job.attemptMetadata.attemptId, 'attempt-7');
  assert.equal(job.attemptMetadata.timedPlaybackManifest.playCount, 3);
  assert.equal(job.submitIntent.requested, true);
  assert.equal(await (await store.readBlob('pending:exam-2')).text(), 'recorded bytes');
});

test('database v2 upgrades v1 records in place and exposes account-scoped drafts and aliases',async()=>{
  const idb=new FakeIndexedDB();
  const existing=await new Promise((resolve,reject)=>{const req=idb.open('media-test',1);
    req.onupgradeneeded=()=>{req.result.createObjectStore('media',{keyPath:'key'});
      req.result.createObjectStore('jobs',{keyPath:'key'});
      req.result.createObjectStore('leases',{keyPath:'key'});};
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
  await new Promise((resolve,reject)=>{const tx=existing.transaction('media','readwrite');
    tx.objectStore('media').put({key:'student-a:legacy',id:'legacy',owner:'student-a',
      blob:sample('old'),size:3,pins:[],status:'local',disposable:false,updatedAt:10});
    tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
  const store=make(idb);
  assert.equal((await store.readBlob('legacy')).size,3);
  assert.equal((await store.open()).version,2);
  assert.equal((await store.listDrafts()).length,0);
});

test('local media acceptance journals attachment and job atomically without modifying bytes',async()=>{
  const idb=new FakeIndexedDB(),store=make(idb);
  await store.saveLocal({id:'media-1',blob:sample('video')});
  const args={mediaId:'media-1',destination:{kind:'feedback',feedback_id:'f1'},
    target:{kind:'review',id:'r1'},mutation:{client_request_id:'req-1',attachment_token:'clip-a'}};
  const accepted=await store.acceptMedia(args);
  assert.equal(accepted.jobId,'req-1');
  assert.equal(accepted.localRevision,1);
  assert.equal((await store.getJob('req-1')).mediaId,'media-1');
  assert.equal((await store.getDraft(args.target)).attachments['clip-a'].mediaId,'media-1');
  assert.equal(await (await store.readBlob('media-1')).text(),'video');
  assert.deepEqual(await store.acceptMedia(args),accepted);
  await assert.rejects(store.acceptMedia({...args,mediaId:'media-2'}),/IDEMPOTENCY_KEY_REUSED/);
  await assert.rejects(store.saveLocal({id:'media-1',blob:sample('other')}),/MEDIA_ID_REUSED/);
  assert.equal(await (await store.readBlob('media-1')).text(),'video');
  idb.failNextWrite=true;
  await store.saveLocal({id:'media-2',blob:sample('second')}).catch(()=>{});
  assert.equal(await store.readBlob('media-2'),null);
});

test('student final intent pins media and job in a single durable and idempotent transaction',async()=>{
  const idb=new FakeIndexedDB(),store=make(idb,'student');
  const job={id:'job-1',clientRequestId:'job-1',status:'queued',destination:{kind:'submission'}};
  await store.saveLocal({id:'m1',blob:sample('final'),job});
  const identity={accountId:'student',assignmentId:'a1'};
  await store.saveDraft(identity,{takeId:'take-1',mediaId:'m1',jobId:'job-1'});
  const selected={...identity,takeId:'take-1',mediaId:'m1',jobId:'job-1',requestId:'submit-1'};
  const result=await store.stageFinalIntent(selected);
  assert.equal(result.acknowledged,false);
  assert.deepEqual(await store.readFinalIntent(identity),result);
  assert.equal((await store.getJob('job-1')).submitIntent.accepted,true);
  assert.ok((await store.getMedia('m1')).pins.some(x=>x.startsWith('final-submission:')));
  assert.deepEqual(await store.stageFinalIntent(selected),result);
  await assert.rejects(store.stageFinalIntent({...selected,requestId:'changed'}),/SUBMISSION_FINALIZED/);
  await assert.rejects(store.discardJob('job-1'));
  await store.markFinalAcknowledged(identity,{...selected,acknowledgementId:'server-1'});
  assert.equal((await store.readFinalIntent(identity)).acknowledged,true);
  // A newly recorded take can supersede the previously pinned take without
  // breaking the server's teacher-locked source-of-truth rule.
  await store.saveLocal({id:'m2',blob:sample('retake'),job:{...job,id:'job-2',clientRequestId:'job-2'}});
  await store.saveDraft(identity,{takeId:'take-2',mediaId:'m2',jobId:'job-2'});
  const next=await store.stageFinalIntent({...identity,takeId:'take-2',mediaId:'m2',jobId:'job-2',requestId:'submit-2'});
  assert.equal(next.takeId,'take-2');
  assert.equal((await store.readFinalIntent(identity)).requestId,'submit-2');
  assert.equal((await store.readFinalIntent(identity)).acknowledged,false);
  assert.equal((await make(idb,'other').readFinalIntent({accountId:'other',assignmentId:'a1'})),null);
});

test('action requests are durably frozen and canonical asset aliases commit together',async()=>{
  const store=make(new FakeIndexedDB());
  const review={kind:'review',id:'r1'};
  const action={...review,payload:{client_request_id:'publish-1',source_asset_id:'a1'}};
  const p=await store.requestPublish(action);
  assert.equal(p.state,'local_pending');
  assert.deepEqual(await store.requestPublish(action),p);
  await assert.rejects(store.requestPublish({...action,payload:{client_request_id:'publish-2'}}));
  assert.equal((await store.getDraft(review)).frozenPublish,true);
  await store.saveLocal({id:'local',blob:sample('video'),job:{id:'upload',status:'queued'}});
  await store.completeJob('upload',{status:'committed',committed_receipt:{asset_id:'remote'}});
  assert.equal((await store.getAssetAlias('remote')).mediaId,'local');
  assert.ok(await store.readBlob('local'));
  assert.equal((await store.getMedia('local')).pins.some(x=>x.startsWith('upload:')),false);
});

test('explicit cleanup removes completed recordings and expired downloads but protects every unfinished upload',async()=>{
  const store=make(new FakeIndexedDB());
  await store.saveLocal({id:'finished',blob:sample('recorded'),kind:'recording',
    job:{id:'finished-job',status:'queued'}});
  await store.completeJob('finished-job',{committed_receipt:{asset_id:'server-finished'}});
  await store.addPin('finished','final-submission:historical');
  await store.saveLocal({id:'expired-server',blob:sample('expired'),kind:'download',
    disposable:true,pins:['offline-copy']});
  await store.saveLocal({id:'waiting',blob:sample('waiting'),kind:'recording',
    job:{id:'waiting-job',status:'queued'}});
  await store.saveLocal({id:'failed',blob:sample('failed'),kind:'recording',
    job:{id:'failed-job',status:'failed'}});
  await store.saveLocal({id:'local-only',blob:sample('local'),kind:'recording'});

  const removed=await store.evictDisposableMedia({allowCompleted:true,ids:[
    'finished','expired-server','waiting','failed','local-only'
  ]});
  assert.equal(removed,'recorded'.length+'expired'.length);
  for(const id of ['finished','expired-server'])assert.equal(await store.readBlob(id),null);
  for(const id of ['waiting','failed','local-only'])assert.ok(await store.readBlob(id));
  // An immutable asset alias may remain, but the playback adapter will read
  // null and fetch the bytes from R2 when Play is pressed.
  assert.equal((await store.getAssetAlias('server-finished')).mediaId,'finished');
  assert.equal(await store.readBlob('finished'),null);
});
