import test from 'node:test';
import assert from 'node:assert/strict';
import {navigateTeacherFeedbackTimestamp} from '../web/teacher-feedback-timestamp.js';

const review = () => ({id:'submission-1',feedback:[
  {id:'f1',start:3,note:'first'},{id:'f2',start:8,note:'second'}]});
const navigate = (overrides = {}) => {
  const active = review(), calls = [];
  const result = navigateTeacherFeedbackTimestamp({
    review: active, id:'f2', draft:null,
    captureInputs:()=>calls.push('capture'),
    hasContent:item=>!!item.note,
    beforeStage:()=>calls.push('remember'),
    afterStage:()=>calls.push('dirty'),
    select:id=>{calls.push('select:'+id);return true;},
    ...overrides
  });
  return {active,calls,result};
};

test('selecting a timestamp directly opens existing feedback without Done, closing or staging edits', () => {
  const {active,calls,result}=navigate();
  assert.equal(result,true);
  assert.deepEqual(calls,['capture','select:f2']);
  assert.equal(active.feedback.length,2);
});

test('timestamp navigation preserves an unsaved first feedback draft locally, without Done', () => {
  const pending={id:'draft',start:5,note:'newly typed',clips:[]};
  const {active,calls}=navigate({draft:{submissionId:'submission-1',item:pending}});
  assert.deepEqual(calls,['capture','remember','dirty','select:f2']);
  assert.equal(active.feedback[2],pending);
});

test('timestamp navigation discards blank draft placeholders rather than storing empty feedback', () => {
  const {active,calls}=navigate({draft:{submissionId:'submission-1',item:{id:'draft',note:'',clips:[]}}});
  assert.deepEqual(calls,['capture','select:f2']);
  assert.equal(active.feedback.length,2);
});

test('timestamp navigation does nothing when a marker no longer belongs to this submission', () => {
  const {active,calls,result}=navigate({id:'deleted'});
  assert.equal(result,false);
  assert.deepEqual(calls,[]);
  assert.equal(active.feedback.length,2);
});

test('switching timestamps never duplicates a locally staged feedback section', () => {
  const active=review(), pending={id:'draft',note:'already staged'};
  active.feedback.push(pending);
  let dirty=0;
  const result=navigateTeacherFeedbackTimestamp({review:active,id:'f2',
    draft:{submissionId:active.id,item:pending},
    captureInputs:()=>{},hasContent:()=>true,beforeStage:()=>{},afterStage:()=>dirty++,
    select:()=>true});
  assert.equal(result,true);
  assert.equal(dirty,0);
  assert.equal(active.feedback.length,3);
});
