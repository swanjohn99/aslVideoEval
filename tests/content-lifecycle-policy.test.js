import test from 'node:test';
import assert from 'node:assert/strict';
import {participationPolicy,moveSchedule} from '../web/content-lifecycle-policy.js';
const course={kind:'class',publication_state:'published',starts_at:10,ends_at:20};
const unit={kind:'unit',publication_state:'published',starts_at:10,ends_at:20};
test('assignment remains open after ancestor closure while ordinary participation closes',()=>{
  const assignment={kind:'assignment',publication_state:'published',starts_at:15,closes_at:40};
  assert.equal(participationPolicy([course,unit,assignment],25).can_participate,true);
  assert.equal(participationPolicy([course,unit,{...assignment,kind:'lesson',ends_at:40}],25).can_participate,false);
  assert.equal(participationPolicy([course,unit,assignment],40).can_participate,false);
  assert.equal(participationPolicy([{...course,archived_at:1},unit,assignment],25).can_participate,true);
});
test('draft ancestors hide descendants and future ordinary lessons remain readable',()=>{
  const lesson={kind:'lesson',publication_state:'published',starts_at:15,ends_at:40};
  assert.equal(participationPolicy([course,unit,lesson],12).can_read,true);
  assert.equal(participationPolicy([course,unit,lesson],12).can_participate,false);
  assert.equal(participationPolicy([{...course,publication_state:'draft'},unit,lesson],16).can_read,false);
});
test('schedule moves preserve leaf duration and protect manual closures',()=>{
  const lesson={id:'lesson',kind:'lesson',starts_at:10,ends_at:20};
  assert.deepEqual(moveSchedule(lesson,n=>n+5),{...lesson,starts_at:15,ends_at:25});
  assert.equal(moveSchedule({...lesson,end_origin:'manual_close'},n=>n+5).ends_at,20);
  assert.throws(()=>moveSchedule({...lesson,end_origin:'manual_close'},n=>n+10),{code:'INVALID_SCHEDULE'});
  assert.equal(moveSchedule({...lesson,ends_at:null},n=>n+10).ends_at,null);
});
