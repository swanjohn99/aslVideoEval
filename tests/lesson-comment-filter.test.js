import test from 'node:test';
import assert from 'node:assert/strict';
import {commentMatchesFilter} from '../web/lesson-comment-filter.js';
const comments = [{author_id:'t',is_teacher:true},{author_id:'s',is_teacher:false},{author_id:'s2',is_teacher:false}];
const ids = (filter,teacher,user,items=comments) => items.filter(c=>commentMatchesFilter(c,filter,teacher,user)).map(c=>c.author_id);
test('opposite-role filter changes meaning with Studio mode',()=>{
  assert.deepEqual(ids('other_role',true,'t'),['s','s2']);
  assert.deepEqual(ids('other_role',false,'s'),['t']);
  assert.deepEqual(ids('mine',true,'t'),['t']);
  assert.deepEqual(ids('mine',false,'s'),['s']);
  assert.deepEqual(ids('all',true,'t'),['t','s','s2']);
  assert.deepEqual(ids('all',false,'s',comments.slice(0,2)),['t','s']);
  assert.deepEqual(ids('other_role',false,'s',[]),[]);
});
