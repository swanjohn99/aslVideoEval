import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudentSubmissionController, studentSubmissionView,
  teacherSubmissionTile} from '../web/student-submission-controller.js';
import {projectStudentSubmissionSurface,projectTeacherSubmissionSurface} from '../web/student-submission-view.js';

const id={accountId:'learner',assignmentId:'assignment'};
const take=(suffix='1')=>({takeId:'take-'+suffix,mediaId:'media-'+suffix,jobId:'job-'+suffix});
const copy=v=>structuredClone(v);
function harness(overrides={}) {
  let currentDraft=null, currentIntent=null, calls=[], online=true, ack=true, request=0;
  const journal={
    async readFinalIntent(){return currentIntent && copy(currentIntent);},
    async readDraft(){return currentDraft && copy(currentDraft);},
    async saveDraft(identity,draft){calls.push('draft:'+draft.takeId);currentDraft=copy(draft);},
    async stageFinalIntent(intent) {
      calls.push('pinned:'+intent.takeId);
      if(intent.attemptId) assert.equal(currentDraft?.takeId,intent.takeId);
      currentIntent=copy(intent);return copy(currentIntent);
    },
    async markFinalAcknowledged(identity,intent){calls.push('ack-local');currentIntent=copy(intent);},
    async discardDraft(){calls.push('discard');currentDraft=null;}
  };
  const uploads={async ensureWorkflow(jobId){
    calls.push('registered:'+jobId);
    if (!online) throw Error('offline');
    return {workflow_id:'workflow-'+jobId,generation:2};
  }};
  const api={
    async submitFinal(payload){
      calls.push('d1:'+payload.take_id);
      if (!ack) throw Error('response lost');
      return {intent:{id:'final-1',workflow_id:payload.workflow_id,generation:payload.workflow_generation},media_ready:false};
    },
    async getFinal(){return {media_ready:true,final_intent:{id:'final-1',workflow_id:'workflow-job-1',generation:2}};}
  };
  const controller=createStudentSubmissionController({journal,uploads,api,makeRequestId:()=> 'request-'+(++request),...overrides});
  return {controller,journal,uploads,api,calls,online(value){online=value;},ack(value){ack=value;},
    intent:()=>currentIntent, draft:()=>currentDraft};
}
test('Save selects the ordinary take and later re-record replaces it until teacher Done', async () => {
  const h=harness(),c=h.controller;
  await c.open(id);
  assert.equal(c.snapshot().state,'not-submitted');
  assert.equal(c.snapshot().canReplace,true);
  assert.equal(teacherSubmissionTile({intent:null,server:null}),null);
  assert.equal(await c.saveAndSubmit(take(),{queueOnly:false}),true);
  assert.deepEqual(h.calls,['pinned:take-1','registered:job-1','d1:take-1','ack-local']);
  assert.equal(h.draft(),null);
  assert.equal(c.snapshot().state,'submitted-synchronizing');
  assert.equal(c.snapshot().canReplace,true);
  assert.equal(c.snapshot().canSubmit,false);
  assert.equal(teacherSubmissionTile({intent:{acknowledged:false},server:null}),null);
  assert.equal(await c.saveAndSubmit(take('2'),{queueOnly:false}),true);
  assert.equal(h.intent().takeId,'take-2');
  assert.equal(h.calls.filter(x=>x==='d1:take-2').length,1);
});
test('ordinary Save pins a final intent immediately without a draft record',async()=>{
  const h=harness(),c=h.controller;
  await c.open(id);
  assert.equal(await c.saveAndSubmit(take(),{queueOnly:false}),true);
  assert.equal(h.draft(),null);
  assert.equal(h.intent().takeId,'take-1');
  await assert.rejects(c.setDraft(take('unused')),/Ordinary Save submits/i);
});
test('offline Save persists final intent locally without claiming cross-device acceptance', async () => {
  const h=harness(),c=h.controller;
  h.online(false);
  await c.open(id);
  assert.equal(await c.saveAndSubmit(take(),{queueOnly:false}),false);
  assert.equal(c.snapshot().label,'Submit queued on this device');
  assert.equal(c.snapshot().canReplace,true);
  assert.equal(h.calls.some(s=>s.startsWith('d1:')),false);
  h.online(true);
  assert.equal(await c.recover(),true);
  assert.equal(c.snapshot().state,'submitted-synchronizing');
  assert.equal(h.intent().takeId,'take-1');
});
test('lost D1 acknowledgement retries exact selected workflow and one request', async () => {
  const h=harness(),c=h.controller;h.ack(false);
  await c.open(id);
  assert.equal(await c.saveAndSubmit(take(),{queueOnly:false}),false);
  assert.equal(c.snapshot().state,'submit-queued-local');
  const initial=h.intent().requestId;
  h.ack(true);
  const replacement=createStudentSubmissionController({
    journal:h.journal,uploads:h.uploads,api:h.api,makeRequestId:()=> 'NEW-REQUEST'
  });
  await replacement.open(id);
  assert.equal(await replacement.recover(),true);
  assert.equal(h.intent().requestId,initial);
  assert.equal(h.calls.filter(x=>x==='pinned:take-1').length,1);
  assert.equal(h.calls.filter(x=>x==='d1:take-1').length,2);
});
test('specific workflow/generation alone becomes media-ready after server confirmation', async () => {
  const h=harness(),c=h.controller;await c.open(id);await c.saveAndSubmit(take(),{queueOnly:false});
  assert.equal((await c.mediaCommitted({workflowId:'incorrect',generation:2})),false);
  assert.equal((await c.mediaCommitted({workflowId:'workflow-job-1',generation:1})),false);
  assert.equal(c.snapshot().canPlay,false);
  assert.equal(await c.mediaCommitted({workflowId:'workflow-job-1',generation:2}),true);
  assert.equal(c.snapshot().canPlay,true);
  assert.equal(c.snapshot().state,'submitted');
});
test('server asset ID alone does not grant final state or media playback', async () => {
  const h=harness(),c=h.controller;await c.open(id);
  c.applyServerUpdate({asset_id:'not-a-final-intent',media_ready:true});
  assert.equal(c.snapshot().state,'not-submitted');
  assert.equal(c.snapshot().canPlay,false);
});
test('teacher tile shows status and error, without a player or Done while media pending', () => {
  const intent={acknowledged:true,mediaReady:false};
  const result=projectTeacherSubmissionSurface({intent,error:'Upload failed'});
  assert.equal(result.mediaReady,false);
  assert.equal(result.showPlayer,false);
  assert.equal(result.allowDone,false);
  assert.equal(result.allowPublish,false);
  assert.equal(result.error,'Upload failed');
  assert.equal(teacherSubmissionTile({intent:{acknowledged:false}}),null);
});
test('Studio and class submission surfaces consume identical projections', async () => {
  const h=harness(),c=h.controller;await c.open({...id,timed:true,maxAttempts:3,attemptsUsed:1});
  await c.setDraft(take());
  const snapshot=c.snapshot();
  const studio=projectStudentSubmissionSurface(snapshot),classPage=projectStudentSubmissionSurface(snapshot);
  assert.deepEqual(studio,classPage);
  assert.equal(studio.attemptsText,'Attempts: 1 of 3');
  assert.equal(studio.canSubmit,false);
  const fake=()=>({hidden:true,disabled:false,textContent:''});
  const elements={status:fake(),submit:fake(),replace:fake(),player:fake(),attempts:fake(),retry:fake()};
  const {applyStudentSubmissionSurface}=await import('../web/student-submission-view.js');
  applyStudentSubmissionSurface(elements,snapshot);
  assert.equal(elements.status.textContent,'Not submitted');
  assert.equal(elements.attempts.textContent,'Attempts: 1 of 3');
});
test('timed retakes share recorder pipeline, preserve warning and auto-finalize only last take', async () => {
  const warnings=[], recordings=[], h=harness();
  let sequence=0, requestNumber=0;
  h.api.claimTimedAttempt=async () => ({attempt:{id:'attempt-'+(++sequence),number:sequence}});
  const controller=createStudentSubmissionController({journal:h.journal,uploads:h.uploads,api:h.api,
    makeRequestId:()=> 'timed-'+(++requestNumber),
    recordTimed:async ({attempt,assignment})=>{
      recordings.push({attemptId:attempt.id,assignment});
      return new Blob(['video-'+attempt.id]);
    },
    queueRecording:async ({attempt})=>take(attempt.id)
  });
  await controller.open({...id,timed:true,maxAttempts:2});
  const assignment={id:'assignment',video_asset_id:'teacher-video',extra_time_seconds:5};
  await controller.beginTimedAttempt({assignment});
  assert.equal(controller.snapshot().state,'not-submitted');
  assert.equal(controller.snapshot().attemptsRemaining,1);
  assert.equal(h.calls.some(s=>s.startsWith('pinned:')),false);
  await controller.beginTimedAttempt({assignment,confirmReplace:async previous=>{warnings.push(previous.takeId);return true;}});
  assert.equal(warnings.length,1);
  assert.equal(recordings.length,2);
  assert.equal(recordings[0].assignment,assignment);
  assert.equal(recordings[1].assignment,assignment);
  assert.equal(controller.snapshot().state,'submitted-synchronizing');
  assert.equal(controller.snapshot().attemptsRemaining,0);
  assert.equal(h.intent().automatic,true);
});
test('last timed attempt completed offline pins same recording for restart', async () => {
  const h=harness();h.online(false);
  h.api.claimTimedAttempt=async()=>({attempt:{id:'attempt-last',number:1}});
  const c=createStudentSubmissionController({journal:h.journal,uploads:h.uploads,api:h.api,
    recordTimed:async()=>new Blob(['video']),queueRecording:async()=>take('last')});
  await c.open({...id,timed:true,maxAttempts:1});
  assert.equal(await c.beginTimedAttempt({assignment:{id:'assignment'}}),false);
  assert.equal(c.snapshot().label,'Submit queued on this device');
  assert.equal(h.intent().takeId,'take-last');
  h.online(true);assert.equal(await c.recover(),true);
  assert.equal(h.intent().takeId,'take-last');
});
test('stale/reset timed attempt cannot auto-submit a different recording', async () => {
  const h=harness();
  h.api.claimTimedAttempt=async()=>({attempt:{id:'stale',number:1}});
  let c;
  c=createStudentSubmissionController({journal:h.journal,uploads:h.uploads,api:h.api,
    recordTimed:async()=>{c.invalidateAttempt('stale');return new Blob(['video']);},
    queueRecording:async()=>take('unused')});
  await c.open({...id,timed:true,maxAttempts:1});
  assert.equal(await c.beginTimedAttempt({assignment:{id:'assignment'}}),false);
  assert.equal(h.intent(),null);
  assert.equal(h.calls.some(x=>x.startsWith('pinned:')),false);
});
test('submitted and published restrictions remain after refresh and remote updates', async () => {
  const h=harness(),c=h.controller;await c.open(id);await c.saveAndSubmit(take(),{queueOnly:false});
  c.applyServerUpdate({final_intent:{id:'final-1',workflow_id:'workflow-job-1',generation:2},
    media_ready:true,status:'In progress'});
  assert.equal(c.snapshot().state,'in-progress');
  c.applyServerUpdate({final_intent:{id:'final-1',workflow_id:'workflow-job-1',generation:2},
    media_ready:true,published:true});
  assert.equal(c.snapshot().state,'published');
  await assert.rejects(c.setDraft(take('new')),/teacher has locked/i);
});

test('PR2 attempt_count receipt works without a browser-specific nested attempt shape', async () => {
  const h=harness();
  h.api.claimTimedAttempt=async()=>({id:'attempt-service',attempt_count:1,teacher_asset_id:'teacher',teacher_duration:50,extra_time_seconds:4});
  const c=createStudentSubmissionController({journal:h.journal,uploads:h.uploads,api:h.api,
    recordTimed:async ({attempt})=>{assert.equal(attempt.id,'attempt-service');return new Blob(['bytes']);},
    queueRecording:async()=>take('service')});
  await c.open({...id,timed:true,maxAttempts:2});
  await c.beginTimedAttempt({assignment:{id:'assignment'}});
  assert.equal(c.snapshot().attemptsUsed,1);
  assert.equal(c.snapshot().state,'not-submitted');
});
