import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('Studio mounts shared lesson discussion for lesson selection',()=>{
  const app=read('web/app.js');
  assert.match(app,/unitDiscussion=mountUnitDiscussion\(root,\{\s*entry:selectedUnitLesson/);
  assert.doesNotMatch(app,/mountUnitLesson\(root/);
});
test('lesson comments allow text-only content, and route media through the lesson target',()=>{
  const ui=read('web/unit-discussion.js'),server=read('cloudflare/lms.js'),migration=read('migrations-personal/0118_lesson_discussions.sql');
  assert.match(ui,/canComment=!!commentVideoId\(next\)/);
  assert.doesNotMatch(ui,/unit_feedback|is_unit_lesson/);
  assert.match(ui,/feedback_video_id: entryDraft.targetId/);
  assert.match(server,/JOIN unit_lesson_comments cm ON cm.asset_id=a.id/);
  assert.match(server,/!video\.asset_id\?null:body\.timestamp/);
  assert.match(migration,/lesson_id TEXT NOT NULL REFERENCES unit_lessons\(id\) ON DELETE CASCADE/);
  assert.match(migration,/timestamp REAL CHECK\(timestamp IS NULL OR timestamp>=0\)/);
});

import {lifecycleMiniflareFixture} from './helpers/lifecycle-miniflare.mjs';
import {handleLms} from '../cloudflare/lms.js';
test('teacher and members share isolated text-only lesson comments; outsiders and future lessons are denied',async t=>{
  const app=await lifecycleMiniflareFixture();t.after(()=>app.close());
  const db=app.db, now=Date.now(), run=(q,...args)=>db.prepare(q).bind(...args).run();
  for(const id of ['teacher','student','student2','outsider'])await run(
    'INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)',
    id,id+'@example.test',id,'s','h',now,now);
  await run('INSERT INTO classes(id,name,owner_id,created_at) VALUES(?,?,?,?)','class','ASL','teacher',now);
  await run('INSERT INTO units(id,class_id,title,position) VALUES(?,?,?,?)','unit','class','Lesson unit',0);
  await run('INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)','member','class','student@example.test','student',now);
  await run('INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)','member2','class','student2@example.test','student2',now);
  for(const id of ['a','b','future'])await run(
    'INSERT INTO unit_lessons(id,unit_id,base_title,base_description_json,video_mode,position,created_at,updated_at,starts_at) VALUES(?,?,?,?,?,?,?,?,?)',
    id,'unit',id,'[]','remove',0,now,now,id==='future'?now+86400000:null);
  const send=(actor,method,id,body,suffix='')=>{
    const path='/api/feedback/videos/'+encodeURIComponent('lesson:'+id)+'/comments'+suffix;
    return handleLms(new Request('https://test.example'+path,{method,...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json'}}:{})}),{DB:db},{id:actor},path);
  };
  for (const path of ['/api/units/unit/feedback','/api/feedback/videos/legacy-id/comments']) {
    await assert.rejects(()=>handleLms(new Request('https://test.example'+path),{DB:db},{id:'teacher'},path),/archived/);
  }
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
  await send('student','POST','a',{body:'Private student comment',timestamp:null,comment_id:'private-post'});
  await send('student2','POST','a',{body:'Second student comment',timestamp:null,comment_id:'second-post'});
  assert.equal((await (await send('student2','GET','a')).json()).comments.length,3);
  await run('UPDATE unit_lessons SET comments_private=1 WHERE id=?','a');
  const visible=async who=>(await (await send(who,'GET','a')).json()).comments.map(c=>c.id).sort();
  assert.deepEqual(await visible('teacher'),['private-post','second-post','teacher-post']);
  assert.deepEqual(await visible('student'),['private-post','teacher-post']);
  assert.deepEqual(await visible('student2'),['second-post','teacher-post']);
  await assert.rejects(()=>send('student2','DELETE','a',null,'/private-post'),/no longer available/);
  // Attachment permissions must match comment visibility, even by direct URL.
  await run('INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
    'private-clip','student','unit_comment','private-clip.webm','private.webm','video/webm',100,now,now);
  await run('UPDATE unit_lesson_comments SET asset_id=? WHERE id=?','private-clip','private-post');
  const permission=who=>{const path='/api/media/cache-permission/private-clip?version=1';
    return handleLms(new Request('https://test.example'+path),{DB:db},{id:who},path.split('?')[0]);};
  assert.equal((await permission('teacher')).ok,true);
  assert.equal((await permission('student')).ok,true);
  await assert.rejects(()=>permission('student2'),/no longer available/);
  await assert.rejects(()=>permission('outsider'),/no longer available/);
  await run('UPDATE unit_lessons SET comments_private=0 WHERE id=?','a');
  assert.equal((await permission('student2')).ok,true);
  assert.equal((await visible('student2')).length,3);
});

test('lesson privacy control is scoped to lesson editor and revision-checked saves',()=>{
  assert.match(read('web/unit-lesson-editor.js'),/Make comments private/);
  assert.match(read('web/unit-lesson-editor.js'),/comments_private:!!item.comments_private/);
  assert.match(read('cloudflare/unit-lessons.js'),/comments_private=excluded.comments_private/);
  assert.match(read('migrations-personal/0119_lesson_comment_privacy.sql'),/DEFAULT 0/);
});
