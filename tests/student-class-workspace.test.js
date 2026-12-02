import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {studentOrganizationQuery,organizationFromRow} from '../cloudflare/student-class-preferences.js';
import {workspaceClasses,inactiveClasses,nextOrganizationChange,createStudentPreferenceClient} from '../web/student-class-preferences.js';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const now=10000;
function fixture(){
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE classes(id TEXT PRIMARY KEY,publication_state TEXT,deleted_at INTEGER,starts_at INTEGER,ends_at INTEGER);
 CREATE TABLE class_memberships(class_id TEXT,user_id TEXT);
 CREATE TABLE units(id TEXT PRIMARY KEY,class_id TEXT,publication_state TEXT,deleted_at INTEGER,starts_at INTEGER);
 CREATE TABLE assignments(id TEXT PRIMARY KEY,unit_id TEXT,publication_state TEXT,deleted_at INTEGER,archived_at INTEGER,schedule_starts_at INTEGER,release_at INTEGER,closes_at INTEGER,replacement_group_id TEXT,replacement_effective_at INTEGER);
 CREATE TABLE assignment_student_targets(student_id TEXT,assignment_id TEXT,head_id TEXT);
 CREATE TABLE assignment_active_heads(id TEXT,replacement_group_id TEXT);
 CREATE TABLE student_class_preferences(user_id TEXT,class_id TEXT,explicitly_added INTEGER,favorite INTEGER,revision INTEGER,PRIMARY KEY(user_id,class_id));`);
 const course=(id,start,end,state='published',member='student',deleted=null)=>{
  db.prepare('INSERT INTO classes VALUES(?,?,?,?,?)').run(id,state,deleted,start,end);
  if(member)db.prepare('INSERT INTO class_memberships VALUES(?,?)').run(id,member);
  db.prepare('INSERT INTO units VALUES(?,?,?,?,?)').run(id+'u',id,'published',null,start);
 };
 const assignment=(id,classId,start,end,{state='published',group=null,effective=null}={})=>db.prepare('INSERT INTO assignments VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,classId+'u',state,null,null,start,start,end,group,effective);
 const states=(at=now,actor='student')=>{const q=studentOrganizationQuery(actor,null,at,true);return Object.fromEntries(db.prepare(q.sql).all(...q.bindings).map(row=>[row.class_id,organizationFromRow(row)]));};
 return {db,course,assignment,states};
}
test('student activity honors own class period, assignment windows, access and independent cutoff',()=>{
 const {db,course,assignment,states}=fixture();
 try{
  course('undated',null,null);course('ended',0,9000);course('future',12000,20000);course('draft',null,null,'draft');
  course('outsider',null,null,'published','other');course('deleted',null,null,'published','student',1);
  course('extended',0,9000);assignment('open','extended',1000,15000);
  course('scheduled',0,9000);assignment('later','scheduled',12000,15000);
  course('draftassignment',0,9000);assignment('drafta','draftassignment',1000,null,{state:'draft'});
  let s=states();
  assert.equal(s.undated.active,true);assert.equal(s.ended.in_workspace,false);assert.equal(s.future.active,false);
  assert.equal(s.extended.open_assignment_count,1);assert.equal(s.extended.active,true);assert.equal(s.extended.next_change_at,15000);
  assert.equal(s.scheduled.active,false);assert.equal(s.scheduled.next_change_at,12000);assert.equal(s.draftassignment.active,false);
  for(const id of ['draft','outsider','deleted'])assert.equal(s[id],undefined);
  db.prepare('INSERT INTO student_class_preferences VALUES(?,?,?,?,?)').run('student','extended',1,1,4);
  s=states(15000);assert.equal(s.extended.active,false);assert.equal(s.extended.in_workspace,true);assert.equal(s.extended.revision,4);
  assert.equal(s.scheduled.active,false);
  assert.equal(states(12000).scheduled.active,true);
 }finally{db.close();}
});
test('replacement history is excluded from open counts; favorite never adds a class',()=>{
 const {db,course,assignment,states}=fixture();
 try{
  course('past',0,9000);
  assignment('old','past',1000,null,{group:'old'});
  assignment('new','past',1000,9000,{group:'old'});
  db.exec("INSERT INTO assignment_active_heads VALUES('new','old'); INSERT INTO assignment_student_targets VALUES('student','new','new'); INSERT INTO student_class_preferences VALUES('student','past',0,1,1)");
  assert.deepEqual(states().past,{active:false,open_assignment_count:0,explicitly_added:false,in_workspace:false,favorite:true,revision:1,next_change_at:null});
  db.exec("UPDATE assignment_student_targets SET assignment_id='old'");
  assert.equal(states().past.active,true);
 }finally{db.close();}
});
test('derived workspace retains authorization tree and temporary direct links without persisting',()=>{
 const courses=[{id:'a',student_organization:{active:true,in_workspace:true,next_change_at:15000}},{id:'b',student_organization:{active:false,in_workspace:false,next_change_at:12000}},{id:'c',student_organization:{active:false,in_workspace:true}}];
 assert.deepEqual(workspaceClasses(courses).map(c=>c.id),['a','c']);
 assert.deepEqual(workspaceClasses(courses,'b').map(c=>c.id),['a','b','c']);
 assert.deepEqual(inactiveClasses(courses).map(c=>c.id),['b','c']);
 assert.equal(nextOrganizationChange(courses,now),12000);
 assert.equal(courses[1].student_organization.in_workspace,false);
});
test('uncertain preference requests retry the same command; conflict uses refreshed revision',async()=>{
 const course={id:'c',student_organization:{revision:0,explicitly_added:false}};
 const bodies=[];let count=0;
 const client=createStudentPreferenceClient({online:()=>true,request:async(_url,options)=>{
   bodies.push(options.body);count++;
   if(count===1)throw new Error('network');
   if(count===2)return Response.json({error:{message:'conflict'},student_organization:{revision:2,explicitly_added:false}},{status:409});
   return Response.json({revision:3,student_organization:{revision:3,explicitly_added:true}});
 }});
 await assert.rejects(client.mutate(course,{explicitly_added:true}),/network/);
 await assert.rejects(client.mutate(course,{explicitly_added:true}),/conflict/);
 assert.equal(bodies[0],bodies[1]);
 await client.mutate(course,{explicitly_added:true});
 assert.equal(JSON.parse(bodies[2]).expected_revision,2);
 assert.notEqual(JSON.parse(bodies[0]).client_request_id,JSON.parse(bodies[2]).client_request_id);
 assert.equal(course.student_organization.explicitly_added,true);
});

test('selected-class removal saves before mutation and preserves membership on save failure or busy activity',async()=>{
 const source=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
 const extract=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
 const events=[],env={busy:false,renderTask:null,studioTransition:null,teacherRecorderActive:false,
   studioContext:()=>({classId:'c'}),currentDialog:()=>null,notify:message=>events.push(message),render(){},
   saveNow:async()=>events.push('saved'),studentPreferenceClient:{mutate:async()=>events.push('mutated')},
   afterStudentPreference:async()=>events.push('navigated')};
 runInNewContext(extract('async function prepareStudentPreference(','const workspaceRecentKey=')+
   extract('async function changeStudentWorkspace(','function openStudentWorkspacePicker(')+
   '\nthis.change=changeStudentWorkspace;',env);
 await env.change({id:'c'},{explicitly_added:false});assert.deepEqual(events,['saved','mutated','navigated']);
 events.length=0;env.saveNow=async()=>{throw new Error('Local draft save failed');};
 await env.change({id:'c'},{explicitly_added:false});assert.deepEqual(events,['Local draft save failed']);
 events.length=0;env.busy=true;
 await env.change({id:'c'},{explicitly_added:false});assert.deepEqual(events,['Finish the current activity before removing this class.']);
});
