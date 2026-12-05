import test from 'node:test';
import assert from 'node:assert/strict';
import {submissionDefaults,validateSubmissionDefaults,persistSubmissionDefaults} from '../cloudflare/submission-defaults.js';
import {defaultSubmissionLabel,getNewClassSubmissionDefaults} from '../web/submission-settings.js';
test('initial defaults use browser zone and 5 PM; manual defaults validate both fields',()=>{
 assert.deepEqual(validateSubmissionDefaults({schedule_timezone:'America/New_York'},true),{timezone:'America/New_York',deadline:'17:00'});
 assert.equal(validateSubmissionDefaults({schedule_timezone:'Asia/Kolkata',submission_deadline_time:'09:30'}).deadline,'09:30');
 assert.throws(()=>validateSubmissionDefaults({schedule_timezone:'Invalid/Zone'},true));
 assert.throws(()=>validateSubmissionDefaults({schedule_timezone:'UTC',submission_deadline_time:'25:00'}));
 assert.equal(defaultSubmissionLabel(submissionDefaults(null)),'Set submission deadline');
});
test('device initialization cannot overwrite manually saved or existing account settings',async()=>{
 let writes=0;
 const user={id:'a',default_schedule_timezone:'UTC',default_submission_deadline_time:'10:00',submission_defaults_pending:0};
 const db={prepare(){writes++;throw Error('must not write');}};
 assert.deepEqual(await persistSubmissionDefaults(db,user,{schedule_timezone:'America/New_York'},true),submissionDefaults(user));
 assert.equal(writes,0);
});

test('each new class reads the latest account settings without using a cached response',async(t)=>{
 const calls=[];
 let user={default_schedule_timezone:'America/New_York',default_submission_deadline_time:'17:00'};
 t.mock.method(globalThis,'fetch',async(path,options)=>{
  calls.push({path,options});
  return Response.json({user});
 });
 assert.deepEqual(await getNewClassSubmissionDefaults(),{timezone:'America/New_York',deadline_time:'17:00'});
 user={default_schedule_timezone:'Asia/Kolkata',default_submission_deadline_time:'09:30'};
 assert.deepEqual(await getNewClassSubmissionDefaults(),{timezone:'Asia/Kolkata',deadline_time:'09:30'});
 assert.equal(calls.length,2);
 for(const {path,options} of calls){
  assert.equal(path,'/api/auth/status');
  assert.equal(options.cache,'no-store');
  assert.equal(options.credentials,'same-origin');
 }
 user=null;
 assert.deepEqual(await getNewClassSubmissionDefaults(),{});
 user={default_schedule_timezone:null,default_submission_deadline_time:null};
 await assert.rejects(getNewClassSubmissionDefaults(),/Set your default submission/);
});
test('a failed account read does not silently create a class with stale defaults',async(t)=>{
 t.mock.method(globalThis,'fetch',async()=>{throw new Error('Network unavailable');});
 await assert.rejects(getNewClassSubmissionDefaults(),/Network unavailable/);
});
