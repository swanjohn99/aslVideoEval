import test from 'node:test';
import assert from 'node:assert/strict';
import {createMediaSession,getMediaSession} from '../../web/media-session.js';

test('Playback-only viewers never join, wake, or dispose an account upload queue (#547)',async t=>{
  const userId='viewer-test',calls=[];
  const writer=createMediaSession({userId,uploadManager:{stop:()=>calls.push('writer stopped')}});
  t.after(()=>writer.release());
  const open=()=>createMediaSession({userId,playbackOnly:true,
    store:{listJobs:async()=>{calls.push('read upload jobs');return [];}},
    loadDependencies:async()=>({
      uploads:{createUploadManager:()=>calls.push('started uploads')},
      playback:{createPlaybackManager:()=>({acquireUrl:async asset=>({url:asset.assetId})})}
    })});
  const first=open(),second=open();
  t.after(()=>{first.dispose();second.dispose();});
  await Promise.all([first.ready,second.ready]);
  assert.equal(first.queueAvailable,false);
  assert.equal(first.uploadManager,null);
  assert.equal(getMediaSession(userId),writer);
  await assert.rejects(first.enqueue(new Blob(['test'])),/queue is not available/);
  await assert.rejects(first.acceptMedia({}),/queue is not available/);
  assert.equal(first.store,null);
  assert.equal(first.submissionJournal,null);
  await assert.rejects(first.saveLocal({}),/unavailable/);
  await assert.rejects(first.enqueue(new Blob(),{},{fallback:()=>calls.push('fallback upload')}),/read-only/);
  for(const method of ['requestDone','requestSubmit','requestPublish'])await assert.rejects(first[method]({}),/unavailable/);
  assert.deepEqual(await first.recover(),{jobs:[],drafts:[]});
  first.release();
  assert.equal((await second.acquireUrl('saved-video')).url,'saved-video');
  second.release();
  assert.equal(getMediaSession(userId),writer);
  assert.deepEqual(calls,[]);
});
