import test from 'node:test';
import assert from 'node:assert/strict';
import {eligibleForAutomaticDownload,eligibleForLocalCleanup,normalizedRetention,
  readLocalVideoRetention,saveLocalVideoRetention,DAY_MS} from '../web/local-video-retention.js';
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
test('preferences are account-scoped and default to forever',()=>{
  const entries=new Map();
  const storage={getItem:k=>entries.get(k)??null,setItem:(k,v)=>entries.set(k,v)};
  assert.equal(readLocalVideoRetention('student',storage),null);
  assert.equal(saveLocalVideoRetention('student',30,storage),30);
  assert.equal(readLocalVideoRetention('student',storage),30);
  assert.equal(readLocalVideoRetention('teacher',storage),null);
  assert.equal(saveLocalVideoRetention('student','forever',storage),null);
  assert.equal(normalizedRetention('invalid'),null);
});
