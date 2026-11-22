import test from 'node:test';
import assert from 'node:assert/strict';
import {eligibleForAutomaticDownload,eligibleForLocalCleanup,normalizedRetention,
  readLocalVideoRetention,saveLocalVideoRetention,readNoAutoDownload,saveNoAutoDownload,DAY_MS} from '../web/local-video-retention.js';
const now = Date.parse('2026-11-22T16:00:00Z');
const sample = {id:'playback:asset:v1',kind:'download',disposable:true,
  status:'downloaded',pins:[],metadata:{availableAt:now-70*DAY_MS}};
test('30-day setting suppresses re-download but allows cleanup of 180-day R2 media',()=>{
  const asset={created_at:now-70*DAY_MS,archive_expires_at:now+110*DAY_MS};
  assert.equal(eligibleForAutomaticDownload(asset,30,now),false);
  assert.equal(eligibleForLocalCleanup(sample,asset,30,now),true);
  assert.equal(eligibleForAutomaticDownload(asset,null,now),true);
});
test('expired, unknown, and near-expiring R2 copies cannot trigger automatic deletion',()=>{
  assert.equal(eligibleForLocalCleanup(sample,{created_at:now-70*DAY_MS,archive_expires_at:now-100},30,now),false);
  assert.equal(eligibleForLocalCleanup(sample,{created_at:now-70*DAY_MS,archive_deleted_at:now},30,now),false);
  assert.equal(eligibleForLocalCleanup(sample,{created_at:now-70*DAY_MS,archive_expires_at:now+DAY_MS},30,now),false);
  assert.equal(eligibleForLocalCleanup(sample,null,30,now),false);
  assert.equal(eligibleForLocalCleanup({...sample,metadata:{}},{},30,now),false);
});
test('pending, pinned, and non-download media are protected',()=>{
  const asset={created_at:now-70*DAY_MS,archive_expires_at:now+110*DAY_MS};
  assert.equal(eligibleForLocalCleanup({...sample,pins:['upload:abc']},asset,30,now),false);
  assert.equal(eligibleForLocalCleanup({...sample,status:'local'},asset,30,now),false);
  assert.equal(eligibleForLocalCleanup({...sample,kind:'recording'},asset,30,now),false);
});
test('preferences default to 30 days, include 7/15, and remain account scoped',()=>{
  const entries=new Map();
  const storage={getItem:k=>entries.get(k)??null,setItem:(k,v)=>entries.set(k,v)};
  assert.equal(readLocalVideoRetention('student',storage),30);
  assert.equal(saveLocalVideoRetention('student',30,storage),30);
  assert.equal(readLocalVideoRetention('student',storage),30);
  assert.equal(readLocalVideoRetention('teacher',storage),30);
  assert.equal(saveLocalVideoRetention('student','forever',storage),null);
  assert.equal(normalizedRetention('invalid'),30);
  assert.equal(normalizedRetention('7'),7);
  assert.equal(normalizedRetention('15'),15);
  assert.equal(readNoAutoDownload('student',storage),false);
  assert.equal(saveNoAutoDownload('student',true,storage),true);
  assert.equal(readNoAutoDownload('student',storage),true);
  assert.equal(readNoAutoDownload('teacher',storage),false);
});

test('Clear now may remove even recent downloads, but never local-only or expired R2 media',()=>{
  const recent={...sample,metadata:{availableAt:now-2*DAY_MS}};
  const asset={created_at:now-2*DAY_MS,archive_expires_at:now+60*DAY_MS};
  assert.equal(eligibleForLocalCleanup(recent,asset,30,now),false);
  assert.equal(eligibleForLocalCleanup(recent,asset,30,now,{allAges:true}),true);
  assert.equal(eligibleForLocalCleanup(recent,{...asset,archive_deleted_at:now},30,now,{allAges:true}),false);
  assert.equal(eligibleForLocalCleanup({...recent,kind:'recording'},asset,30,now,{allAges:true}),false);
  assert.equal(eligibleForLocalCleanup({...recent,id:'asset',metadata:{sourceKey:'asset'}},
    {id:'asset',...asset},30,now,{allAges:true}),true);
});
