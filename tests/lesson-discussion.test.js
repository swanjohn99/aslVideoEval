import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('Studio mounts shared lesson discussion for lesson selection',()=>{
  const app=read('web/app.js');
  assert.match(app,/unitDiscussion=mountUnitDiscussion\(root,\{\s*entry:\{\.\.\.selectedUnitLesson,is_unit_lesson:true\}/);
  assert.doesNotMatch(app,/mountUnitLesson\(root/);
});
test('lesson comments allow text-only content, and route media through the lesson target',()=>{
  const ui=read('web/unit-discussion.js'),server=read('cloudflare/lms.js'),migration=read('migrations-personal/0118_lesson_discussions.sql');
  assert.match(ui,/hasVideo\|\|next\?\.is_unit_lesson/);
  assert.match(ui,/feedback_video_id: entryDraft.targetId/);
  assert.match(server,/JOIN unit_lesson_comments cm ON cm.asset_id=a.id/);
  assert.match(server,/video\.lesson_id&&!video\.asset_id\?null:body\.timestamp/);
  assert.match(migration,/lesson_id TEXT NOT NULL REFERENCES unit_lessons\(id\) ON DELETE CASCADE/);
  assert.match(migration,/timestamp REAL CHECK\(timestamp IS NULL OR timestamp>=0\)/);
});

import {lifecycleMiniflareFixture} from './helpers/lifecycle-miniflare.mjs';
import {handleLms} from '../cloudflare/lms.js';
test('teacher and members share isolated text-only lesson comments; outsiders and future lessons are denied',async t=>{
  const app=await lifecycleMiniflareFixture();t.after(()=>app.close());
  const db=app.db, now=Date.now(), run=(q,...args)=>db.prepare(q).bind(...args).run();
  for(const id of ['teacher','student','outsider'])await run(
    'INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)',
    id,id+'@example.test',id,'s','h',now,now);
  await run('INSERT INTO classes(id,name,owner_id,created_at) VALUES(?,?,?,?)','class','ASL','teacher',now);
  await run('INSERT INTO units(id,class_id,title,position) VALUES(?,?,?,?)','unit','class','Lesson unit',0);
  await run('INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)','member','class','student@example.test','student',now);
  for(const id of ['a','b','future'])await run(
    'INSERT INTO unit_lessons(id,unit_id,base_title,base_description_json,video_mode,position,created_at,updated_at,starts_at) VALUES(?,?,?,?,?,?,?,?,?)',
    id,'unit',id,'[]','remove',0,now,now,id==='future'?now+86400000:null);
  const send=(actor,method,id,body,suffix='')=>{
    const path='/api/feedback/videos/'+encodeURIComponent('lesson:'+id)+'/comments'+suffix;
    return handleLms(new Request('https://test.example'+path,{method,...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json'}}:{})}),{DB:db},{id:actor},path);
  };
  const teacherPost=await send('teacher','POST','a',{body:'Teacher comment',timestamp:null,comment_id:'teacher-post'});
  assert.equal(teacherPost.status,201);
  const studentPost=await send('student','POST','a',{body:'Student comment',timestamp:null,comment_id:'student-post'});
  assert.equal(studentPost.status,201);
  assert.equal((await send('student','POST','a',{body:'Student comment',timestamp:null,comment_id:'student-post'})).status,200);
  let comments=(await (await send('student','GET','a')).json()).comments;
  assert.equal(comments.length,2);
  assert.ok(comments.every(c=>c.timestamp===null));
  assert.equal(comments.find(c=>c.author_id==='teacher').can_delete,false);
  assert.equal(comments.find(c=>c.author_id==='student').can_delete,true);
  assert.deepEqual((await (await send('student','GET','b')).json()).comments,[]);
  await assert.rejects(()=>send('outsider','GET','a'),/unavailable/);
  await assert.rejects(()=>send('student','GET','future'),/not available yet/);
  await assert.rejects(()=>send('student','DELETE','a',null,'/teacher-post'),/only delete your own/);
  assert.equal((await send('teacher','DELETE','a',null,'/student-post')).status,200);
  comments=(await (await send('teacher','GET','a')).json()).comments;
  assert.equal(comments.length,1);
});
