import test from 'node:test';
import assert from 'node:assert/strict';
import {collectStudentPrefetchAssets,createStudentMediaPrefetch} from '../web/student-media-prefetch.js';

const videoComment = (id, assetId, status = 'published') => ({
  id, status, content: {videos: [{assetId}]}
});

test('collect all authorized linked videos, never unpublished feedback or unknown assets', () => {
  const actual=collectStudentPrefetchAssets({
    classes:[{units:[{assignments:[
      {id:'a1',comments:[videoComment('i1','instructions')],annotations:[videoComment('t1','timed')]},
      {id:'a2',comments:[videoComment('i2','other-instructions')]}]}]}],
    submissions:[
      {id:'s1',assignment_id:'a1',
        submitted_data:{comments:[videoComment('sv1','student-video')]},
        published_feedback_data:{
          comments:[videoComment('c1','correction')],
          annotations:[videoComment('f1','feedback'),videoComment('f2','shared-library'),videoComment('f3','feedback')]}},
      {id:'s2',assignment_id:'a2',
        submitted_data:{comments:[videoComment('sv2','other-student-video')]},
        published_feedback_data:{comments:[{...videoComment('pf1','private-feedback'),status:'draft'}]}}],
    unitVideos:[{id:'u1',comments:[videoComment('uv1','unit-video')]}],
    knownAssetIds:['student-video','timed','feedback','shared-library','correction',
      'instructions','other-instructions','other-student-video','unit-video','private-feedback'],
    selectedAssignmentId:'a1',selectedSubmissionId:'s1',
  });
  assert.deepEqual(actual,['student-video','correction','feedback','shared-library',
    'instructions','timed','other-student-video','other-instructions','unit-video']);
  assert.ok(!actual.includes('private-feedback'));
});

test('prefetch published instruction video comments equally for lessons and assignments',()=>{
  const instructions=[
    videoComment('one','instruction-video','published'),
    videoComment('two','timed-reply-video','published'),
    videoComment('draft','draft-video','draft'),
    videoComment('unavailable','unknown','published')
  ];
  assert.deepEqual(collectStudentPrefetchAssets({
    classes:[{units:[{assignments:[{id:'a',comments:instructions}]}]}],
    unitVideos:[{id:'l',comments:[videoComment('l1','lesson-video','published')]}],
    knownAssetIds:['instruction-video','timed-reply-video','draft-video','lesson-video']
  }),['instruction-video','timed-reply-video','lesson-video']);
});

test('skip missing assets and local-only IDs', () => {
  assert.deepEqual(collectStudentPrefetchAssets({
    submissions:[{
      submitted_data:{comments:[videoComment('sv','local:pending')]},
      published_feedback_data:{annotations:[videoComment('fa','allowed'),videoComment('fb','not-visible')]}
    }],
    knownAssetIds:new Set(['allowed']),
  }),['allowed']);
});

test('prefetch deduplicates, renews cached media grants, skips old media and limits workers', async () => {
  const downloaded=[],renewed=[],cached=new Set(['cached']);
  let idle=0;
  let parallel=0,maxParallel=0,release;
  const gate=new Promise(resolve=>{release=resolve;});
  const storage={
    user:{id:'student'},isAutomaticMediaAllowed:id=>id!=='old',
    hasCachedMedia:async id=>cached.has(id),
    cacheMediaOnDemand:async id=>{
      if (cached.has(id)) {renewed.push(id);return;}
      parallel++;maxParallel=Math.max(maxParallel,parallel);
      downloaded.push(id);await gate;parallel--;cached.add(id);
    },
  };
  const queue=createStudentMediaPrefetch({storage,onIdle:()=>{idle++;}});
  const work=queue.update(['cached','old','a','a','b','c']);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(maxParallel,2);
  release();await work;
  assert.deepEqual(downloaded.sort(),['a','b','c']);
  assert.deepEqual(renewed,['cached']);
  assert.equal(idle,1);
  await queue.update(['cached','old','a','b','c']);
  assert.equal(downloaded.length,3);
  assert.equal(idle,2);
});

test('offline queue resumes, but never transfers into another account', async () => {
  let online=false,account='student',downloads=0;
  const storage={
    user:{id:'student'},isAutomaticMediaAllowed:()=>true,
    hasCachedMedia:async()=>false,cacheMediaOnDemand:async()=>{downloads++;},
  };
  const queue=createStudentMediaPrefetch({storage,isOnline:()=>online,getAccountId:()=>account});
  await queue.update(['one']);assert.equal(downloads,0);
  online=true;await queue.resume();assert.equal(downloads,1);
  account='another';await queue.update(['two']);assert.equal(downloads,1);
});

test('manual-only mode aborts an in-flight background download and prevents refilling', async () => {
  let manualOnly=false, started=0, aborted=0, begin;
  const active=new Promise(resolve => {begin=resolve;});
  const storage={
    user:{id:'student'},
    isAutomaticMediaAllowed:()=>!manualOnly,
    hasCachedMedia:async()=>false,
    cacheMediaOnDemand:async (_id,{signal})=>{
      started++;begin();
      return new Promise(resolve=>{
        signal.addEventListener('abort',()=>{aborted++;resolve(false);},{once:true});
      });
    },
  };
  const queue=createStudentMediaPrefetch({storage});
  const running=queue.update(['a','b']);
  await active;
  manualOnly=true;
  await queue.policyChanged();
  await running;
  await queue.resume();
  assert.ok(started>=1 && started<=2);
  assert.equal(aborted,started);
});
