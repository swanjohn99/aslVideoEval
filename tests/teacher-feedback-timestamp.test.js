import test from 'node:test';
import assert from 'node:assert/strict';
import {navigateTeacherFeedbackTimestamp} from '../web/teacher-feedback-timestamp.js';
import {renderEvaluationMarkers,mountTeacherEvaluation} from '../web/teacher-studio-evaluation.js';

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
  assert.match(discussion,/canEdit:\(\)=>currentTarget\(\)&&canEvaluateVideo\(\)/);
  assert.match(discussion,/if\(canViewEvaluation\(\)\)openTeacherEvaluation\(false,null,Boolean\(evaluationEntries\(focusedComment\)\.length\)\)/);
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
  const timedMarkers=readFileSync(new URL('../web/studio-timed-markers.js',import.meta.url),'utf8');
  const discussion=readFileSync(new URL('../web/unit-discussion.js',import.meta.url),'utf8');
  assert.match(html,/<div class="unit-timeline">[\s\S]*?<input type="range"[^>]*>[\s\S]*?<div class="timeline-markers" data-evaluation-markers[^>]*><\/div>\s*<\/div>\s*<div class="unit-controls transport">/);
  assert.doesNotMatch(discussion,/evaluationId|showEvaluation\(entry\)/);
  assert.match(discussion,/if\(evaluationMode\)openTeacherEvaluation\(false,null,false\)/);
  assert.match(discussion,/range\.step=evaluationMode\?'0\.01':'0\.1'/);
  assert.match(editor,/const list=root\.querySelector\('\[data-evaluation-markers\]'\)/);
  assert.doesNotMatch(editor,/panel\.prepend\(add,list/);
  assert.match(editor,/export \{renderTimedMarkers as renderEvaluationMarkers\};/);
  assert.match(editor,/createTimedMarkerPlayback\(/);
  assert.match(timedMarkers,/marker\.setAttribute\('aria-current',\s*'true'\)/);
  assert.match(css,/\[data-evaluation-markers\] button\.is-playback-feedback\[aria-current="true"\]/);
});

function evaluationFixture(allowAuthoring){
  const doc={activeElement:null};
  class Node {
    constructor(id=''){this.id=id;this.ownerDocument=doc;this.children=[];this.dataset={};this.hidden=false;
      this.attributes={};this.listeners=new Map();this.classList={add(){},toggle(){}};this.paused=true;this.currentTime=0;this.duration=100;}
    append(...nodes){for(const node of nodes){node.parentElement=this;this.children.push(node);}}
    prepend(node){node.parentElement=this;this.children.unshift(node);}
    after(node){this.parentElement.append(node);}
    remove(){if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(n=>n!==this);this.parentElement=null;}
    replaceChildren(...nodes){this.children=[];this.append(...nodes);}
    closest(){return this.parentElement;}
    setAttribute(key,value){this.attributes[key]=value;}
    removeAttribute(key){delete this.attributes[key];if(key==='src')this.src='';}
    getAttribute(key){return key==='src'?this.src||null:this.attributes[key];}
    focus(){doc.activeElement=this;}
    click(){this.onclick?.();}
    addEventListener(key,fn){if(!this.listeners.has(key))this.listeners.set(key,new Set());this.listeners.get(key).add(fn);}
    removeEventListener(key,fn){this.listeners.get(key)?.delete(fn);}
    emit(key,event={}){for(const fn of this.listeners.get(key)||[])fn(event);}
    pause(){if(!this.paused){this.paused=true;this.emit('pause');}}
    async play(){this.paused=false;this.ended=false;this.emit('play');}
    load(){}
  }
  const panel=new Node(),list=new Node(),side=new Node(),player=new Node();
  const ids='feedback-resize-handle close-feedback feedback-text-editor feedback-clip-edit-controls feedback-clip-preview private-note feedback-start feedback-note editor-record editor-upload remove-feedback done-feedback attached-clips feedback-note-display published-feedback-text published-feedback-note feedback-clip-video no-feedback feedback-editor feedback-save-library editor-library feedback-clip-empty'.split(' ');
  const fields=Object.fromEntries(ids.map(id=>[id,new Node(id)]));
  panel.append(...Object.values(fields));
  for(const [parent,children] of [[new Node(),['private-note']],[new Node(),['feedback-start']],[new Node(),['done-feedback','remove-feedback','feedback-save-library']]]){
    panel.append(parent);for(const id of children){fields[id].remove();parent.append(fields[id]);}
  }
  panel.querySelectorAll=selector=>selector==='[id]'?Object.values(fields):[];
  const events=new Node();
  Object.assign(doc,{getElementById:()=>({cloneNode:()=>panel}),createElement:()=>new Node(),querySelector:()=>null,
    addEventListener:events.addEventListener.bind(events),removeEventListener:events.removeEventListener.bind(events)});
  const root={ownerDocument:doc,querySelector:selector=>selector==='.unit-comments'?side:list};
  const writes=[],notices=[];
  const controller=mountTeacherEvaluation(root,{player,allowAuthoring,notify:message=>notices.push(message),
    storage:{cachedPlaybackUrl:async id=>'blob:'+id,bindPlayer:async(node,id)=>{node.src='blob:'+id;}},
    chooseLibrary:()=>writes.push('library'),saveLibrary:()=>writes.push('saveLibrary')});
  const context={key:'video',canView:()=>true,canEdit:()=>true,seek:at=>{player.currentTime=at;return true;},
    entries:[{id:'first',start:3,end:3,note:'First',status:'published',clips:[]},
      {id:'second',start:8,end:8,note:'Second',status:'published',clips:[{asset_id:'clip'}]}],
    save:async(entry,remove,previous)=>{writes.push(entry);return [...previous.filter(e=>e.id!==entry.id),...(remove?[]:[entry])];}};
  function key(key){let prevented=false;events.emit('keydown',{key,target:{closest:()=>null},preventDefault:()=>{prevented=true;}});return prevented;}
  return {controller,context,fields,panel,list,player,writes,key,notices,events};
}

test('Student evaluation shares marker selection and playback without registering authoring actions',async()=>{
  const {controller,context,fields,panel,list,player,writes,key,events}=evaluationFixture(false);
  assert.equal(controller.open(context,{show:false}),true);
  assert.equal(controller.open(context,{createNew:true}),false);
  assert.equal(list.children.length,2);
  list.children[0].click();
  assert.equal(player.currentTime,3);
  assert.equal(panel.hidden,false);
  assert.equal(fields['published-feedback-note'].value,'First');
  assert.equal(fields['feedback-start'].readOnly,true);
  assert.equal(fields['private-note'].parentElement.parentElement,null);
  assert.equal(fields['done-feedback'].parentElement.parentElement,null);
  assert.equal(fields['editor-record'].onclick,undefined);
  assert.equal(fields['feedback-note'].oninput,undefined);
  for(const shortcut of ['m','r','f'])assert.equal(key(shortcut),false);
  assert.equal(key('n'),true);
  assert.equal(player.currentTime,8);
  assert.deepEqual(writes,[]);
  assert.equal(controller.hasPendingWork(),false);
  controller.close();
  player.currentTime=0;
  controller.open(context,{show:false});
  player.emit('seeking');await player.play();
  player.currentTime=3.1;player.emit('timeupdate');
  assert.equal(player.paused,true);
  assert.equal(list.children[0].attributes['aria-current'],'true');
  await player.play();player.currentTime=8.1;player.emit('timeupdate');
  await Promise.resolve();await Promise.resolve();
  const preview=fields['feedback-clip-video'];
  assert.equal(preview.paused,false);
  assert.equal(player.paused,true);
  preview.ended=true;preview.pause();preview.emit('ended');
  assert.equal(player.paused,false);
  assert.deepEqual(writes,[]);
  controller.destroy();
  assert.equal(player.listeners.get('play').size,0);
  assert.equal(events.listeners.get('keydown').size,0);
});

test('Read-only refresh updates the selected feedback instead of retaining stale data',()=>{
  const {controller,context,fields,list}=evaluationFixture(false);
  controller.open(context,{show:true});
  controller.open({...context,entries:[{...context.entries[0],note:'Updated'}]},{show:false});
  assert.equal(list.children.length,1);
  assert.equal(fields['published-feedback-note'].value,'Updated');
  controller.destroy();
});

test('Locked teacher uses same read-only view; eligible teacher can still edit',()=>{
  const {controller,context,fields,list,writes}=evaluationFixture(true);
  let editable=false;
  context.canEdit=()=>editable;
  controller.open(context,{show:true});
  assert.equal(fields['done-feedback'].hidden,true);
  assert.equal(fields['feedback-start'].readOnly,true);
  assert.equal(controller.open(context,{createNew:true}),false);
  assert.deepEqual(writes,[]);
  editable=true;
  controller.open(context,{show:false});
  list.children[0].click();
  assert.equal(fields['done-feedback'].hidden,false);
  assert.equal(fields['feedback-start'].readOnly,false);
  fields['feedback-note'].value='Edited';fields['feedback-note'].oninput();
  assert.equal(controller.hasPendingWork(),true);
  controller.destroy();
});

for(const allowAuthoring of [true,false]){
  test('Shared feedback close restores hidden panel state and preserves playback position: '+(allowAuthoring?'teacher':'student'),()=>{
    const {controller,context,fields,panel,list,player,writes}=evaluationFixture(allowAuthoring);
    controller.open(context,{show:false});
    list.children[0].click();
    assert.equal(panel.hidden,false);
    assert.equal(fields['close-feedback'].hidden,false);
    fields['close-feedback'].click();
    assert.equal(panel.hidden,true);
    assert.equal(player.currentTime,3);
    controller.open(context,{show:false});
    assert.equal(panel.hidden,true);
    list.children[1].click();
    assert.equal(panel.hidden,false);
    assert.equal(player.currentTime,8);
    assert.deepEqual(writes,[]);
    controller.destroy();
  });
}

test('Studio feedback occupies the complete navigation column for both shared and published review panels',async()=>{
  const {readFileSync}=await import('node:fs');
  const nav=readFileSync(new URL('../web/teacher-studio-navigation.css',import.meta.url),'utf8');
  const css=readFileSync(new URL('../web/unit-lesson-view.css',import.meta.url),'utf8');
  const app=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
  assert.ok(nav.includes(':has(>#unit-discussion:not([hidden]) #studio-evaluation-panel:not([hidden]),>#feedback-panel:not([hidden])) #video-list-panel{display:none!important}'));
  assert.ok(nav.includes('>#feedback-panel{display:flex!important;grid-row:1/-1}'));
  assert.ok(nav.includes('>#feedback-panel{grid-row:2}'));
  const html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
  assert.match(html, /id="close-feedback"[^>]*class="feedback-close-button"[^>]*aria-label="Close feedback panel"[^>]*><span aria-hidden="true">×<\/span> Close<\/button>/);
  assert.match(css, /\.feedback-panel>\.feedback-close-button:not\(\[hidden\]\)\{[^}]*min-width:48px;min-height:48px;[^}]*font-size:1rem/);
  assert.ok(app.includes("$('close-feedback').hidden = false;"));
  assert.ok(app.includes('publishedHasFeedback && dismissedPublishedFeedbackId !== view.submission.id'));
  assert.ok(app.includes('dismissedPublishedFeedbackId = submission().id;'));
  assert.ok(!app.includes('if (publishedPlayback() && !unitDiscussionContext) return;'));
});

test('Teacher Response Library opens and restores the Studio route on selection and cancellation', async () => {
  const {readFileSync}=await import('node:fs');
  const {runInNewContext}=await import('node:vm');
  const app=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
  // Exercise the actual Studio route callbacks, not just the standalone Library.
  const declaration=app.match(/^let state, revision = .*;$/m)?.[0];
  const start=app.indexOf('let sharedResponseLibrary=');
  const end=app.indexOf('function openLibrary(',start);
  assert.ok(declaration && start>=0 && end>start);
  const original='/studio?view=teaching&tab=lessons&class=c&unit=u&unit_lesson=l#feedback';
  const location=new URL(original,'https://clipresponse.example');
  const routes=[],chosen=[],events={};
  let callbacks,opened=false;
  const dialog={addEventListener:(name,fn)=>{events[name]=fn;}};
  const status={textContent:''};
  const sandbox={
    location,cloudStorage:true,isLmsTeacher:true,storage:{user:{id:'teacher'}},
    window:{history:{replaceState:(_state,_title,url)=>{
      routes.push(url);location.href=new URL(url,location).href;
    }}},
    // Simulate the browser global as well as its explicit window property.
    $:id=>id==='shared-response-library-dialog'?dialog:status,
    createResponseLibraryRequest:()=>()=>{},
    createTeachingLibrary:options=>{
      callbacks=options;
      return {setUser(){},open(){options.onOpen();},close(){options.onClose();}};
    },
    libraryUrl:type=>'/library?type='+type,
    openDialog:()=>{opened=true;},
    closeDialog:()=>{opened=false;events.close?.();}
  };
  sandbox.history=sandbox.window.history;
  runInNewContext(declaration+'\nstate={library:[]};\n'+app.slice(start,end)+
    '\nglobalThis.openResponse=openSharedResponseLibrary;',sandbox);
  sandbox.openResponse({select:true,onChoose:entry=>chosen.push(entry.id)});
  assert.equal(opened,true);
  assert.equal(location.pathname+location.search,'/library?type=response');
  callbacks.onClose();
  callbacks.onChoose({id:'selected'});
  assert.equal(opened,false);
  assert.deepEqual(chosen,['selected']);
  sandbox.openResponse({select:true,onChoose:()=>assert.fail('Cancelled selection')});
  events.cancel({preventDefault(){}});
  assert.equal(opened,false);
  assert.equal(location.pathname+location.search+location.hash,original);
  sandbox.openResponse({initial:{asset_id:'clip'}});
  assert.equal(opened,true);
  callbacks.onClose();
  assert.deepEqual(routes,Array.from({length:3},()=>['/library?type=response',original]).flat());
});

test('A metadata refresh preserves a new blank evaluation without saving or locking',t=>{
  const frame=globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame=callback=>callback();
  t.after(()=>{if(frame)globalThis.requestAnimationFrame=frame;else delete globalThis.requestAnimationFrame;});
  const {controller,context,fields,panel,writes}=evaluationFixture(true);
  const empty={...context,entries:[]};
  controller.open(empty,{createNew:true});
  assert.equal(panel.hidden,false);
  controller.open({...empty},{show:false});
  assert.equal(panel.hidden,false,'metadata refresh must preserve the blank authoring panel');
  assert.equal(fields['feedback-note'].readOnly,false);
  assert.deepEqual(writes,[]);
  controller.destroy();
});

test('A refresh still closes a saved evaluation removed remotely',()=>{
  const {controller,context,panel}=evaluationFixture(true);
  controller.open(context,{show:true});
  assert.equal(panel.hidden,false);
  controller.open({...context,entries:[]},{show:false});
  assert.equal(panel.hidden,true);
  controller.destroy();
});
