import test from 'node:test';
import assert from 'node:assert/strict';
import {lifecycleMiniflareFixture} from './helpers/lifecycle-miniflare.mjs';
import {handleLms,dashboard,workspace} from '../cloudflare/lms.js';
import {responseFixture} from './helpers/assignment-responses.mjs';
test('written draft CAS, retry receipts, submitted snapshots and private feedback',async t=>{
 const f=await responseFixture(t);const {send,path,assignment,teacher,student}=f;
 const first={text:'First draft',expected_draft_revision:0,content_revision_id:assignment.content_revision_id,client_request_id:'first'};
 assert.deepEqual(await send('PUT',path,first),await send('PUT',path,first));
 await assert.rejects(send('PUT',path,{...first,text:'Different'}),{code:'IDEMPOTENCY_KEY_REUSED'});
 const race=await Promise.allSettled([f.save('Left',1),f.save('Right',1)]);assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
 const submitted=await send('POST',path+'/submit',{text:'Submitted writing',expected_draft_revision:2,content_revision_id:assignment.content_revision_id,client_request_id:'submit'});
 await f.save('Private draft after submit',3);
 const list=await send('GET','/api/teacher/assignments/'+assignment.id+'/written-responses',null,teacher);
 assert.equal(list.responses[0].submitted_text,'Submitted writing');assert.equal(list.responses[0].draft_text,undefined);
 const review='/api/teacher/written-responses/'+submitted.response.id;
 const fields={source_submission_revision:1,expected_edit_revision:0,feedback:'Good work',private_note:'Private teacher note',client_request_id:'review-save'};
 const saved=await send('POST',review+'/save',fields,teacher);assert.equal(saved.edit_revision,1);
 await assert.rejects(f.save('Locked draft',4),/changed|locked|constraint/i);
 assert.equal((await send('GET',path)).feedback.published_feedback,null);
 const publish={...fields,expected_edit_revision:1,client_request_id:'publish'};
 const publication=await send('POST',review+'/publish',publish,teacher);
 assert.deepEqual(await send('POST',review+'/publish',publish,teacher),publication);
 const publicView=await send('GET',path);assert.equal(publicView.feedback.published_feedback,'Good work');assert.equal(publicView.feedback.private_note,undefined);
 await assert.rejects(send('GET',review,null,student),{code:'FORBIDDEN'});
});
test('replacement release preserves started writing, mandatory moves everyone and copies remain singular',async t=>{
 const f=await responseFixture(t);const {assignment,send,teacher,student,newcomer}=f;
 await f.save('Started');
 const createPath='/api/assignments/'+assignment.id+'/replacements';
 const created=await send('POST',createPath,{client_request_id:'replacement'},teacher);
 assert.deepEqual(await send('POST',createPath,{client_request_id:'replacement'},teacher),created);
 const draft=await send('GET','/api/assignments/'+created.id,null,teacher);
 assert.equal(draft.content.description[0].text,'Original instructions');
 const preview=await send('GET','/api/assignments/'+created.id+'/replacements',null,teacher);
 assert.deepEqual(preview.counts,{submitted:0,in_progress:1,not_started:1});
 const body={expected_timing_revision:0,expected_group_revision:preview.group_revision,content_revision_id:draft.content_revision_id,replacement_policy:'accept_existing',client_request_id:'release'};
 const released=await send('POST','/api/assignments/'+created.id+'/release',body,teacher);
 assert.deepEqual(await send('POST','/api/assignments/'+created.id+'/release',body,teacher),released);
 assert.equal((await send('GET',f.path)).response_policy.applicable_assignment_id,assignment.id);
 assert.equal((await send('GET',f.path,null,newcomer)).response_policy.applicable_assignment_id,created.id);
 const newPath='/api/student/assignments/'+created.id+'/written-response';
 await assert.rejects(send('PUT',newPath,{text:'Wrong destination',expected_draft_revision:0,content_revision_id:draft.content_revision_id,client_request_id:'wrong'}),{code:'ASSIGNMENT_REPLACED'});
 await send('PUT',newPath,{text:'New starter',expected_draft_revision:0,content_revision_id:draft.content_revision_id,client_request_id:'new-start'},newcomer);
 const mandatory=await send('POST','/api/assignments/'+created.id+'/replacements',{client_request_id:'mandatory'},teacher);
 const next=await send('GET','/api/assignments/'+mandatory.id,null,teacher),p=await send('GET','/api/assignments/'+mandatory.id+'/replacements',null,teacher);
 await send('POST','/api/assignments/'+mandatory.id+'/release',{expected_timing_revision:0,expected_group_revision:p.group_revision,content_revision_id:next.content_revision_id,replacement_policy:'require_updated',client_request_id:'mandatory-release'},teacher);
 assert.equal((await send('GET',f.path)).response_policy.applicable_assignment_id,mandatory.id);
 assert.equal((await send('GET',f.path)).response.draft_text,'Started');
 const tree=await dashboard(f.env,teacher);assert.equal(tree.classes_teaching[0].units[0].content_items.length,1);assert.equal(tree.classes_teaching[0].units[0].content_items[0].replacement_children.length,2);
 const copy=await send('POST','/api/classes/c/copy',{name:'Copy',client_request_id:'copy'},teacher);
 assert.equal((await f.db.prepare('SELECT COUNT(*) n FROM assignments a JOIN units u ON u.id=a.unit_id WHERE u.class_id=?').bind(copy.id).first()).n,1);
 const copied=await f.db.prepare('SELECT a.* FROM assignments a JOIN units u ON u.id=a.unit_id WHERE u.class_id=?').bind(copy.id).first();assert.equal(copied.release_at,null);assert.equal(copied.replacement_group_id,null);
});

test('scheduled replacement stays inactive, source races have one winner and membership rejoin retains eligibility',async t=>{
 const f=await responseFixture(t);await f.save('Started before replacement');
 const child=await f.send('POST','/api/assignments/'+f.assignment.id+'/replacements',{client_request_id:'scheduled-create'},f.teacher);
 const draft=await f.send('GET','/api/assignments/'+child.id,null,f.teacher);
 const preview=await f.send('GET','/api/assignments/'+child.id+'/replacements',null,f.teacher);
 // Exercise the same stored cutover used by scheduled release, independent of wall-clock waiting.
 await f.run("UPDATE assignments SET replacement_policy='require_updated',release_at=?,replacement_effective_at=? WHERE id=?",Date.now()+86400000,Date.now()+86400000,child.id);
 assert.equal((await f.send('GET',f.path)).response_policy.applicable_assignment_id,f.assignment.id);
 await f.save('Still allowed',1);
 await f.run('DELETE FROM class_memberships WHERE user_id=?','student');await assert.rejects(f.send('GET',f.path),{code:'FORBIDDEN'});
 await f.run("INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES('rejoin','c','student@example.test','student',1)");
 assert.equal((await f.send('GET',f.path)).response_policy.applicable_assignment_id,f.assignment.id);
 await f.run('UPDATE assignments SET replacement_effective_at=1,release_at=1 WHERE id=?',child.id);
 await assert.rejects(f.save('Too late',2),{code:'ASSIGNMENT_REPLACED'});
 assert.equal((await f.send('GET',f.path)).response.draft_text,'Still allowed');
 await assert.rejects(f.run('DELETE FROM assignment_participation WHERE assignment_id=?',f.assignment.id),/permanent/);
});
test('deadline-closed writing remains reviewable and the lock survives reopening',async t=>{
 const f=await responseFixture(t,{video_response_required:true});await f.save('Partial writing');
 const submitted=await f.send('POST',f.path+'/submit',{text:'Partial writing',expected_draft_revision:1,content_revision_id:f.assignment.content_revision_id,client_request_id:'partial-submit'});
 const review='/api/teacher/written-responses/'+submitted.response.id+'/save';
 await assert.rejects(f.send('POST',review,{source_submission_revision:1,expected_edit_revision:0,feedback:'Premature review',client_request_id:'premature'},f.teacher),/MISSING_REQUIRED_RESPONSE/);
 await f.run('UPDATE assignments SET closes_at=? WHERE id=?',Date.now()-1000,f.assignment.id);
 const saved=await f.send('POST',review,{source_submission_revision:1,expected_edit_revision:0,feedback:'Partial credit',client_request_id:'partial-review'},f.teacher);
 assert.equal(saved.edit_revision,1);
 await f.run('UPDATE assignments SET closes_at=NULL WHERE id=?',f.assignment.id);
 assert.equal((await f.send('GET',f.path)).response_policy.can_respond,false);
});

test('first save versus release chooses one valid destination atomically',async t=>{
 const f=await responseFixture(t);await f.save('Existing participant');
 const child=await f.send('POST','/api/assignments/'+f.assignment.id+'/replacements',{client_request_id:'race-create'},f.teacher);
 const draft=await f.send('GET','/api/assignments/'+child.id,null,f.teacher),preview=await f.send('GET','/api/assignments/'+child.id+'/replacements',null,f.teacher);
 const [save,release]=await Promise.allSettled([
  f.send('PUT',f.path,{text:'First newcomer save',expected_draft_revision:0,content_revision_id:f.assignment.content_revision_id,client_request_id:'race-start'},f.newcomer),
  f.send('POST','/api/assignments/'+child.id+'/release',{expected_timing_revision:0,expected_group_revision:preview.group_revision,content_revision_id:draft.content_revision_id,replacement_policy:'accept_existing',client_request_id:'race-release'},f.teacher)
 ]);
 assert.equal(release.status,'fulfilled');
 const view=await f.send('GET',f.path,null,f.newcomer);
 assert.equal(view.response_policy.applicable_assignment_id,save.status==='fulfilled'?f.assignment.id:child.id);
 assert.equal(!!view.response,save.status==='fulfilled');
});
test('mandatory replacement permits exact pending-media materialization but rejects new historical intents',async t=>{
 const f=await responseFixture(t),id=f.assignment.id;
 await f.run("INSERT INTO media_workflows(id,owner_id,client_request_id,kind,assignment_id,destination_key,request_json,request_fingerprint,status,generation,expires_at,created_at,updated_at) VALUES('pending-workflow','student','pending-upload','submission',?,?,'{}','fingerprint','uploading',1,9999999999999,1,1)",id,'submission:'+id+':student');
 await f.run("INSERT INTO submission_intents(id,assignment_id,student_id,client_request_id,workflow_id,workflow_generation,source,status,submitted_at,created_at,updated_at) VALUES('pending-intent',?,'student','pending-final','pending-workflow',1,'manual','pending_media',1,1,1)",id);
 const child=await f.send('POST','/api/assignments/'+id+'/replacements',{client_request_id:'media-replace'},f.teacher);
 const draft=await f.send('GET','/api/assignments/'+child.id,null,f.teacher),preview=await f.send('GET','/api/assignments/'+child.id+'/replacements',null,f.teacher);
 await f.send('POST','/api/assignments/'+child.id+'/release',{expected_timing_revision:0,expected_group_revision:preview.group_revision,content_revision_id:draft.content_revision_id,replacement_policy:'require_updated',client_request_id:'media-release'},f.teacher);
 await f.run("INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,created_at) VALUES('finished-video','student','submission','finished-key','video.webm','video/webm',20,1)");
 await f.run("UPDATE submission_intents SET selected_asset_id='finished-video',status='ready' WHERE id='pending-intent'");
 assert.equal((await f.db.prepare("SELECT status FROM submission_intents WHERE id='pending-intent'").first()).status,'ready');
 await assert.rejects(f.run("UPDATE submission_intents SET client_request_id='new-final' WHERE id='pending-intent'"),/ASSIGNMENT_REPLACED/);
 await assert.rejects(f.run("UPDATE media_workflows SET generation=2 WHERE id='pending-workflow'"),/ASSIGNMENT_REPLACED/);
 await assert.rejects(f.run("INSERT INTO submission_intents(id,assignment_id,student_id,client_request_id,selected_asset_id,source,status,submitted_at,created_at,updated_at) VALUES('late',?,'newcomer','late-final','finished-video','manual','ready',1,1,1)",id),/ASSIGNMENT_REPLACED/);
 assert.equal((await f.send('GET',f.path)).response_policy.complete,false);
});

test('video review source fencing includes submitted writing and rejects a stale bundle before locking',async t=>{
 const f=await responseFixture(t,{video_response_required:true});await f.save('Written part');
 await f.send('POST',f.path+'/submit',{text:'Written part',expected_draft_revision:1,content_revision_id:f.assignment.content_revision_id,client_request_id:'bundle-text'});
 await f.run("INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,metadata_json,created_at) VALUES('bundle-video','student','submission','bundle-key','video.webm','video/webm',20,'{\"duration\":5}',1)");
 await f.run("INSERT INTO submissions(id,assignment_id,participant_id,asset_id,render_key,created_at) VALUES('bundle-review',?,'student','bundle-video','initial',1)",f.assignment.id);
 const path='/api/teacher/reviews/bundle-review/start';
 await assert.rejects(f.send('POST',path,{protocol_version:2,client_request_id:'stale-bundle',source_asset_id:'bundle-video',expected_written_revision:0},f.teacher),/writing changed/);
 assert.equal((await f.db.prepare("SELECT in_progress_locked FROM submissions WHERE id='bundle-review'").first()).in_progress_locked,0);
 const receipt=await f.send('POST',path,{protocol_version:2,client_request_id:'current-bundle',source_asset_id:'bundle-video',expected_written_revision:1},f.teacher);
 assert.equal(receipt.started,true);
 await assert.rejects(f.save('Too late',2),{code:'SUBMISSION_LOCKED'});
});
