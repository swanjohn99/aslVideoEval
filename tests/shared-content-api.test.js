import test from 'node:test';
import assert from 'node:assert/strict';
import {lifecycleMiniflareFixture} from './helpers/lifecycle-miniflare.mjs';
import {handleLms,dashboard,workspace} from '../cloudflare/lms.js';
import {sharedContentEnvironment,revisionFence,contentBatch,resolveAuthoredRevision,resolveAuthoredRevisions,sharedContentRoute} from '../cloudflare/shared-content.js';
import {authorizedAttachment} from '../cloudflare/rich-text-attachments.js';
import {isInstructionalObject,isLibraryObject} from '../cloudflare/video-retention.js';
import {startStudentTimedAttempt} from '../cloudflare/student-submissions.js';
async function fixture(t){
 const app=await lifecycleMiniflareFixture({sharedContent:true});t.after(()=>app.close());const db=app.db;
 const run=(sql,...args)=>db.prepare(sql).bind(...args).run();
 for(const who of ['teacher','student','other'])await run('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)',who,who+'@example.test',who,'s','h',1,1);
 await run("INSERT INTO classes(id,name,owner_id,created_at) VALUES('class','Class','teacher',1)");
 await run("INSERT INTO units(id,class_id,title,position) VALUES('unit','class','Unit',0)");
 await run("INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES('member','class','student@example.test','student',1)");
 await run("INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,metadata_json,created_at) VALUES('media','teacher','assignment','media-key','video.mp4','video/mp4',10,'{\"duration\":10}',1)");
 const env={DB:db},teacher={id:'teacher'},student={id:'student'};
 const send=async(method,path,body,actor=teacher)=>handleLms(new Request('https://test.example'+path,{method,...(body?{body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}:{})}),env,actor,path);
 const content=(title='Original',assignment={})=>({title,description:[{type:'text',text:title}],asset_id:'media',assignment:{extra_time_seconds:null,max_attempts:1,questions:[],...assignment}});
 const library=async(name='library',type='assignment',data=content())=>(await (await send('POST','/api/teaching-library',{id:name,library_type:type,content:data})).json());
 const create=async(key,source,extra={})=>(await (await send('POST','/api/assignments',{unit_id:'unit',client_creation_id:key,...(source?{source}:{content:content()}),...extra})).json());
 return {db,run,env,send,teacher,student,content,library,create};
}
test('effective revisions, cross-type contracts, atomic creation retries and destination ownership',async t=>{
 const f=await fixture(t);const {db,send,content,library,create}=f;
 const source=await library('library','assignment',content('Original',{questions:[{at_seconds:0,question_type:'open_ended',prompt:'Question'}]})),selection={mode:'link',library_id:source.id,revision_id:source.content_revision_id};
 const linked=await create('linked',selection),copied=await create('copy',{...selection,mode:'copy'});
 assert.equal(linked.reuse_mode,'link');assert.equal(copied.reuse_mode,'copy');assert.equal(copied.library_id,source.id);
 assert.equal((await create('linked',selection)).id,linked.id);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM assignments').first()).n,2);
 await assert.rejects(create('linked',null),{status:409});
 const edited=await (await send('PATCH','/api/teaching-library/library',{content:content('New'),content_revision_id:source.content_revision_id})).json();
 assert.equal((await (await send('GET','/api/assignments/'+linked.id)).json()).content.title,'New');
 assert.equal((await (await send('GET','/api/assignments/'+copied.id)).json()).content.title,'Original');
 await assert.rejects(create('stale',selection),{status:409});
 await assert.rejects(send('PATCH','/api/teaching-library/library',{content:content('stale'),content_revision_id:source.content_revision_id}),{status:409});
 await db.prepare('INSERT INTO teaching_library_entries(id,owner_id,library_type,current_revision_id,created_at,updated_at) VALUES(?,?,?,?,?,?)').bind('projected-lesson','teacher','unit',source.content_revision_id,1,1).run();
 await assert.rejects(create('projected-assignment',{mode:'copy',library_id:'projected-lesson',revision_id:source.content_revision_id}),{status:400});
 const lessonLibrary=await library('lesson-source','unit',content('Lesson',{extra_time_seconds:10,questions:[{at_seconds:0,question_type:'open_ended',prompt:'Ignored'}]}));
 await assert.rejects(create('lesson-as-assignment',{mode:'link',library_id:lessonLibrary.id,revision_id:lessonLibrary.content_revision_id}),{status:400});
 const saved=await (await send('PUT','/api/units/unit/lessons',{revision:0,lessons:[{id:'lesson',source:{mode:'link',library_id:lessonLibrary.id,revision_id:lessonLibrary.content_revision_id}}]})).json();
 assert.equal(saved.lessons[0].content.title,'Lesson');assert.equal(saved.lessons[0].content.assignment,undefined);
 await assert.rejects(send('PUT','/api/units/unit/lessons',{revision:0,lessons:[]}),{status:409});
 await send('POST','/api/unit-library/from-class/unit',{id:'captured'});
 const captured=await (await send('GET','/api/unit-library')).json();
 assert.equal(captured.entries[0].items.length,3);
 await assert.rejects(send('POST','/api/assignments',{unit_id:'unit',client_creation_id:'foreign',source:{mode:'link',library_id:'library',revision_id:edited.content_revision_id}},{id:'other'}),{status:403});
 const before=(await db.prepare('SELECT COUNT(*) n FROM authored_revisions').first()).n;
 await assert.rejects(create('invalid',null,{content:content('Bad',{questions:[{at_seconds:0,question_type:'multiple_choice',prompt:'Bad',options:['one'],correct_option:0}]})}),{status:400});
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM authored_revisions').first()).n,before);
 await db.prepare('UPDATE assignments SET archived_at=1 WHERE id=?').bind(copied.id).run();
 await assert.rejects(send('GET','/api/assignments/'+copied.id),{status:403});
 await db.prepare('UPDATE classes SET starts_at=1,ends_at=?').bind(Date.now()+86400000).run();
 await db.prepare('UPDATE assignments SET release_at=?,schedule_starts_at=? WHERE id=?').bind(Date.now()+60000,Date.now()+60000,linked.id).run();
 await assert.rejects(send('GET','/api/assignments/'+linked.id,null,{id:'student'}),{status:403});
});
test('quiz response fences roll back failures, accepted answers lock links, Save pins only locked assignments',async t=>{
 const {db,run,send,student,content,library,create}=await fixture(t);
 const quiz=title=>content(title,{questions:[{at_seconds:0,question_type:'open_ended',prompt:'Explain'}]});
 const original=await library('quiz','assignment',quiz('First'));
 const selection={mode:'link',library_id:'quiz',revision_id:original.content_revision_id};
 const locked=await create('locked',selection),unlocked=await create('unlocked',selection);
 await run('UPDATE classes SET starts_at=1,ends_at=?',Date.now()+86400000);await run('UPDATE assignments SET release_at=-1');
 const getQuiz=async a=>(await (await send('GET','/api/assignments/'+a.id+'/quiz',null,student)).json());
 const oldQuiz=await getQuiz(locked);
 const edited=await (await send('PATCH','/api/teaching-library/quiz',{content:quiz('Second'),content_revision_id:original.content_revision_id})).json();
 await assert.rejects(send('POST','/api/assignments/'+locked.id+'/quiz/answers',{question_id:oldQuiz.questions[0].id,answer:'old',content_revision_id:oldQuiz.content_revision_id},student),{status:409});
 assert.equal(await db.prepare("SELECT * FROM media_replacement_locks WHERE destination_key=?").bind('assignment:'+locked.id).first(),null);
 const current=await getQuiz(locked);
 await assert.rejects(send('POST','/api/assignments/'+locked.id+'/quiz/answers',{question_id:current.questions[0].id,answer:'',content_revision_id:current.content_revision_id},student),{status:400});
 await send('POST','/api/assignments/'+locked.id+'/quiz/answers',{question_id:current.questions[0].id,answer:'accepted',content_revision_id:current.content_revision_id},student);
 assert.equal((await db.prepare('SELECT library_id FROM assignments WHERE id=?').bind(locked.id).first()).library_id,'quiz');
 await send('PATCH','/api/teaching-library/quiz',{tags:['changed'],favorite:true});
 assert.equal((await db.prepare('SELECT library_id FROM assignments WHERE id=?').bind(locked.id).first()).library_id,'quiz');
 const impact=await (await send('GET','/api/teaching-library/quiz/edit-impact')).json();
 await send('PATCH','/api/teaching-library/quiz',{content:quiz('Third'),content_revision_id:edited.content_revision_id,edit_impact_token:impact.token});
 const pinned=await db.prepare('SELECT * FROM assignments WHERE id=?').bind(locked.id).first();
 assert.equal(pinned.library_id,null);assert.equal(pinned.pinned_revision_id,edited.content_revision_id);
 const successor=await db.prepare('SELECT * FROM assignments WHERE replaces_assignment_id=?').bind(locked.id).first();
 assert.equal(successor.library_id,'quiz');assert.equal(successor.replacement_policy,'accept_existing');
 assert.equal((await (await send('GET','/api/assignments/'+unlocked.id)).json()).content.title,'Third');
 assert.equal((await getQuiz(unlocked)).answered_question_ids.length,0);
 assert.equal((await getQuiz(locked)).answered_question_ids.length,1);
});
test('Library save confirms affected units and allocates the new version only to students who have not started',async t=>{
 const {db,run,send,student,content,library,create}=await fixture(t);
 await run("INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES('newcomer','newcomer@example.test','Newcomer','s','h',1,1)");
 await run("INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES('new-member','class','newcomer@example.test','newcomer',1)");
 const source=await library('active','assignment',content('First'));
 const placed=await create('active',{mode:'link',library_id:source.id,revision_id:source.content_revision_id});
 await run('UPDATE classes SET starts_at=1,ends_at=?',Date.now()+86400000);
 await run('UPDATE assignments SET release_at=-1 WHERE id=?',placed.id);
 await run('INSERT INTO assignment_participation VALUES(?,?,1,?)',placed.id,student.id,'writing');
 await run("INSERT INTO media_replacement_locks VALUES(?,1,'writing',?)",'assignment:'+placed.id,student.id);
 const impact=await (await send('GET','/api/teaching-library/active/edit-impact')).json();
 assert.deepEqual(impact.assignments.map(row=>row.unit_title),['Unit']);
 await assert.rejects(send('PATCH','/api/assignments/'+placed.id,{content:content('Class edit'),content_revision_id:source.content_revision_id}),{status:409});
 await assert.rejects(send('POST','/api/assignments/'+placed.id+'/replacements',{client_request_id:'manual-link'}),{status:409});
 await assert.rejects(send('PATCH','/api/teaching-library/active',{content:content('Second'),content_revision_id:source.content_revision_id}),{status:409});
 await assert.rejects(send('PATCH','/api/teaching-library/active',{content:content('Second'),content_revision_id:source.content_revision_id,edit_impact_token:'stale'}),{status:409});
 await send('PATCH','/api/teaching-library/active',{content:content('Second'),content_revision_id:source.content_revision_id,edit_impact_token:impact.token});
 const next=await db.prepare('SELECT id,library_id FROM assignments WHERE replaces_assignment_id=?').bind(placed.id).first();
 assert.equal(next.library_id,'active');
 assert.equal((await (await send('GET','/api/assignments/'+placed.id)).json()).content.title,'First');
 assert.equal((await (await send('GET','/api/assignments/'+next.id)).json()).content.title,'Second');
 const {replacementPolicy}=await import('../cloudflare/assignment-replacements.js');
 assert.equal((await replacementPolicy({DB:db},placed.id,student.id)).applicable_assignment_id,placed.id);
 assert.equal((await replacementPolicy({DB:db},next.id,'newcomer')).applicable_assignment_id,next.id);
});
test('Library deletion pins locked placements, deletes linked lessons and discussions, and returns actual counts',async t=>{
 const {db,run,send,content,library,create}=await fixture(t);
 const source=await library(),selection={mode:'link',library_id:'library',revision_id:source.content_revision_id};
 const locked=await create('locked',selection),unlocked=await create('unlocked',selection);
 await run("INSERT INTO media_replacement_locks VALUES(?,1,'test','student')",'assignment:'+locked.id);
 await assert.rejects(send('PUT','/api/units/unit/lessons',{revision:0,lessons:[{id:'lesson',source:selection}]}),{status:400});
 await run("INSERT INTO unit_library_entries(id,owner_id,title,created_at,updated_at) VALUES('composition','teacher','Unit',1,1)");
 await run("INSERT INTO unit_library_items(id,unit_entry_id,child_entry_id,position) VALUES('item','composition','library',0)");
 const impact=await (await send('GET','/api/teaching-library/library/impact')).json();assert.deepEqual(impact,{pinned_assignments:1,deleted_assignments:1,deleted_lessons:0});
 const result=await (await send('DELETE','/api/teaching-library/library')).json();assert.deepEqual(result,{ok:true,...impact});
 assert.equal((await db.prepare("SELECT revision FROM unit_library_entries WHERE id='composition'").first()).revision,2);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM unit_library_items').first()).n,0);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM unit_content_order WHERE item_id=?').bind(unlocked.id).first()).n,0);
 assert.equal((await (await send('GET','/api/assignments/'+locked.id)).json()).content.title,'Original');
});
test('Unit Library and class copies share revisions, documents, questions and media with independent placements',async t=>{
 const {db,run,send,library,create}=await fixture(t);
 const source=await library(),selection={mode:'link',library_id:'library',revision_id:source.content_revision_id};const original=await create('linked',selection);
 await assert.rejects(send('PUT','/api/units/unit/lessons',{revision:0,lessons:[{id:'lesson',source:selection}]}),{status:400});
 await run("INSERT INTO unit_library_entries(id,owner_id,title,created_at,updated_at) VALUES('composition','teacher','Unit',1,1)");
 await run("INSERT INTO unit_library_items(id,unit_entry_id,child_entry_id,position) VALUES('item','composition','library',0)");
 await send('POST','/api/unit-library/composition/insert',{unit_id:'unit'});
 const independent=await db.prepare('SELECT * FROM assignments WHERE id<>?').bind(original.id).first();assert.equal(independent.library_id,null);assert.equal(independent.pinned_revision_id,source.content_revision_id);
 const copied=await (await send('POST','/api/classes/class/copy',{client_request_id:'copy',name:'Copied class'})).json();
 const invitations=(await db.prepare("SELECT class_id,code FROM class_invitations WHERE class_id IN ('class',?)").bind(copied.id).all()).results;
 assert.equal(invitations.length,2);assert.notEqual(invitations[0].code,invitations[1].code);
 const copies=(await db.prepare('SELECT a.* FROM assignments a JOIN units u ON u.id=a.unit_id WHERE u.class_id=?').bind(copied.id).all()).results;
 assert.equal(copies.length,2);assert.ok(copies.every(a=>a.library_id===null&&a.pinned_revision_id===source.content_revision_id));
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM authored_revisions').first()).n,1);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM rich_text_documents').first()).n,1);
});
test('timed start rejects stale revisions without a lock or attempt and locks successful acceptance',async t=>{
 const {db,run,env,student,content,library,create,send}=await fixture(t);
 const source=await library('timed','assignment',content('Timed',{extra_time_seconds:5,max_attempts:2}));
 const placement=await create('timed',{mode:'link',library_id:'timed',revision_id:source.content_revision_id});await run('UPDATE classes SET starts_at=1,ends_at=?',Date.now()+86400000);await run('UPDATE assignments SET release_at=-1');
 const next=await (await send('PATCH','/api/teaching-library/timed',{content:content('New timed',{extra_time_seconds:10,max_attempts:2}),content_revision_id:source.content_revision_id})).json();
 const body={protocol_version:2,client_request_id:'attempt',assignment_id:placement.id,content_revision_id:source.content_revision_id};
 await assert.rejects(startStudentTimedAttempt(env,student,body),{status:409});
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM evaluation_attempts').first()).n,0);assert.equal((await db.prepare('SELECT COUNT(*) n FROM media_replacement_locks').first()).n,0);
 await startStudentTimedAttempt(env,student,{...body,content_revision_id:next.content_revision_id});
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM media_replacement_locks').first()).n,1);
});

test('resolved dashboard, Studio, attachment authorization and retention follow heads and preserve copies',async t=>{
 const {db,run,env,send,teacher,student,content,library,create}=await fixture(t);
 await run("INSERT INTO rich_text_attachments(id,owner_id,object_key,filename,size,created_at,ready) VALUES('attachment:11111111-1111-4111-8111-111111111111','teacher','attachment-key','file.txt',1,1,1)");
 const data=content();data.description=[{type:'attachment',id:'attachment:11111111-1111-4111-8111-111111111111',name:'file.txt',size:1,created_at:1}];
 const source=await library('library','assignment',data),selection={mode:'link',library_id:'library',revision_id:source.content_revision_id};
 const linked=await create('linked',selection),copy=await create('copy',{...selection,mode:'copy'});
 await run('UPDATE classes SET starts_at=1,ends_at=?',Date.now()+86400000);await run('UPDATE assignments SET release_at=-1');
 assert.ok(await authorizedAttachment(env,student,'attachment:11111111-1111-4111-8111-111111111111'));
 const next=content('New');next.asset_id=null;
 await send('PATCH','/api/teaching-library/library',{content:next,content_revision_id:source.content_revision_id});
 const portal=await dashboard(env,teacher),assignments=portal.classes_teaching[0].units[0].assignments;
 assert.equal(assignments.find(a=>a.id===linked.id).content.title,'New');assert.equal(assignments.find(a=>a.id===copy.id).content.title,'Original');
 const studio=await workspace(env,student,'participating');assert.equal(studio.state.assignments.find(a=>a.id===linked.id).content.title,'New');
 assert.ok(await authorizedAttachment(env,student,'attachment:11111111-1111-4111-8111-111111111111'));assert.equal(await isLibraryObject(env,'media-key'),false);assert.equal(await isInstructionalObject(env,'media-key'),true);
 await send('DELETE','/api/assignments/'+copy.id);
 assert.equal(await authorizedAttachment(env,student,'attachment:11111111-1111-4111-8111-111111111111'),null);assert.equal(await isInstructionalObject(env,'media-key'),false);
});
test('simultaneous creation retries make one placement and response versus Library Save has one revision winner',async t=>{
 const {db,run,env,send,student,content,library,create}=await fixture(t);
 const retries=await Promise.all([create('same'),create('same')]);assert.equal(retries[0].id,retries[1].id);
 const source=await library('race','assignment',content('Old',{questions:[{at_seconds:0,question_type:'open_ended',prompt:'Explain'}]}));
 const placement=await create('race',{mode:'link',library_id:'race',revision_id:source.content_revision_id});
 await run('UPDATE classes SET starts_at=1,ends_at=?',Date.now()+86400000);await run('UPDATE assignments SET release_at=-1');
 const quiz=await (await send('GET','/api/assignments/'+placement.id+'/quiz',null,student)).json();
 const [answer,save]=await Promise.allSettled([
  send('POST','/api/assignments/'+placement.id+'/quiz/answers',{question_id:quiz.questions[0].id,answer:'response',content_revision_id:quiz.content_revision_id},student),
  send('PATCH','/api/teaching-library/race',{content:content('New'),content_revision_id:source.content_revision_id})
 ]);
 assert.equal(save.status,'fulfilled');
 const row=await db.prepare('SELECT * FROM assignments WHERE id=?').bind(placement.id).first(),answers=await db.prepare('SELECT COUNT(*) n FROM quiz_answers WHERE assignment_id=?').bind(placement.id).first();
 if(answer.status==='fulfilled'){assert.equal(row.library_id,null);assert.equal(row.pinned_revision_id,source.content_revision_id);assert.equal(answers.n,1);}
 else {assert.equal(answer.reason.status,409);assert.equal(row.library_id,'race');assert.equal(answers.n,0);assert.equal(await db.prepare('SELECT 1 FROM media_replacement_locks WHERE destination_key=?').bind('assignment:'+placement.id).first(),null);}
 // A failed guarded imported-response transaction cannot leave a response lock.
 const shared=await sharedContentEnvironment(env);
 await assert.rejects(contentBatch(shared,[revisionFence(shared,placement.id,'stale'),db.prepare("INSERT INTO media_replacement_locks VALUES(?,1,'import','teacher')").bind('assignment:failed')]),{status:409});
 assert.equal(await db.prepare("SELECT 1 FROM media_replacement_locks WHERE destination_key='assignment:failed'").first(),null);
});
test('direct assignment content saves quiz settings atomically and media attachments advance revision under the lock fence',async t=>{
 const {db,run,env,send,content,create}=await fixture(t);
 const data=content('Imported quiz',{questions:[{at_seconds:1,question_type:'multiple_choice',prompt:'Choose',options:['A','B'],correct_option:1}]});
 const created=await create('quiz-save',null,{content:data});assert.equal(created.content.assignment.questions.length,1);assert.equal(created.content.assignment.video_response_required,false);
 assert.equal((await create('quiz-save',null,{content:data})).id,created.id);
 const regular=await create('regular');
 await run("INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,metadata_json,created_at) VALUES('media2','teacher','reference','media2-key','video.mp4','video/mp4',10,'{\"duration\":10}',1)");
 env.VIDEOS={head:async()=>({size:10})};
 const result=await (await send('POST','/api/media/attachments',{kind:'assignment',assignment_id:regular.id,asset_id:'media2',content_revision_id:regular.content_revision_id})).json();
 assert.notEqual(result.content_revision_id,regular.content_revision_id);
 const saved=await (await send('GET','/api/assignments/'+regular.id)).json();assert.equal(saved.content.asset_id,'media2');
 await assert.rejects(send('POST','/api/media/attachments',{kind:'assignment',assignment_id:regular.id,asset_id:'media',content_revision_id:regular.content_revision_id}),{status:409});
 await run("INSERT INTO media_replacement_locks VALUES(?,1,'test','student')",'assignment:'+regular.id);
 await assert.rejects(send('POST','/api/media/attachments',{kind:'assignment',assignment_id:regular.id,asset_id:'media',content_revision_id:saved.content_revision_id}),{status:409});
});
test('teacher-imported response insertion locks only a successful revision-fenced acceptance',async t=>{
 const {db,run,env,content,library,create,send}=await fixture(t);
 const source=await library(),placement=await create('import',{mode:'link',library_id:'library',revision_id:source.content_revision_id});
 await run("INSERT INTO uploads(id,owner_id,kind,assignment_id,asset_id,object_key,multipart_id,filename,mime,size,metadata_json,created_at) VALUES('inbox','teacher','assignment_inbox',?,'media','inbox-key','multipart','response.mp4','video/mp4',10,'{}',1)",placement.id);
 const edited=await (await send('PATCH','/api/teaching-library/library',{content:content('Edited'),content_revision_id:source.content_revision_id})).json();
 const shared=await sharedContentEnvironment(env),response=()=>db.prepare("INSERT INTO assignment_inbox_reviews(id,assignment_id,teacher_id,filename,asset_id,render_key,created_at) VALUES('inbox',?,'teacher','response.mp4','media','initial',1)").bind(placement.id);
 await assert.rejects(contentBatch(shared,[revisionFence(shared,placement.id,source.content_revision_id),response()]),{status:409});
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM assignment_inbox_reviews').first()).n,0);assert.equal((await db.prepare('SELECT COUNT(*) n FROM media_replacement_locks').first()).n,0);
 await contentBatch(shared,[revisionFence(shared,placement.id,edited.content_revision_id),response()]);
 assert.equal((await db.prepare('SELECT library_id FROM assignments WHERE id=?').bind(placement.id).first()).library_id,'library');
 await send('PATCH','/api/teaching-library/library',{content:content('After import'),content_revision_id:edited.content_revision_id});
 assert.equal((await db.prepare('SELECT pinned_revision_id FROM assignments WHERE id=?').bind(placement.id).first()).pinned_revision_id,edited.content_revision_id);
});

test('new lessons save authored content, unchanged placements and privacy, and pending media attaches to a revision',async t=>{
 const {db,send,library}=await fixture(t);
 const route='/api/units/unit/lessons';
 const source=await library('linked-source','unit');
 const description=[{type:'text',text:'Read this'}];
 const saved=await (await send('PUT',route,{revision:0,lessons:[
  {id:'text',content:{title:'Text lesson',description,asset_id:null}},
  {id:'video',content:{title:'Video lesson',description:[],asset_id:null},pending_job_id:'queued-video'},
  {id:'linked',source:{mode:'link',library_id:source.id,revision_id:source.content_revision_id}}
 ]})).json();
 assert.equal(saved.revision,1);
 const read=await (await send('GET',route)).json();
 const [textLesson,videoLesson,linkedLesson]=read.lessons;
 assert.equal(textLesson.content.title,'Text lesson');
 assert.deepEqual(textLesson.content.description,description);
 assert.equal(videoLesson.pending_job_id,'queued-video');
 assert.equal(linkedLesson.reuse_mode,'link');
 const edited=await (await send('PUT',route,{revision:1,lessons:[
  {id:'text',content_revision_id:textLesson.content_revision_id,content:{...textLesson.content,title:'Renamed'}},
  {id:'video',content_revision_id:videoLesson.content_revision_id,comments_private:true},
  {id:'linked',content_revision_id:linkedLesson.content_revision_id}
 ]})).json();
 assert.equal(edited.lessons[0].content.title,'Renamed');
 assert.equal(edited.lessons[1].content_revision_id,videoLesson.content_revision_id);
 assert.equal(edited.lessons[2].reuse_mode,'link');
 assert.equal(edited.lessons[2].content_revision_id,linkedLesson.content_revision_id);
 const synced=await (await send('PATCH',route+'/video/media',{job_id:'queued-video',asset_id:'media'})).json();
 assert.notEqual(synced.content_revision_id,videoLesson.content_revision_id);
 const after=await (await send('GET',route)).json();
 assert.equal(after.unit.revision,3);
 assert.equal(after.lessons[1].asset_id,'media');
 assert.equal(after.lessons[1].content.asset_id,'media');
 assert.equal(after.lessons[1].pending_job_id,null);
 assert.equal(after.lessons[1].comments_private,true);
 const retry=await (await send('PATCH',route+'/video/media',{job_id:'queued-video',asset_id:'media'})).json();
 assert.equal(retry.already_synced,true);
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM assets').first()).n,1);
 await assert.rejects(send('PATCH',route+'/video/media',{job_id:'superseded',asset_id:'media'}),{status:409});
 await assert.rejects(send('PUT',route,{revision:2,lessons:[]}),{status:409});
});

test('unchanged normalized descriptions reuse documents across title, settings and undone edits; quizzes allow twelve choices',async t=>{
 const {send,content,library,create}=await fixture(t);
 const original=await library('document-source','assignment',content('Original'));
 const savedContent={...content('Renamed'),description:original.content.description,assignment:{max_attempts:2}};
 const renamed=await (await send('PATCH','/api/teaching-library/document-source',{content_revision_id:original.content_revision_id,content:savedContent})).json();
 assert.equal(renamed.rich_text_document_id,original.rich_text_document_id);
 const changed=await (await send('PATCH','/api/teaching-library/document-source',{content_revision_id:renamed.content_revision_id,content:content('Changed')})).json();
 assert.notEqual(changed.rich_text_document_id,original.rich_text_document_id);
 const undone=await (await send('PATCH','/api/teaching-library/document-source',{content_revision_id:changed.content_revision_id,content:savedContent})).json();
 assert.equal(undone.rich_text_document_id,original.rich_text_document_id);
 const options=Array.from({length:12},(_,i)=>'Choice '+i);
 const quiz=content('Quiz',{questions:[{at_seconds:0,question_type:'multiple_choice',prompt:'Choose',options,correct_option:11}]});
 const assignment=await create('twelve-choices',null,{content:quiz});
 assert.equal(assignment.content.assignment.questions[0].options.length,12);
 await assert.rejects(create('too-many',null,{content:{...quiz,assignment:{questions:[{...quiz.assignment.questions[0],options:[...options,'extra']}]}}}),{status:400});
});

test('bulk authored resolution preserves ordering and student redaction with bounded reads',async t=>{
 const f=await fixture(t);
 const source=await f.library('bulk-source','assignment',f.content('Bulk quiz',{questions:[{at_seconds:0,question_type:'multiple_choice',prompt:'Choose',options:['A','B'],correct_option:1}]}));
 const linked={library_id:source.id};
 const copied={pinned_revision_id:source.content_revision_id};
 const teacherExpected=await resolveAuthoredRevision(f.env,linked);
 const studentExpected=await resolveAuthoredRevision(f.env,copied,'assignment',true);
 let reads=0;
 const counted={rawContentDB:{prepare(sql){reads++;return f.db.prepare(sql);}}};
 const placements=Array.from({length:1500},(_,i)=>i%2?copied:linked);
 const bulk=await resolveAuthoredRevisions(counted,placements);
 assert.equal(reads,3,'repeated revisions and library IDs must be deduplicated');
 assert.equal(bulk.length,1500);
 assert.deepEqual(bulk[0],teacherExpected);
 assert.deepEqual(bulk[1],await resolveAuthoredRevision(f.env,copied));
 assert.deepEqual((await resolveAuthoredRevisions(counted,[copied],'assignment',true))[0],studentExpected);
 assert.equal(Object.hasOwn(studentExpected.content.assignment.questions[0],'correct_option'),false);
 await assert.rejects(resolveAuthoredRevisions(counted,[{pinned_revision_id:'missing'}]),{status:409});
 const ids=Array.from({length:750},(_,i)=>'bulk-revision-'+i);
 const queries=[];
 const simulated={rawContentDB:{prepare(sql){return {bind(value){return {async all(){
  const requested=JSON.parse(value);queries.push(requested.length);
  assert.ok(requested.length<=100);
  return {results:requested.map(id=>({id,title:id,content_json:'[]',assignment_settings_json:'{}',rich_text_document_id:id,video_asset_id:null,quiz_set_id:null}))};
 }}}}}}};
 const many=await resolveAuthoredRevisions(simulated,ids.map(pinned_revision_id=>({pinned_revision_id})),'lesson');
 assert.equal(queries.length,8);
 assert.deepEqual(many.map(r=>r.content_revision_id),ids);
});

test('library listings batch mixed authored revisions and nested children without changing their projections',async t=>{
 const f=await fixture(t);
 const quiz=await f.library('listing-quiz','assignment',f.content('Quiz',{questions:[
  {at_seconds:1,question_type:'multiple_choice',prompt:'Choose',options:['A','B'],correct_option:1},
  {at_seconds:2,question_type:'open_ended',prompt:'Explain'}
 ]}));
 await f.library('listing-lesson','unit',f.content('Lesson'));
 await f.library('listing-plain','assignment',f.content('Plain'));
 await f.run("UPDATE teaching_library_entries SET updated_at=CASE id WHEN 'listing-lesson' THEN 3 WHEN 'listing-quiz' THEN 2 ELSE 1 END, tags_json='[\"practice\"]',favorite=1 WHERE owner_id='teacher'");
 await f.run("INSERT INTO teaching_library_entries(id,owner_id,library_type,current_revision_id,created_at,updated_at) VALUES('listing-alias','teacher','assignment',?,1,0)",quiz.content_revision_id);
 for(const [id,owner,stamp] of [['unit-a','teacher',3],['unit-b','teacher',2],['unit-empty','teacher',1],['unit-other','other',4]]){
  await f.run('INSERT INTO unit_library_entries(id,owner_id,title,tags_json,created_at,updated_at) VALUES(?,?,?,?,?,?)',id,owner,id,'["unit-tag"]',stamp,stamp);
 }
 for(const [parent,child,position] of [['unit-a','listing-lesson',0],['unit-a','listing-quiz',1],['unit-b','listing-quiz',0],['unit-b','listing-alias',1],['unit-b','listing-plain',2]]){
  await f.run('INSERT INTO unit_library_items(id,unit_entry_id,child_entry_id,position) VALUES(?,?,?,?)',parent+':'+position,parent,child,position);
 }
 const queries=[];
 const env={sharedContent:true,rawContentDB:{prepare(sql){queries.push(sql);return f.db.prepare(sql);}}};
 const get=async path=>(await sharedContentRoute(new Request('https://test.example'+path),env,f.teacher,path)).json();
 const listed=await get('/api/teaching-library');
 assert.equal(queries.length,3,'one listing, one revision batch and one quiz batch');
 assert.deepEqual(listed.entries.map(e=>e.id),['listing-lesson','listing-quiz','listing-plain','listing-alias']);
 for(const entry of listed.entries){
  const expected=await resolveAuthoredRevision(f.env,{library_id:entry.id},entry.library_type==='assignment'?'assignment':'lesson');
  assert.deepEqual(entry.content,expected.content);
  assert.deepEqual(entry.source,expected.source);
  assert.equal(entry.revision,expected.content_revision_id);
  assert.equal(typeof entry.favorite,'boolean');
 }
 assert.equal(listed.entries[0].content.assignment,undefined);
 assert.deepEqual(listed.entries[0].assignment,{});
 assert.deepEqual(listed.entries[1].assignment.questions.map(q=>q.prompt),['Choose','Explain']);
 assert.equal(listed.entries[1].assignment.questions[0].correct_option,1);
 assert.deepEqual(listed.entries[1].tags,['practice']);
 queries.length=0;
 const nested=await get('/api/unit-library');
 assert.equal(queries.length,4,'one parent listing, one child batch, one revision batch and one quiz batch');
 assert.deepEqual(nested.entries.map(e=>e.id),['unit-a','unit-b','unit-empty']);
 assert.deepEqual(nested.entries.map(e=>e.items.map(c=>c.id)),[['listing-lesson','listing-quiz'],['listing-quiz','listing-alias','listing-plain'],[]]);
 for(const parent of nested.entries){
  assert.deepEqual(parent.tags,['unit-tag']);
  for(const child of parent.items){
   const expected=listed.entries.find(e=>e.id===child.id);
   assert.deepEqual(child.content,expected.content);
   assert.deepEqual(child.tags,expected.tags);
   assert.equal(typeof child.favorite,'number');
   assert.equal(Object.hasOwn(child,'unit_entry_id'),false);
   assert.equal(Object.hasOwn(child,'revision'),false);
  }
 }
 queries.length=0;
 assert.deepEqual(await get('/api/teaching-library/listing-quiz'),listed.entries[1]);
 assert.equal(queries.length,3);
 queries.length=0;
 const empty=await sharedContentRoute(new Request('https://test.example/api/teaching-library'),env,{id:'other'},'/api/teaching-library');
 assert.deepEqual(await empty.json(),{entries:[]});
 assert.equal(queries.length,1);
});

test('dashboard batches replacement heads, student policies and historical review across visible units',async t=>{
 const {db,run,send,teacher,student,content,create}=await fixture(t);
 const open=await create('dashboard-open');
 await run("INSERT INTO classes(id,name,owner_id,created_at,publication_state) VALUES('second','Second class','teacher',1,'published')");
 await run("INSERT INTO units(id,class_id,title,position,publication_state) VALUES('second-unit','second','Second unit',0,'published'),('empty-unit','class','Empty unit',1,'published')");
 await run("INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES('second-member','second','student@example.test','student',1)");
 const createInSecond=async key=>(await (await send('POST','/api/assignments',{unit_id:'second-unit',client_creation_id:key,content:content(key)})).json());
 const closed=await createInSecond('dashboard-closed'),draft=await createInSecond('dashboard-draft');
 assert.ok(open.id&&closed.id&&draft.id);
 await run("UPDATE classes SET publication_state='published' WHERE id='class'");
 await run("UPDATE units SET publication_state='published' WHERE id='unit'");
 await run("UPDATE assignments SET publication_state='published',release_at=1,schedule_starts_at=1 WHERE id IN (?,?)",open.id,closed.id);
 await run("UPDATE assignments SET closes_at=1000 WHERE id=?",closed.id);
 await run('UPDATE content_lifecycle_policy SET active=1 WHERE singleton=1');
 const queries=[];
 const tracked={DB:{
  prepare(sql){queries.push(sql);return db.prepare(sql);},
  batch(statements){return db.batch(statements);},
  exec(sql){return db.exec(sql);}
 }};
 const count=fragment=>queries.filter(sql=>sql.includes(fragment)).length;
 const teacherTree=await dashboard(tracked,teacher);
 assert.equal(teacherTree.classes_teaching.flatMap(c=>c.units).length,3);
 assert.equal(count('AS mandatory_floor'),1,'one teaching replacement-head query for all units');
 const teacherAssignments=teacherTree.classes_teaching.flatMap(c=>c.units.flatMap(u=>u.assignments));
 assert.equal(teacherAssignments.find(a=>a.id===open.id).participation_status,'open');
 assert.equal(teacherAssignments.find(a=>a.id===draft.id).participation_status,'draft');
 assert.equal(count('group_targets AS MATERIALIZED'),0);
 queries.length=0;
 const studentTree=await dashboard(tracked,student);
 assert.equal(count('group_targets AS MATERIALIZED'),1,'one student policy query across both classes');
 assert.equal(count('assignment_frozen_submissions f WHERE f.assignment_id=a.id'),1,'one historical-review query across both classes');
 assert.equal(count('AS mandatory_floor'),0,'no teacher head query without teaching units');
 const studentUnits=studentTree.classes_participating.flatMap(c=>c.units);
 const studentAssignments=studentUnits.flatMap(u=>u.assignments);
 const openItem=studentAssignments.find(a=>a.id===open.id),closedItem=studentAssignments.find(a=>a.id===closed.id);
 assert.equal(openItem.response_policy.applicable_assignment_id,open.id);
 assert.equal(openItem.historical_review,false);
 assert.equal(openItem.can_submit,true);
 assert.equal(closedItem.response_policy.applicable_assignment_id,closed.id);
 assert.equal(closedItem.historical_review,true);
 assert.equal(closedItem.can_submit,false);
 assert.equal(studentAssignments.some(a=>a.id===draft.id),false);
 const closedTile=studentUnits.flatMap(u=>u.content_items).find(a=>a.id===closed.id);
 assert.equal(closedTile.historical_review,true);
 queries.length=0;
 await dashboard(tracked,{id:'other'});
 assert.equal(count('AS mandatory_floor'),0);
 assert.equal(count('group_targets AS MATERIALIZED'),0);
 assert.equal(count('assignment_frozen_submissions f WHERE f.assignment_id=a.id'),0);
});


test('name-only lesson creation persists a draft and clearing content retains its identity',async t=>{
 const {db,send}=await fixture(t),route='/api/units/unit/lessons';
 const payload={id:'name-only',title:'  Greetings  '};
 const created=await send('POST',route,payload);
 assert.equal(created.status,201);
 assert.equal((await created.json()).id,payload.id);
 const retry=await (await send('POST',route,payload)).json();
 assert.equal(retry.idempotent,true);
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM unit_lessons WHERE unit_id=?').bind('unit').first()).n,1);
 assert.equal((await db.prepare('SELECT publication_state FROM unit_lessons WHERE id=?').bind(payload.id).first()).publication_state,'draft');
 const get=async()=>(await (await send('GET',route)).json());
 let data=await get(),lesson=data.lessons.find(l=>l.id===payload.id);
 assert.equal(lesson.content.title,'Greetings');
 assert.deepEqual(lesson.content.description,[]);
 assert.equal(lesson.content.asset_id,null);
 const save=async content=>send('PUT',route,{revision:data.unit.revision,lessons:[{id:payload.id,content_revision_id:lesson.content_revision_id,content}]});
 await save({title:'Greetings',description:[{type:'text',text:'Instructions'}],asset_id:null});
 data=await get();lesson=data.lessons.find(l=>l.id===payload.id);
 await save({title:'Greetings',description:[],asset_id:null});
 data=await get();lesson=data.lessons.find(l=>l.id===payload.id);
 assert.ok(lesson);
 assert.deepEqual(lesson.content.description,[]);
 assert.equal((await db.prepare('SELECT publication_state FROM unit_lessons WHERE id=?').bind(payload.id).first()).publication_state,'draft');
 await assert.rejects(send('POST',route,{id:'foreign',title:'No access'},{id:'other'}),{status:403});
 await assert.rejects(send('POST',route,{id:'blank',title:'   '}),{status:400});
});


test('authored quiz written response and combined timed continuous recording survive revision normalization',async t=>{
 const {create,content}=await fixture(t);
 const quiz=await create('quiz-with-writing',null,{content:content('Quiz with writing',{text_response_required:true,continuous_recording_only:true,questions:[{at_seconds:0,question_type:'open_ended',prompt:'Explain'}]})});
 assert.equal(Boolean(quiz.content.assignment.text_response_required),true);
 assert.equal(Boolean(quiz.content.assignment.video_response_required),false);
 assert.equal(Boolean(quiz.content.assignment.continuous_recording_only),false);
 const timed=await create('timed-continuous',null,{content:content('Timed continuous',{extra_time_seconds:10,continuous_recording_only:true,video_response_required:true})});
 assert.equal(timed.content.assignment.extra_time_seconds,10);
 assert.equal(Boolean(timed.content.assignment.continuous_recording_only),true);
 const written=await create('written-only',null,{content:content('Written only',{text_response_required:true,video_response_required:false,continuous_recording_only:true})});
 assert.equal(Boolean(written.content.assignment.continuous_recording_only),false);
});
