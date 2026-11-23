import test from 'node:test';
import assert from 'node:assert/strict';
import {CloudflareStorage} from '../web/cloudflare-storage.js';
import {createBrowserMediaStore} from '../web/browser-media-store.js';
import {FakeIndexedDB} from './helpers/fake-indexeddb.js';
import {eligibleForAutomaticDownload,eligibleForLocalCleanup,normalizedRetention,
  readLocalVideoRetention,saveLocalVideoRetention,readNoAutoDownload,saveNoAutoDownload,DAY_MS} from '../web/local-video-retention.js';

const now=Date.parse('2026-11-22T16:00:00Z');
const sample={id:'playback:asset:v1',kind:'download',disposable:true,
  status:'downloaded',pins:[],metadata:{availableAt:now-70*DAY_MS}};

test('a 30-day retention window prevents old automatic downloads but does not protect expired R2 copies',()=>{
  const asset={created_at:now-70*DAY_MS,archive_expires_at:now+110*DAY_MS};
  assert.equal(eligibleForAutomaticDownload(asset,30,now),false);
  assert.equal(eligibleForLocalCleanup(sample,asset,30,now),true);
  assert.equal(eligibleForAutomaticDownload(asset,null,now),true);
  assert.equal(eligibleForLocalCleanup(sample,asset,null,now),false);
});

test('server expiration, missing D1 metadata, and unknown R2 status never block cleanup of completed media',()=>{
  assert.equal(eligibleForLocalCleanup(sample,{archive_expires_at:now-100},30,now),true);
  assert.equal(eligibleForLocalCleanup(sample,{archive_deleted_at:now},30,now),true);
  assert.equal(eligibleForLocalCleanup(sample,{archive_expires_at:now+DAY_MS},30,now),true);
  assert.equal(eligibleForLocalCleanup(sample,null,30,now),true);
  assert.equal(eligibleForLocalCleanup({...sample,metadata:{},createdAt:now-70*DAY_MS},null,30,now),true);
  assert.equal(eligibleForLocalCleanup({...sample,metadata:{},createdAt:null},null,30,now),false);
});

test('only unsynced user-created media has permanent cleanup protection',()=>{
  const asset={created_at:now-70*DAY_MS,archive_expires_at:now+110*DAY_MS};
  assert.equal(eligibleForLocalCleanup({...sample,pins:['final-submission:old']},asset,30,now),true);
  assert.equal(eligibleForLocalCleanup({...sample,status:'local'},asset,30,now),false);
  assert.equal(eligibleForLocalCleanup({...sample,status:'failed',kind:'recording'},asset,30,now),false);
  assert.equal(eligibleForLocalCleanup({...sample,status:'synced',kind:'recording',disposable:false},asset,30,now),true);
});

test('Forever is default for fresh accounts; explicit 7/15/30-day choices remain available',()=>{
  const entries=new Map();
  const storage={getItem:k=>entries.get(k)??null,setItem:(k,v)=>entries.set(k,v)};
  assert.equal(readLocalVideoRetention('student',storage),null);
  assert.equal(readLocalVideoRetention('teacher',storage),null);
  assert.equal(normalizedRetention(null),null);
  assert.equal(normalizedRetention('invalid'),null);
  assert.equal(normalizedRetention('7'),7);
  assert.equal(normalizedRetention('15'),15);
  assert.equal(saveLocalVideoRetention('student',30,storage),30);
  assert.equal(readLocalVideoRetention('student',storage),30);
  assert.equal(saveLocalVideoRetention('student','forever',storage),null);
  assert.equal(readLocalVideoRetention('student',storage),null);
  assert.equal(readNoAutoDownload('student',storage),false);
  assert.equal(saveNoAutoDownload('student',true,storage),true);
  assert.equal(readNoAutoDownload('student',storage),true);
  assert.equal(readNoAutoDownload('teacher',storage),false);
});

test('Clear now removes recent and server-expired completed copies even under Forever',()=>{
  const recent={...sample,metadata:{availableAt:now-2*DAY_MS}};
  assert.equal(eligibleForLocalCleanup(recent,null,null,now,{allAges:true}),true);
  assert.equal(eligibleForLocalCleanup(recent,{archive_deleted_at:now},null,now,{allAges:true}),true);
  assert.equal(eligibleForLocalCleanup({...recent,status:'local'},null,null,now,{allAges:true}),false);
  assert.equal(eligibleForLocalCleanup({...recent,kind:'recording',status:'synced',disposable:false},
    null,null,now,{allAges:true}),true);
});

test('local cleanup does not contact R2 and can delete a completed file when D1 no longer lists it',async()=>{
  const owner='retention-expired-video', store=createBrowserMediaStore({
    indexedDB:new FakeIndexedDB(),dbName:'retention-expired',accountId:owner,
    now:()=>now,
  });
  await store.saveLocal({id:'playback:expired:v1',blob:new Blob(['expired']),
    owner,kind:'download',metadata:{assetId:'expired',availableAt:now-100*DAY_MS}});
  await store.saveLocal({id:'pending',blob:new Blob(['only-local-copy']),owner,
    kind:'recording',job:{id:'pending-upload',status:'failed'}});
  const storage=new CloudflareStorage();
  storage.user={id:owner};
  storage.localVideoRetentionDays=30;
  storage.mediaSession={ready:Promise.resolve(),store};
  // No D1 record, no R2 object and no network call required.
  const result=await storage.cleanupOldLocalVideos({allAges:true});
  assert.equal(result.deletedBytes,'expired'.length);
  assert.equal(await store.readBlob('playback:expired:v1',owner),null);
  assert.ok(await store.readBlob('pending',owner));
  storage.dispose();
});
