import test from 'node:test';
import assert from 'node:assert/strict';
import {lifecycleMiniflareFixture,seedLegacyLifecycleData} from './helpers/lifecycle-miniflare.mjs';
import {handleLms} from '../cloudflare/lms.js';

test('Unit Library saves ordered ready references and inserts independent draft class material',async t=>{
  const app=await lifecycleMiniflareFixture();t.after(()=>app.close());const {db}=app,user={id:'teacher'};await seedLegacyLifecycleData(db);
  await db.prepare('INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)').bind('prompt','teacher','reference','prompt-key','prompt.mp4','video/mp4',100,'{"duration":10,"width":640,"height":480}',Date.now()).run();
  const send=async(method,path,body,actor=user)=>handleLms(new Request('https://test.example'+path,{method,...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json'}}:{})}),{DB:db,VIDEOS:{head:async()=>({})}},actor,path);
  const desc=[{type:'p',children:[{type:'text',text:'Read this prompt'}]}];
  await send('POST','/api/teaching-library',{id:'lesson-a',library_type:'unit',title:'Lesson A',description:desc});
  await send('POST','/api/teaching-library',{id:'quiz-a',library_type:'assignment',title:'Quiz A',asset_id:'prompt',description:desc,assignment:{max_attempts:3,text_response_required:true,questions:[{id:'q1',at_seconds:2,question_type:'multiple_choice',prompt:'Choose',options:['A','B'],correct_option:1}]}});
  assert.equal((await send('POST','/api/unit-library',{id:'unit-template',title:'Practice Unit',tags:['practice'],items:[{id:'lesson-a'},{id:'quiz-a'}]})).status,201);
  assert.equal((await send('POST','/api/unit-library',{id:'unit-template',title:'Practice Unit',tags:['practice'],items:[{id:'lesson-a'},{id:'quiz-a'}]})).status,200);
  await assert.rejects(send('POST','/api/unit-library',{id:'unit-template',title:'Different content',tags:['practice'],items:[{id:'lesson-a'},{id:'quiz-a'}]}),{status:409});
  const listed=await(await send('GET','/api/unit-library')).json();assert.deepEqual(listed.entries[0].items.map(item=>item.id),['lesson-a','quiz-a']);
  const inserted=await(await send('POST','/api/unit-library/unit-template/insert',{class_id:'class'})).json();assert.equal(inserted.inserted,2);
  const lesson=await db.prepare('SELECT id,base_title,base_description_json FROM unit_lessons WHERE unit_id=?').bind(inserted.unit_id).first();
  const assignment=await db.prepare('SELECT id,title,release_at,max_attempts,text_response_required,video_response_required FROM assignments WHERE unit_id=?').bind(inserted.unit_id).first();
  assert.notEqual(lesson.id,'lesson-a');assert.equal(lesson.base_title,'Lesson A');assert.equal(assignment.release_at,null);assert.equal(assignment.max_attempts,3);assert.equal(assignment.text_response_required,1);assert.equal(assignment.video_response_required,0);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM quiz_questions WHERE assignment_id=?').bind(assignment.id).first()).n,1);
  const saved=await(await send('POST','/api/unit-library/from-class/'+inserted.unit_id,{id:'saved-current-unit',title:'Saved current unit'})).json();
  assert.deepEqual({saved:saved.saved,reused:saved.reused},{saved:0,reused:2});
  const retry=await(await send('POST','/api/unit-library/from-class/'+inserted.unit_id,{id:'saved-current-unit',title:'Saved current unit'})).json();assert.equal(retry.idempotent,true);
  const countBeforeDelete=(await db.prepare('SELECT COUNT(*) AS n FROM teaching_library_entries WHERE owner_id=?').bind('teacher').first()).n;
  assert.equal(countBeforeDelete,2,'Save Unit reuses exact matching child definitions');
  await send('DELETE','/api/teaching-library/lesson-a',{});
  const afterDelete=await(await send('GET','/api/unit-library')).json();const updated=afterDelete.entries.find(item=>item.id==='unit-template');assert.deepEqual(updated.items.map(item=>item.id),['quiz-a']);assert.equal(updated.revision,2);
});

test('class configuration combines settings and membership updates with stale revision rejection',async t=>{
  const app=await lifecycleMiniflareFixture();t.after(()=>app.close());const {db}=app,user={id:'teacher',email:'teacher@example.test'};await seedLegacyLifecycleData(db);
  const send=async(body,actor=user)=>handleLms(new Request('https://test.example/api/classes/class/configuration',{method:'PUT',body:JSON.stringify(body),headers:{'content-type':'application/json'}}),{DB:db},actor,'/api/classes/class/configuration');
  const saved=await send({timing_revision:0,name:'Updated',schedule_timezone:'America/New_York',submission_deadline_time:'18:00',add_emails:['student@example.test']});assert.equal(saved.status,200);
  const state=await db.prepare('SELECT name,schedule_timezone,submission_deadline_time,timing_revision FROM classes WHERE id=?').bind('class').first();assert.equal(state.name,'Updated');assert.equal(state.timing_revision,1);assert.equal(state.submission_deadline_time,'18:00');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM class_memberships WHERE class_id=?').bind('class').first()).n,1);
  await assert.rejects(send({timing_revision:0,name:'Stale'}),{status:409});
});
