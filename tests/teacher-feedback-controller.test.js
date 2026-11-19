import test from 'node:test';
import assert from 'node:assert/strict';
import {createTeacherFeedbackController, createReviewDraftStore,
  reviewDocument, hasPublicFeedback} from '../web/teacher-feedback-controller.js';

const identity = {accountId:'teacher',reviewId:'review',sourceAssetId:'source-1'};
const section = {id:'f1',start:2,end:3,note:'original',private_note:'private',clips:[]};
const memory = () => {
  const records = new Map();
  return {getItem:key => records.get(key) ?? null,
    setItem:(key,value) => {records.set(key,value);},
    removeItem:key => {records.delete(key);}, records};
};
const setup = (overrides={}) => {
  const storage=memory(), store=createReviewDraftStore({storage});
  const saved=[], actions=[], sent=[];
  const controller=createTeacherFeedbackController({store,makeRequestId:()=> 'request-1',
    sendDone:async payload => {sent.push(payload);return {edit_revision:2,review:payload.review};},
    onSaved:value=>saved.push(value), performAction:action=>actions.push(action), ...overrides});
  controller.open({...identity,canonicalReview:{feedback:[section]},editRevision:1});
  return {controller,store,storage,saved,actions,sent};
};
test('offline Done is durable locally and replays without replacing the feedback document', async () => {
  const x=setup();
  x.controller.changeSection('f1',{note:'completed offline'});
  const snapshot=x.controller.deferDone();
  assert.equal(x.sent.length,0);
  assert.equal(snapshot.pendingDone.payload.review.feedback[0].note,'completed offline');
  assert.equal(x.store.load(identity).pendingDone.payload.review.feedback[0].note,'completed offline');
  assert.equal(snapshot.saving,false);
  assert.equal(await x.controller.done(),true);
  assert.equal(x.sent.length,1);
  assert.equal(x.sent[0].review.feedback[0].note,'completed offline');
  assert.equal(x.controller.snapshot().pendingDone,null);
});

test('every editable field and deletion remains draft-only until Done', async () => {
  const x=setup();const c=x.controller;
  c.changeSection('f1',{start:8,end:10,note:'revised',private_note:'private changed',
    clips:[{id:'clip',asset_id:'a',subtitle:'corrected'}],purpose:'Explanation',category:'Grammar',label:'review'});
  assert.equal(c.snapshot().canonical.feedback[0].start,2);
  assert.equal(x.saved.length,0);
  c.setCorrection({id:'whole',asset_id:'whole-asset'});
  c.deleteSection('f1'); // Deleting the final selected section must retain Done.
  assert.equal(c.snapshot().draft.feedback.length,0);
  assert.equal(c.snapshot().canDone,true);
  assert.equal(c.snapshot().canPublish,false);
  assert.equal(await c.done(),true);
  assert.equal(x.sent[0].review.feedback.length,0);
  assert.equal(x.sent[0].review.correction.asset_id,'whole-asset');
  assert.equal(x.saved.length,1);
  assert.equal(c.snapshot().dirty,false);
});
test('blank Done starts an acknowledged review without empty timestamp; private notes do not permit Publish', async () => {
  const x=setup();
  x.controller.changeSection('f1',{note:'',private_note:''});
  assert.equal(await x.controller.done(),true);
  assert.deepEqual(x.sent[0].review.feedback,[]);
  assert.match(x.controller.snapshot().publishDisabledReason,/public feedback/i);
  assert.equal(hasPublicFeedback({feedback:[{private_note:'only private'}]}),false);
});
test('a fresh review cannot Publish before its first acknowledged Done', async () => {
  const x=setup();
  x.controller.open({...identity,canonicalReview:{feedback:[section]},editRevision:0});
  assert.equal(x.controller.snapshot().canPublish,false);
  assert.match(x.controller.snapshot().publishDisabledReason,/Press Done/);
  assert.equal(await x.controller.done(),true);
  assert.equal(x.controller.snapshot().canPublish,true);
});

test('unrelated library media update never acknowledges a local feedback draft', () => {
  const x=setup();
  x.controller.changeSection('f1',{note:'not yet saved'});
  x.controller.setMediaAvailability({f1:'ready'});
  x.controller.onWorkspaceUpdate({editRevision:1,
    canonicalReview:{feedback:[{...section,note:'stale server value'}]},
    mediaAvailability:{f1:'uploading'}});
  assert.equal(x.controller.snapshot().dirty,true);
  assert.equal(x.controller.snapshot().canonical.feedback[0].note,'original');
  assert.equal(x.controller.snapshot().draft.feedback[0].note,'not yet saved');
});
test('repeated Done is single-flight, coalesces latest destination and waits for clip registration', async () => {
  let release; const events=[];
  const x=setup({ensureWorkflow:async id => {events.push('workflow:'+id);await new Promise(resolve => {release=resolve;});return {workflow_id:'wf-clip',workflow_generation:2};},
    sendDone:async payload=>{events.push('done');return {edit_revision:2,review:payload.review};}});
  x.controller.changeSection('f1',{clips:[{job_id:'clip-job',id:'c1'}]});
  const a=x.controller.done({kind:'seek',time:5});
  const b=x.controller.done({kind:'seek',time:19});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events,['workflow:clip-job']);
  assert.equal(x.controller.snapshot().saving,true);
  release();
  assert.equal(await a,true);assert.equal(await b,true);
  assert.deepEqual(events,['workflow:clip-job','done']);
  assert.equal(x.controller.snapshot().canonical.feedback[0].clips[0].workflow_id,'wf-clip');
  assert.equal(x.controller.snapshot().canonical.feedback[0].clips[0].workflow_generation,2);
  assert.deepEqual(x.actions,[{kind:'seek',time:19}]);
});
test('failed implicit Done retains draft, freezes and unfreezes editor, never executes navigation', async () => {
  let fail=true;const ids=[];
  const x=setup({sendDone:async payload=>{
    ids.push(payload.client_request_id);
    if(fail) throw Object.assign(Error('network lost'),{status:503});
    return {edit_revision:2,review:payload.review};
  }});
  x.controller.changeSection('f1',{note:'persist me'});
  assert.equal(await x.controller.done({kind:'assignment',id:'next'}),false);
  assert.equal(x.actions.length,0);
  assert.equal(x.controller.snapshot().draft.feedback[0].note,'persist me');
  assert.equal(x.controller.snapshot().saving,false);
  assert.ok(x.store.load(identity).pendingDone);
  fail=false;
  assert.equal(await x.controller.done(),true);
  assert.deepEqual(ids,['request-1','request-1']);
});
test('reload during lost acknowledgement restores pending request, never treats it as saved', async () => {
  const x=setup({sendDone:async()=>{throw Error('offline');}});
  x.controller.changeSection('f1',{note:'offline draft'});
  assert.equal(await x.controller.done(),false);
  const replacement=createTeacherFeedbackController({store:x.store,
    makeRequestId:()=> 'WRONG-NEW-ID',sendDone:async payload=>{
      assert.equal(payload.client_request_id,'request-1');
      return {edit_revision:2,review:payload.review};
    }});
  replacement.open({...identity,canonicalReview:{feedback:[section]},editRevision:1});
  assert.equal(replacement.snapshot().dirty,true);
  assert.equal(await replacement.done(),true);
  assert.equal(replacement.snapshot().canonical.feedback[0].note,'offline draft');
});
test('remote revision conflict preserves local draft and requires explicit recovery', async () => {
  const x=setup();
  x.controller.changeSection('f1',{note:'local'});
  x.controller.onWorkspaceUpdate({canonicalReview:{feedback:[{...section,note:'remote'}]},editRevision:3});
  assert.equal(x.controller.snapshot().conflicted,true);
  await assert.rejects(x.controller.done(),/Resolve/);
  assert.equal(x.controller.snapshot().draft.feedback[0].note,'local');
  x.controller.retainDraft({canonicalReview:{feedback:[{...section,note:'remote'}]},editRevision:3});
  assert.equal(x.controller.snapshot().dirty,true);
  assert.equal(x.controller.snapshot().draft.feedback[0].note,'local');
  x.controller.reloadServer({canonicalReview:{feedback:[{...section,note:'remote'}]},editRevision:3});
  assert.equal(x.controller.snapshot().draft.feedback[0].note,'remote');
});
test('source replacement keeps original draft scoped to old asset', () => {
  const x=setup();
  x.controller.changeSection('f1',{note:'old source only'});
  x.controller.onWorkspaceUpdate({sourceAssetId:'replacement'});
  assert.equal(x.controller.snapshot().sourceReplaced,true);
  const alternate=createTeacherFeedbackController({store:x.store,sendDone:async()=>({})});
  alternate.open({...identity,sourceAssetId:'replacement',canonicalReview:{feedback:[]},editRevision:1});
  assert.deepEqual(alternate.snapshot().draft.feedback,[]);
  assert.equal(x.store.load(identity).document.feedback[0].note,'old source only');
});
test('publication gating considers dirty, pending, conflict and public content', async () => {
  const x=setup();x.controller.changeSection('f1',{note:'public'});
  assert.match(x.controller.snapshot().publishDisabledReason,/Press Done/);
  await x.controller.done();
  assert.equal(x.controller.snapshot().canPublish,true);
  x.controller.onWorkspaceUpdate({publicationState:{pending:true}});
  assert.equal(x.controller.snapshot().canPublish,false);
  assert.match(x.controller.snapshot().publishDisabledReason,/pending/);
});
test('transport excludes player position and assignment/library metadata', () => {
  const doc=reviewDocument({feedback:[{...section,player_position:40,clips:[]}],
    assignment_id:'assignment',library:[{secret:'x'}],session:{seek:30}});
  assert.equal(doc.assignment_id,undefined);
  assert.equal(doc.feedback[0].player_position,undefined);
  assert.equal(doc.feedback[0].private_note,'private');
});
