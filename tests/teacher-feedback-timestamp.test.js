import test from 'node:test';
import assert from 'node:assert/strict';
import {navigateTeacherFeedbackTimestamp} from '../web/teacher-feedback-timestamp.js';
import {renderEvaluationMarkers} from '../web/teacher-studio-evaluation.js';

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

test('restored Studio editor retains explicit save and production playback integration', async () => {
  const {readFileSync}=await import('node:fs');
  const editor=readFileSync(new URL('../web/teacher-studio-evaluation.js',import.meta.url),'utf8');
  const discussion=readFileSync(new URL('../web/unit-discussion.js',import.meta.url),'utf8');
  assert.match(editor,/createFeedbackHandoff\(\{/);
  assert.match(editor,/await resume\(\)/);
  assert.match(editor,/!hasContent\(item\)&&!context\.entries\.some/);
  assert.match(editor,/remove\.textContent='Remove clip'/);
  assert.match(editor,/value<=player\.duration/);
  assert.match(editor,/pending\.set\(item\.id,structuredClone\(item\)\)/);
  assert.match(discussion,/canEdit:\(\)=>!destroyed/);
  assert.match(discussion,/if\(canEvaluateVideo\(\)\)openTeacherEvaluation\(false,null,Boolean\(evaluationEntries\(focusedComment\)\.length\)\)/);
});

test('Teacher evaluation buttons sort chronologically, show ranges and local state, and select the correct entry',()=>{
  const doc={activeElement:null,createElement:()=>({
    dataset:{},attributes:{},setAttribute(key,value){this.attributes[key]=value;},
    focus(){doc.activeElement=this;}
  })};
  const row={ownerDocument:doc,children:[],replaceChildren(){this.children=[];},append(marker){this.children.push(marker);}};
  const selected=[];
  const feedback=[{id:'late',start:72,end:75,status:'published'},{id:'early',start:4,status:'draft'},{id:'middle',start:12,status:'draft'}];
  const options={selectedId:'middle',unsavedIds:new Set(['early']),onSelect:entry=>selected.push(entry.id)};
  renderEvaluationMarkers(row,feedback,options);
  assert.deepEqual(row.children.map(x=>x.textContent),['00:04 · Unsaved','00:12 · Draft','01:12–01:15']);
  assert.deepEqual(row.children.map(x=>x.attributes['aria-pressed']),['false','true','false']);
  assert.ok(row.children.every(x=>x.type==='button'));
  row.children[1].focus();row.children[1].onclick();
  assert.deepEqual(selected,['middle']);
  renderEvaluationMarkers(row,feedback,options);
  assert.equal(doc.activeElement,row.children[1]);
  renderEvaluationMarkers(row,[],options);
  assert.equal(row.hidden,true);assert.equal(row.children.length,0);
});

test('evaluation row lives inside the seeker before playback controls, separate from student dots',async()=>{
  const {readFileSync}=await import('node:fs');
  const html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
  const css=readFileSync(new URL('../web/unit-lesson-view.css',import.meta.url),'utf8');
  const editor=readFileSync(new URL('../web/teacher-studio-evaluation.js',import.meta.url),'utf8');
  const discussion=readFileSync(new URL('../web/unit-discussion.js',import.meta.url),'utf8');
  assert.match(html,/<div class="unit-timeline">[\s\S]*?<input type="range"[^>]*>[\s\S]*?<div class="timeline-markers" data-evaluation-markers[^>]*><\/div>\s*<\/div>\s*<div class="unit-controls transport">/);
  assert.match(discussion,/if\(!isTeacher\)for\(const entry of feedback\)/);
  assert.match(discussion,/range\.step=evaluationMode\?'0\.01':'0\.1'/);
  assert.match(editor,/const list=root\.querySelector\('\[data-evaluation-markers\]'\)/);
  assert.doesNotMatch(editor,/panel\.prepend\(add,list/);
  assert.match(editor,/marker\.setAttribute\('aria-current','true'\)/);
  assert.match(css,/\[data-evaluation-markers\] button\.is-playback-feedback\[aria-current="true"\]/);
});
