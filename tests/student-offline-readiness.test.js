import test from 'node:test';
import assert from 'node:assert/strict';
import {checkStudentOfflineReadiness} from '../web/student-offline-readiness.js';

const now=Date.UTC(2026,10,22,12);
const probe=(present,permitted,automatic=()=>true)=>({
  isAutomaticMediaAllowed:automatic,
  async offlineMediaReadiness(id) {
    if (!present.has(id) || !permitted.has(id)) return null;
    return {expiresAt:permitted.get(id)};
  },
});
test('badge stays hidden until every eligible student video is cached and authorized',async()=>{
  const cached=new Set(['assignment']),perm=new Map([['assignment',now+3600000]]);
  const storage=probe(cached,perm);
  assert.equal((await checkStudentOfflineReadiness({storage,assetIds:['assignment','feedback'],
    now:()=>now})).ready,false);
  cached.add('feedback');
  assert.equal((await checkStudentOfflineReadiness({storage,assetIds:['assignment','feedback'],
    now:()=>now})).ready,false);
  perm.set('feedback',now+1800000);
  assert.deepEqual(await checkStudentOfflineReadiness({
    storage,assetIds:['assignment','feedback','assignment'],now:()=>now,
  }),{ready:true,count:2,expiresAt:now+1800000});
});
test('badge never claims readiness for zero eligible videos or expired grants',async()=>{
  const storage=probe(new Set(['one']),new Map([['one',now]]));
  assert.equal((await checkStudentOfflineReadiness({storage,assetIds:[],now:()=>now})).ready,false);
  assert.equal((await checkStudentOfflineReadiness({storage,assetIds:['one'],now:()=>now})).ready,false);
});
test('retention-excluded older videos do not block eligible student media',async()=>{
  const storage=probe(new Set(['recent']),new Map([['recent',now+5000]]),id=>id!=='old');
  assert.deepEqual(await checkStudentOfflineReadiness({
    storage,assetIds:['old','recent'],now:()=>now,
  }),{ready:true,count:1,expiresAt:now+5000});
});
test('a grant that expires during a readiness check cannot enable the badge',async()=>{
  let clock=now;
  const storage={
    isAutomaticMediaAllowed:()=>true,
    async offlineMediaReadiness() {clock+=1000;return {expiresAt:now+500};}
  };
  assert.equal((await checkStudentOfflineReadiness({
    storage,assetIds:['one'],now:()=>clock,
  })).ready,false);
});
