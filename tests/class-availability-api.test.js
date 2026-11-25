import test from 'node:test';
import assert from 'node:assert/strict';
import {lifecycleMiniflareFixture} from './helpers/lifecycle-miniflare.mjs';
import {handleLms} from '../cloudflare/lms.js';
import {scheduleDate,scheduleTimestamp} from '../web/schedule-dates.js';

test('release, projection, outline and class copy preserve availability rules',async t=>{
  const app=await lifecycleMiniflareFixture();t.after(()=>app.close());
  const db=app.db,now=Date.now(),teacher={id:'teacher'},student={id:'student'};
  const date=n=>scheduleDate(now+n*86400000,'UTC');
  const start=n=>scheduleTimestamp(date(n),'UTC');
  const run=(sql,...args)=>db.prepare(sql).bind(...args).run();
  for(const actor of [teacher,student])await run('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)',actor.id,actor.id+'@example.test',actor.id,'s','h',now,now);
  await run('INSERT INTO workspace_states(user_id) VALUES(?)',teacher.id);
  await run('INSERT INTO classes(id,name,owner_id,created_at,starts_at,ends_at) VALUES(?,?,?,?,?,?)','class','ASL 1',teacher.id,now,start(1),scheduleTimestamp(date(9),'UTC',true));
  await run('INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)','member','class','student@example.test',student.id,now);
  await run('INSERT INTO units(id,class_id,title,position,starts_at) VALUES(?,?,?,?,?)','unit','class','Introductions',0,start(2));
  await run('INSERT INTO assignments(id,unit_id,title,instructions,description_json,position) VALUES(?,?,?,?,?,?)','assignment','unit','Hello video','Sign hello','[{"type":"p","children":[{"type":"text","text":"Record a greeting"}]}]',0);
  const send=(actor,method,path,body)=>handleLms(new Request('https://test.example'+path,{method,...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json'}}:{})}),{DB:db},actor,path);

  let participating=await (await send(student,'GET','/api/lms/dashboard')).json();
  assert.equal(participating.classes_participating[0].units.length,0);
  const draft=await (await send(teacher,'POST','/api/assignments/assignment/schedule',{schedule_starts_at:null,closes_at:null,expected_timing_revision:0})).json();
  assert.equal(draft.released,false);
  participating=await (await send(student,'GET','/api/lms/dashboard')).json();
  assert.equal(participating.classes_participating[0].units.length,0);
  const released=await (await send(teacher,'POST','/api/assignments/assignment/release',{schedule_starts_at:null,closes_at:null,expected_timing_revision:1,expected_video_asset_id:null})).json();
  assert.equal(released.timing_revision,2);
  assert.equal(released.released,true);
  assert.equal(released.release_at,start(2));
  participating=await (await send(student,'GET','/api/lms/dashboard')).json();
  const future=participating.classes_participating[0].units[0].assignments[0];
  assert.equal(future.can_submit,false);
  assert.equal(future.scheduled,true);
  assert.equal(future.instructions,undefined);
  assert.equal(future.video_asset_id,undefined);
  const moved=await send(teacher,'PATCH','/api/units/unit',{starts_at:date(3)});
  assert.equal(moved.ok,true);
  participating=await (await send(student,'GET','/api/lms/dashboard')).json();
  assert.equal(participating.classes_participating[0].units[0].assignments[0].release_at,start(3));
  await assert.rejects(()=>send(teacher,'POST','/api/assignments/assignment/schedule',{schedule_starts_at:date(2),closes_at:null,expected_timing_revision:2}),/cannot start before its parent/);
  await run('UPDATE assignments SET schedule_starts_at=?,release_at=? WHERE id=?',start(4),start(4),'assignment');
  await assert.rejects(()=>run('UPDATE units SET starts_at=? WHERE id=?',start(5),'unit'),/schedule conflicts/);

  const outline=await send(teacher,'GET','/api/classes/class/outline');
  const outlineBody=await outline.text();
  assert.match(outline.headers.get('content-disposition'),/ASL 1 outline\.txt/);
  assert.match(outlineBody,/Assignment: Hello video/);assert.match(outlineBody,/Record a greeting/);

  const copied=await (await send(teacher,'POST','/api/classes/class/copy',{client_request_id:'copy-1',name:'ASL 1 next year'})).json();
  const copy=await db.prepare('SELECT starts_at,ends_at FROM classes WHERE id=?').bind(copied.id).first();
  assert.equal(copy.starts_at,null);assert.equal(copy.ends_at,null);
  const copiedAssignment=await db.prepare('SELECT release_at,closes_at FROM assignments a JOIN units u ON u.id=a.unit_id WHERE u.class_id=?').bind(copied.id).first();
  assert.equal(copiedAssignment.release_at,null);assert.equal(copiedAssignment.closes_at,null);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM class_memberships WHERE class_id=?').bind(copied.id).first()).n,0);
});
