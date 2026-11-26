import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudioNavigation} from '../web/studio-navigation.js';
test('visit memory restores an eligible lesson and submission within its unit only',()=>{
  const nav=createStudioNavigation(), context={classId:'c',unitId:'u'};
  nav.remember('teacher',context,'lessons',{itemId:'l2'});
  nav.remember('teacher',context,'assignments',{itemId:'a2',submissionId:'s2'});
  const rows=[{id:'s1',assignment_id:'a2'},{id:'s2',assignment_id:'a2'}];
  assert.equal(nav.resolve('teacher',context,'lessons',['l1','l2']).itemId,'l2');
  assert.equal(nav.resolve('student',context,'lessons',['l1','l2']).itemId,'l1');
  assert.equal(nav.resolve('teacher',{...context,unitId:'other'},'lessons',['l1','l2']).itemId,'l1');
  assert.equal(nav.resolve('teacher',context,'assignments',['a1','a2'],rows).submissionId,'s2');
  assert.equal(nav.resolve('teacher',context,'assignments',['a2'],rows.slice(0,1)).submissionId,'s1');
  assert.equal(nav.resolve('teacher',context,'lessons',[]).itemId,null);
  nav.clear();
  assert.equal(nav.resolve('teacher',context,'lessons',['l1','l2']).itemId,'l1');
});
test('scroll memory is independent by scope and content kind',()=>{
  const nav=createStudioNavigation();
  nav.savePosition('teacher','lessons',{scrollTop:120});
  nav.savePosition('teacher','assignments',{scrollTop:300});
  assert.equal(nav.position('teacher','lessons').scrollTop,120);
  assert.equal(nav.position('teacher','assignments').scrollTop,300);
  assert.equal(nav.position('student','lessons'),undefined);
});
