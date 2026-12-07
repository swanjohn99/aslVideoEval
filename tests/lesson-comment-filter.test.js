import test from 'node:test';
import assert from 'node:assert/strict';
import {commentMatchesFilter, sortAndFilterThreadComments} from '../web/lesson-comment-filter.js';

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

test('sortAndFilterThreadComments: assignment_first sorts by student and keeps first response + first video',()=>{
  const thread = [
    {id:'__prompt__',is_prompt:true,is_teacher:true,author_id:'t',author_name:'Teacher',body:'Prompt',created_at:1},
    {id:'z-1',is_teacher:false,author_id:'sz',author_name:'Zoe',body:'First text',asset_id:null,created_at:10},
    {id:'a-1',is_teacher:false,author_id:'sa',author_name:'Alex',body:'First video',asset_id:'vid-a1',created_at:20},
    {id:'z-2',is_teacher:false,author_id:'sz',author_name:'Zoe',body:'First video',asset_id:'vid-z1',created_at:30},
    {id:'a-2',is_teacher:false,author_id:'sa',author_name:'Alex',body:'Redo video',asset_id:'vid-a2',created_at:40},
    {id:'z-3',is_teacher:false,author_id:'sz',author_name:'Zoe',body:'Redo video',asset_id:'vid-z2',created_at:50},
  ];

  const firstView = sortAndFilterThreadComments(thread, {
    filter: 'all',
    sortMode: 'assignment_first',
    isTeacher: true,
    userId: 't'
  });
  // Prompt first, then Alex (only 1st video because 1st response IS 1st video), then Zoe (1st text + 1st video)
  assert.deepEqual(firstView.items.map(i=>i.id), ['__prompt__','a-1','z-1','z-2']);
  assert.equal(firstView.hiddenByStudent.get('sa'), 1);
  assert.equal(firstView.hiddenByStudent.get('sz'), 1);

  // by_student keeps all responses grouped by student without chronological interleaving
  const allByStudent = sortAndFilterThreadComments(thread, {
    filter: 'all',
    sortMode: 'by_student',
    isTeacher: true,
    userId: 't'
  });
  assert.deepEqual(allByStudent.items.map(i=>i.id), ['__prompt__','a-1','a-2','z-1','z-2','z-3']);
  assert.equal(allByStudent.hiddenByStudent.size, 0);
});
