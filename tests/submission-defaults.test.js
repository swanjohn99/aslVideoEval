import test from 'node:test';
import assert from 'node:assert/strict';
import {submissionDefaults,validateSubmissionDefaults,persistSubmissionDefaults} from '../cloudflare/submission-defaults.js';
import {defaultSubmissionLabel} from '../web/submission-settings.js';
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
