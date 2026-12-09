import test from 'node:test';
import assert from 'node:assert/strict';
import {createCommentController} from '../web/classes-data/comment-controller.js';
import {createMemoryClassStorage} from '../web/classes-data/workspace-store.js';
const path='/api/classes-data/lessons/l/comments?class_id=c';
const base={lesson_id:'l',class_id:'c',comments_private:false,teacher_revision:1,teacher_comments:[{id:'t'}],student_threads:[{student_id:'a',student_revision:1,teacher_revision:0,comments:[{id:'a1'}],teacher_replies:[]},{student_id:'b',student_revision:1,teacher_revision:0,comments:[{id:'b1'}],teacher_replies:[]}]};
const manifest=s=>({comments_private:s.comments_private,teacher_revision:s.teacher_revision,student_revisions:s.student_threads.map(({student_id,student_revision,teacher_revision,reviewed_at})=>({student_id,student_revision,teacher_revision,reviewed_at}))});
function setup(){
 let state=structuredClone(base),calls=[];
 const request=async(p,o)=>{
  calls.push(p);
  if(o?.method==='POST'){const b=JSON.parse(o.body);state.teacher_comments=b.comments;state.teacher_revision++;return {revision:state.teacher_revision,comments_private:state.comments_private,comments:b.comments};}
  if(p.includes('/revisions?'))return manifest(state);
  const ids=new URL(p,'http://local').searchParams.get('student_ids');
  return structuredClone(ids===null?state:{...state,student_threads:state.student_threads.filter(t=>ids.split(',').includes(t.student_id))});
 };
 const controller=createCommentController({accountId:'teacher',isTeacher:true,request,storage:createMemoryClassStorage(),channelFactory:null,online:()=>true});
 return {controller,calls,get state(){return state;},set state(s){state=s;}};
}
test('cold load, unchanged manifest, changed student only, review metadata',async()=>{
 const f=setup(),c=f.controller;
 await c.load(path);await c.load(path,{force:true});
 assert.equal(f.calls.length,2);assert.match(f.calls[1],/revisions/);
 f.state.student_threads[1].student_revision=2;f.state.student_threads[1].comments.push({id:'b2'});
 const updated=await c.load(path,{force:true});
 assert.match(f.calls.at(-1),/teacher=0&student_ids=b/);
 assert.equal(updated.student_threads[0].comments[0].id,'a1');
 assert.equal(updated.student_threads[1].comments.length,2);
 f.state.student_threads[0].reviewed_at=123;
 assert.equal((await c.load(path,{force:true})).student_threads[0].reviewed_at,123);
 assert.match(f.calls.at(-1),/revisions/);c.close();
});
test('save acknowledgement replaces own document without a second GET',async()=>{
 const f=setup(),c=f.controller;
 await c.load(path);
 await c.request('/api/classes-data/lessons/l/teacher-comments',{method:'POST',body:JSON.stringify({class_id:'c',expected_revision:1,comments:[{id:'new'}]})});
 assert.equal((await c.load(path,{local:true})).teacher_comments[0].id,'new');
 assert.equal(f.calls.length,2);c.close();
});
test('privacy transition discards formerly public threads',async()=>{
 const f=setup(),c=f.controller;await c.load(path);
 f.state.comments_private=true;f.state.student_threads=f.state.student_threads.slice(0,1);
 const s=await c.load(path,{force:true});assert.equal(s.student_threads.length,1);assert.equal(s.comments_private,true);c.close();
});
test('403 clears cached content and offline does not restore it',async()=>{
 let denied=false,offline=false;const storage=createMemoryClassStorage();
 const c=createCommentController({accountId:'student',isTeacher:false,storage,channelFactory:null,online:()=>!offline,request:async()=>{if(denied)throw Object.assign(Error('denied'),{status:403});return base;}});
 await c.load(path);denied=true;await assert.rejects(c.load(path),/denied/);offline=true;
 await assert.rejects(c.load(path),/denied/);c.close();
});
