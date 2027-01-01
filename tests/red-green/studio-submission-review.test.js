import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startLocalDevServer} from '../../scripts/dev-local.mjs';
import {saveStudentResponse} from '../../cloudflare/response-comment-blobs.js';
import {loadTeacherClassRevisions} from '../../cloudflare/class-blobs.js';

test('teacher review covers a submission without a discussion comment', async t=>{
  const stateDir=await mkdtemp(join(tmpdir(),'review-response-'));
  let app;
  t.after(async()=>{await app?.close(); await rm(stateDir,{recursive:true,force:true});});
  app=await startLocalDevServer({port:0,stateDir,demo:true});
  const {db,url}=app;
  const assignment='c1-u1-a1',student='demo-student-10';
  // A second assignment in the same class has no responses or comments.
  const target='c1-u2-a1';
  const course=await (await import('../../cloudflare/class-blobs.js')).loadTeacherClass(db,'demo-teacher-1','c1');
  const {gunzipSync}=await import('node:zlib');
  const item=JSON.parse(gunzipSync(Buffer.from(course.data))).units[1].items.find(i=>i.id===target);
  const submit=rev=>saveStudentResponse(db,student,target,{
    class_id:'c1',assignment_version:item.definition_revision,expected_student_revision:rev,client_request_id:'submit-'+rev,
    patch:{appendComment:{id:'answer-'+rev,purpose:'writtenSubmission',parentId:null,videoInstanceId:null,timestampMs:null,
      content:{richText:[{type:'p',children:[{type:'text',text:'My answer'}]}],videos:[]}}}
  });
  const counts=async()=> (await loadTeacherClassRevisions(db,'demo-teacher-1')).find(c=>c.class_id==='c1').activity[target].review_counts;
  async function review(rev,done=true,as='teacher',id=target){
    const login=await fetch(url+'/__dev/login?as='+as,{redirect:'manual'});
    return fetch(url+'/api/classes-data/lessons/'+id+'/student-comments/'+student+'/review',{
      method:'POST',headers:{cookie:login.headers.get('set-cookie').split(';')[0],'Content-Type':'application/json',Origin:url},
      body:JSON.stringify({class_id:'c1',done,expected_student_revision:id===assignment?1:0,expected_response_revision:rev})
    });
  }
  await submit(0);
  assert.equal((await review(1)).status,200,'RED-GREEN: a teacher can review submitted work without a comment');
  assert.deepEqual(await counts(),{remaining:0,reviewed:1,unknown:0});
  assert.equal((await review(1,false,'student')).status,403);
  assert.equal((await review(1,false,'teacher2')).status,403);
  assert.equal((await review(1,false)).status,200);
  assert.equal((await counts()).remaining,1);
  assert.equal((await review(1)).status,200);
  await submit(1);
  assert.equal((await counts()).remaining,1);
  assert.equal((await review(1)).status,409);
  assert.equal((await review(2)).status,200);
  assert.equal((await review(1,true,'teacher',assignment)).status,409);
});
