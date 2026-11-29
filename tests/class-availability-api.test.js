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

  const copied=await (await send(teacher,'POST','/api/classes/class/copy',{client_request_id:'copy-1',name:'ASL 1 next year',schedule_timezone:'America/New_York',submission_deadline_time:'17:00'})).json();
  const copy=await db.prepare('SELECT starts_at,ends_at,schedule_timezone FROM classes WHERE id=?').bind(copied.id).first();
  assert.equal(copy.starts_at,null);assert.equal(copy.ends_at,null);assert.equal(copy.schedule_timezone,'America/New_York');
  await assert.rejects(()=>send(teacher,'PATCH','/api/classes/'+copied.id,{schedule_timezone:'Asia/Kolkata',submission_deadline_time:'17:00'}),/Refresh/);
  assert.equal((await send(teacher,'PATCH','/api/classes/'+copied.id,{schedule_timezone:'Asia/Kolkata',submission_deadline_time:'17:00',timing_revision:0})).ok,true);
  const settings=await db.prepare('SELECT schedule_timezone,submission_deadline_time FROM classes WHERE id=?').bind(copied.id).first();
  assert.deepEqual(settings,{schedule_timezone:'Asia/Kolkata',submission_deadline_time:'17:00'});
  const created=await (await send(teacher,'POST','/api/classes',{name:'New York class',schedule_timezone:'America/New_York',submission_deadline_time:'17:00',starts_at:'2027-01-11',ends_at:'2027-05-21'})).json();
  const fixed=await db.prepare('SELECT schedule_timezone,starts_at,ends_at FROM classes WHERE id=?').bind(created.id).first();
  assert.deepEqual(fixed,{schedule_timezone:'America/New_York',starts_at:Date.UTC(2027,0,11,6),ends_at:Date.UTC(2027,4,21,21)});
  const blank=await (await send(teacher,'POST','/api/classes',{name:'Unset class'})).json();
  const pending=await db.prepare('SELECT submission_settings_configured,starts_at,ends_at FROM classes WHERE id=?').bind(blank.id).first();
  assert.deepEqual(pending,{submission_settings_configured:0,starts_at:null,ends_at:null});
  await assert.rejects(()=>send(teacher,'PATCH','/api/classes/'+blank.id,{starts_at:date(1),ends_at:date(9),timing_revision:0}),/Set the class timezone/);
  await assert.rejects(()=>send(teacher,'PATCH','/api/classes/'+blank.id,{schedule_timezone:'America/New_York',timing_revision:0}),/valid submission deadline/);
  await assert.rejects(()=>send(student,'PATCH','/api/classes/'+blank.id,{schedule_timezone:'America/New_York',submission_deadline_time:'17:00',timing_revision:0}),/unavailable/);
  assert.equal((await send(teacher,'PATCH','/api/classes/'+blank.id,{schedule_timezone:'America/New_York',submission_deadline_time:'17:00',timing_revision:0})).ok,true);
  assert.equal((await db.prepare('SELECT submission_settings_configured FROM classes WHERE id=?').bind(blank.id).first()).submission_settings_configured,1);
  assert.equal((await send(teacher,'PATCH','/api/classes/'+blank.id,{starts_at:date(1),ends_at:date(9),timing_revision:1})).ok,true);
  await run('UPDATE users SET default_schedule_timezone=?,default_submission_deadline_time=? WHERE id=?','America/New_York','17:00',teacher.id);
  const inherited=await (await send(teacher,'POST','/api/classes',{name:'Defaulted class'})).json();
  assert.deepEqual(await db.prepare('SELECT schedule_timezone,submission_deadline_time,submission_settings_configured FROM classes WHERE id=?').bind(inherited.id).first(),{schedule_timezone:'America/New_York',submission_deadline_time:'17:00',submission_settings_configured:1});
  await run('UPDATE users SET default_schedule_timezone=?,default_submission_deadline_time=? WHERE id=?','UTC','10:00',teacher.id);
  assert.deepEqual(await db.prepare('SELECT schedule_timezone,submission_deadline_time FROM classes WHERE id=?').bind(inherited.id).first(),{schedule_timezone:'America/New_York',submission_deadline_time:'17:00'});
  await run('UPDATE users SET default_schedule_timezone=NULL,default_submission_deadline_time=NULL WHERE id=?',teacher.id);
  const unconfiguredCopy=await (await send(teacher,'POST','/api/classes/class/copy',{client_request_id:'copy-blank',name:'Unset copy'})).json();
  assert.equal((await db.prepare('SELECT submission_settings_configured FROM classes WHERE id=?').bind(unconfiguredCopy.id).first()).submission_settings_configured,0);
  const rebase=await send(teacher,'PATCH','/api/classes/class',{schedule_timezone:'America/New_York',submission_deadline_time:'17:00',timing_revision:0});
  assert.equal(rebase.ok,true);
  const rebased=await db.prepare('SELECT starts_at,ends_at FROM classes WHERE id=?').bind('class').first();
  assert.equal(rebased.starts_at,scheduleTimestamp(date(1),'America/New_York'));
  assert.equal(rebased.ends_at,scheduleTimestamp(date(9),'America/New_York',true,'17:00'));
  const child=await db.prepare('SELECT schedule_starts_at,release_at FROM assignments WHERE id=?').bind('assignment').first();
  assert.equal(child.schedule_starts_at,scheduleTimestamp(date(4),'America/New_York'));
  assert.equal(child.release_at,child.schedule_starts_at);
  const copiedAssignment=await db.prepare('SELECT release_at,closes_at FROM assignments a JOIN units u ON u.id=a.unit_id WHERE u.class_id=?').bind(copied.id).first();
  assert.equal(copiedAssignment.release_at,null);assert.equal(copiedAssignment.closes_at,null);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM class_memberships WHERE class_id=?').bind(copied.id).first()).n,0);
});

test('new units inherit current, ongoing and future class availability without an explicit override',async t=>{
  const app=await lifecycleMiniflareFixture();t.after(()=>app.close());
  const db=app.db,now=Date.now(),teacher={id:'teacher'},student={id:'student'};
  const date=n=>scheduleDate(now+n*86400000,'UTC');
  const start=n=>scheduleTimestamp(date(n),'UTC');
  const run=(sql,...args)=>db.prepare(sql).bind(...args).run();
  for(const actor of [teacher,student])await run('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)',actor.id,actor.id+'@example.test',actor.id,'s','h',now,now);
  await run('INSERT INTO workspace_states(user_id) VALUES(?)',teacher.id);
  const send=(actor,method,path,body)=>handleLms(new Request('https://test.example'+path,{method,...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json'}}:{})}),{DB:db},actor,path);
  const cases=[['current',start(-2),start(9),'current'],['ongoing',null,null,'current'],['future',start(2),start(9),'future']];
  const ids=new Map();
  for(const [name,starts,ends] of cases){
    await run('INSERT INTO classes(id,name,owner_id,created_at,starts_at,ends_at) VALUES(?,?,?,?,?,?)',name,name,teacher.id,now,starts,ends);
    await run('INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)','member-'+name,name,'student@example.test',student.id,now);
    const response=await send(teacher,'POST','/api/units',{class_id:name,title:'New unit'});
    assert.equal(response.status,201);
    const {id}=await response.json();ids.set(name,id);
    assert.equal((await db.prepare('SELECT starts_at FROM units WHERE id=?').bind(id).first()).starts_at,null);
  }
  const dashboard=await (await send(teacher,'GET','/api/lms/dashboard')).json();
  for(const [name,starts,,status] of cases){
    const unit=dashboard.classes_teaching.find(c=>c.id===name).units.find(u=>u.id===ids.get(name));
    assert.equal(unit.effective_starts_at,starts);
    assert.equal(unit.status,status);
  }
  const participating=await (await send(student,'GET','/api/lms/dashboard')).json();
  for(const name of ['current','ongoing']){
    const unit=participating.classes_participating.find(c=>c.id===name).units.find(u=>u.id===ids.get(name));
    assert.equal(unit.status,'current');
    assert.deepEqual(unit.lessons,[]);
    assert.deepEqual(unit.assignments,[]);
  }
  assert.equal(participating.classes_participating.find(c=>c.id==='future').units.length,0);
  const override=await send(teacher,'PATCH','/api/units/'+ids.get('current'),{starts_at:date(2)});
  assert.equal(override.ok,true);
  const updated=await (await send(student,'GET','/api/lms/dashboard')).json();
  assert.equal(updated.classes_participating.find(c=>c.id==='current').units.length,0);
});

test('changing a class start moves dated units and starts ongoing units with the class',async t=>{
  const app=await lifecycleMiniflareFixture();t.after(()=>app.close());
  const db=app.db,teacher={id:'teacher'},now=Date.now();
  const run=(sql,...args)=>db.prepare(sql).bind(...args).run();
  await run('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)',teacher.id,'teacher@example.test','Teacher','s','h',now,now);
  await run('INSERT INTO workspace_states(user_id) VALUES(?)',teacher.id);
  const start=date=>scheduleTimestamp(date,'UTC');
  await run('INSERT INTO classes(id,name,owner_id,created_at,starts_at,ends_at,submission_settings_configured) VALUES(?,?,?,?,?,?,1)','dated','Dated',teacher.id,now,start('2027-03-01'),scheduleTimestamp('2027-06-01','UTC',true));
  await run('INSERT INTO units(id,class_id,title,position,starts_at) VALUES(?,?,?,?,?)','manual','dated','Manual',0,start('2027-03-10'));
  await run('INSERT INTO units(id,class_id,title,position) VALUES(?,?,?,?)','inherited','dated','Inherited',1);
  const send=(id,body)=>handleLms(new Request(`https://test.example/api/classes/${id}/configuration`,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),{DB:db},teacher,`/api/classes/${id}/configuration`);
  assert.equal((await send('dated',{starts_at:'2027-03-08',ends_at:'2027-06-01',timing_revision:0})).ok,true);
  assert.equal((await db.prepare('SELECT starts_at FROM units WHERE id=?').bind('manual').first()).starts_at,start('2027-03-17'));
  assert.equal((await db.prepare('SELECT starts_at FROM units WHERE id=?').bind('inherited').first()).starts_at,null);
  const patch=await handleLms(new Request('https://test.example/api/classes/dated',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({starts_at:'2027-03-02',timing_revision:1})}),{DB:db},teacher,'/api/classes/dated');
  assert.equal(patch.ok,true);
  assert.equal((await db.prepare('SELECT starts_at FROM units WHERE id=?').bind('manual').first()).starts_at,start('2027-03-11'));
  await run('INSERT INTO classes(id,name,owner_id,created_at,submission_settings_configured) VALUES(?,?,?,?,1)','ongoing','Ongoing',teacher.id,now);
  await run('INSERT INTO units(id,class_id,title,position) VALUES(?,?,?,?)','ongoing-unit','ongoing','Ongoing unit',0);
  assert.equal((await send('ongoing',{starts_at:'2027-04-01',ends_at:'2027-06-01',timing_revision:0})).ok,true);
  assert.equal((await db.prepare('SELECT starts_at FROM units WHERE id=?').bind('ongoing-unit').first()).starts_at,start('2027-04-01'));
});
