import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {runInNewContext} from 'node:vm';
import {setTimeout as delay} from 'node:timers/promises';
import {parseHTML} from 'linkedom';
import ts from 'typescript';
import {outcome} from '../scripts/ci-rapid-proof.mjs';
import {injectedRead} from '../scripts/ci-wiring-mutations.mjs';

const app = resolve(process.env.CI_WIRING_APP || '.');
const read = process.env.CI_WIRING_MUTATION
  ? injectedRead(app,process.env.CI_WIRING_MUTATION)
  : file => readFileSync(resolve(app, file), 'utf8');
const applicationImport = file => import(pathToFileURL(resolve(app, file)).href);
const route = '/studio?view=teaching&tab=lessons&class=fixture#feedback';
const names = [
  'chooseStudioFeedbackLibrary', 'saveStudioFeedbackLibrary',
  'leaveResponseLibraryRoute', 'openSharedResponseLibrary', 'openDialog', 'closeDialog'
];
const bindings = ['sharedResponseLibrary','dialogReturnFocus'];

function callbackSource() {
  const source=ts.createSourceFile('web/app.js',read('web/app.js'),ts.ScriptTarget.Latest,true);
  const found=new Map();
  for(const statement of source.statements){
    if(ts.isFunctionDeclaration(statement)&&names.includes(statement.name?.text))
      found.set(statement.name.text,statement.getText(source));
    if(ts.isVariableStatement(statement)){
      for(const declaration of statement.declarationList.declarations){
        if(bindings.includes(declaration.name.getText(source)))found.set(declaration.name.getText(source),statement.getText(source));
      }
    }
  }
  for(const name of [...names,...bindings])assert.ok(found.has(name),'Missing audited application declaration '+name);
  return [...found.values()].join('\n');
}

async function ready(predicate, description) {
  for(let i=0;i<40;i++){
    if(predicate())return;
    await delay(10);
  }
  assert.ok(predicate(),description);
}

async function fixture(t,{pending=false}={}) {
  const [{mountTeacherEvaluation},{createTeachingLibrary},{createResponseLibraryRequest},
    {flattenLessonText},{libraryUrl}]=await Promise.all([
    applicationImport('web/teacher-studio-evaluation.js'),applicationImport('web/teaching-library.js'),
    applicationImport('web/response-library-adapter.js'),applicationImport('web/assignment-lesson.js'),
    applicationImport('web/library-route.js')
  ]);
  const {window,document}=parseHTML('<html><body>'+read('web/templates/studio-feedback.html')+
    '<div id="evaluation"><div class="unit-comments"></div><div data-evaluation-markers></div></div>'+
    '<video id="play"></video><dialog id="shared-response-library-dialog"><p id="response-library-status"></p>'+
    '<div id="teaching-library-host">'+read('web/templates/teaching-library.html')+'</div></dialog>'+read('web/templates/library-confirmation-dialogs.html')+read('web/templates/collection-tag-picker.html')+'</body></html>');
  const byId=id=>[...document.querySelectorAll('[id="'+id+'"]')].find(node=>!node.parentElement?.closest('template'))||null;
  document.getElementById=byId;
  const dialog=byId('shared-response-library-dialog');
  const origin='https://clipresponse.invalid';
  const location=new URL(route,origin);
  const local=new Map();
  const viewport=new EventTarget();
  const browser={
    addEventListener:viewport.addEventListener.bind(viewport),
    removeEventListener:viewport.removeEventListener.bind(viewport),dispatchEvent:viewport.dispatchEvent.bind(viewport),
    history:{replaceState(_state,_title,url){location.href=new URL(url,origin).href;}},
    location,confirm:()=>true
  };
  const localStorage={getItem:key=>local.get(key)||null,setItem:(key,value)=>local.set(key,value),removeItem:key=>local.delete(key)};
  const globals={window:browser,document,location,localStorage,Node:window.Node,CustomEvent:window.CustomEvent,HTMLElement:window.HTMLElement,MutationObserver:window.MutationObserver,
    requestAnimationFrame:fn=>{fn();return 1;},cancelAnimationFrame(){},confirm:()=>true};
  const savedGlobals=new Map(Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});
  t.after(()=>{
    for(const [key,descriptor] of savedGlobals){
      if(descriptor)Object.defineProperty(globalThis,key,descriptor);
      else delete globalThis[key];
    }
  });
  const initVideo=node=>{Object.assign(node,{pause(){},load(){},play:async()=>{},currentTime:0,duration:60,paused:true});};
  for(const node of document.querySelectorAll('video'))initVideo(node);
  const originalMatches=window.HTMLElement.prototype.matches;
  Object.assign(window.HTMLElement.prototype,{pause(){},load(){},play:async()=>{},
    matches(selector){return selector===':popover-open'?this.hasAttribute('data-pilot-popover'):originalMatches.call(this,selector);},
    scrollIntoView(){},hidePopover(){this.removeAttribute('data-pilot-popover');},
    showPopover(){this.setAttribute('data-pilot-popover','');}
  });
  t.after(()=>{window.HTMLElement.prototype.matches=originalMatches;});
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new window.Event('close'));};
  const state={library:[{id:'source',title:'Library clip',asset_id:pending?'local:pending-source':'source-asset',job_id:pending?'fixture-job':null,description:'Library note'},...(pending?[{id:'ready',title:'Ready clip',asset_id:'ready-asset',description:'Ready note'}]:[])]};
  let persisted=structuredClone(state.library);
  let writes=0,reviewWrites=0,failSave=false,editable=true;
  const notices=[];
  const storage={user:{id:'fixture-teacher'},bindPlayer(){},cachedPlaybackUrl:async id=>origin+'/'+id};
  const notify=message=>notices.push(message);
  const sandbox={...globals,state,storage,$:byId,createTeachingLibrary,createResponseLibraryRequest,flattenLessonText,libraryUrl,
    cloudStorage:true,isLmsTeacher:true,isLmsStudent:false,applyShortcutLabels(){},hideCorrection(){},pausePreview(){},currentDialog:()=>null,
    notify,reportError:notify,dirty(){},async saveNow(){
      if(failSave)throw Error('Synthetic save failure');
      writes++;persisted=structuredClone(state.library);
    }};
  const callbacks=runInNewContext(callbackSource()+'\n({chooseStudioFeedbackLibrary,saveStudioFeedbackLibrary})',sandbox);
  const player=byId('play');
  const evaluation=mountTeacherEvaluation(byId('evaluation'),{player,storage,notify,
    chooseLibrary:callbacks.chooseStudioFeedbackLibrary,saveLibrary:callbacks.saveStudioFeedbackLibrary});
  const entries=[{id:'a',start:2,note:'Public note',private_note:'Private student note',
    clips:[{id:'clip',title:'Saved evaluation',asset_id:'synced-asset'}]},
    {id:'b',start:12,note:'Untouched draft',private_note:'',clips:[]}];
  const context={key:'eval',entries,canView:()=>true,canEdit:()=>editable,seek:()=>true,
    save:async()=>{reviewWrites++;},publish:async()=>{reviewWrites++;}};
  t.after(()=>evaluation.destroy());
  const select=id=>evaluation.open(context,{entryId:id});
  const click=id=>{
    const control=byId(id);
    assert.ok(control,'Production control '+id+' must exist');
    assert.equal(control.disabled,false,'Production control '+id+' must be enabled');
    control.dispatchEvent(new window.Event('click',{bubbles:true,cancelable:true}));
  };
  select('a');
  return {Event:window.Event,click,byId,dialog,location,select,notices,setEditable:value=>{editable=value;},
    failSave:value=>{failSave=value;},readback:()=>structuredClone(persisted),
    writes:()=>writes,reviewWrites:()=>reviewWrites,entries};
}

test('[659-library-save] saves the public Evaluation through the shared Library',async t=>{
  const f=await fixture(t);
  f.click('studio-evaluation-feedback-save-library');
  assert.equal(f.dialog.open,true,'Save opens the actual Library dialog on first click');
  assert.equal(f.byId('teaching-library-title').value,'Saved evaluation');
  f.click('teaching-library-save');
  await ready(()=>f.writes()===1||!f.byId('teaching-library-validation-error').hidden,'Library adapter writes the saved response');
  assert.equal(f.writes(),1,f.byId('teaching-library-validation-error').textContent);
  const entry=f.readback().find(e=>e.asset_id==='synced-asset');
  outcome(t,[entry.asset_id,entry.description],['synced-asset','Public note'],'Stored response retains the synced asset and public note');
  assert.ok(!JSON.stringify(entry).includes('Private student note'));
  assert.equal(f.writes(),1);
  assert.equal(f.reviewWrites(),0);
});

test('[659-library-attach] the selected response changes the intended Evaluation draft',async t=>{
  const f=await fixture(t);
  f.click('studio-evaluation-editor-library');
  assert.equal(f.dialog.open,true,'Add opens the actual Library dialog on first click');
  await ready(()=>f.byId('teaching-library-page').querySelector('[data-entry-id="source"]'),'Library renders the stored source');
  const row=f.byId('teaching-library-page').querySelector('[data-entry-id="source"]');
  const select=row.querySelector('.library-select-entry');
  select.click();
  await ready(()=>!f.dialog.open,'Selecting closes the shared dialog');
  assert.equal(f.byId('studio-evaluation-feedback-note').value,'Library note');
  outcome(t,f.byId('studio-evaluation-feedback-clip-video').dataset.evaluationAsset,'source-asset','Selection updates the chosen Evaluation media');
  assert.equal(f.entries[1].note,'Untouched draft');
  assert.equal(f.writes(),0);
  assert.equal(f.reviewWrites(),0);
});

test('[659-library-guards] cancellation, a marker switch and read-only state preserve drafts',async t=>{
  const f=await fixture(t);
  f.click('studio-evaluation-editor-library');
  assert.equal(f.dialog.open,true);
  f.dialog.dispatchEvent(new f.Event('cancel',{cancelable:true}));
  assert.equal(f.dialog.open,false);
  assert.equal(f.location.pathname+f.location.search+f.location.hash,route);
  assert.equal(f.byId('studio-evaluation-feedback-note').value,'Public note');

  f.click('studio-evaluation-editor-library');
  const button=await sourceSelect(f);
  f.select('b');
  button.click();
  assert.equal(f.dialog.open,false);
  outcome(t,f.byId('studio-evaluation-feedback-note').value,'Untouched draft','Late selection preserves the new marker');
  f.setEditable(false);
  f.select('b');
  assert.equal(f.byId('studio-evaluation-editor-library').disabled,true);
  f.byId('studio-evaluation-editor-library').dispatchEvent(new f.Event('click'));
  assert.equal(f.dialog.open,false);
  assert.equal(f.writes(),0);
  assert.equal(f.reviewWrites(),0);
});

test('[659-library-retry] restores the route and retries one failed Library save',async t=>{
  const f=await fixture(t);
  f.click('studio-evaluation-feedback-save-library');
  f.click('teaching-library-close');
  assert.equal(f.dialog.open,false);
  assert.equal(f.location.pathname+f.location.search+f.location.hash,route);
  f.click('studio-evaluation-feedback-save-library');
  assert.equal(f.dialog.open,true);
  f.failSave(true);
  f.click('teaching-library-save');
  const error=f.byId('teaching-library-validation-error');
  await ready(()=>error.textContent.includes('Synthetic save failure'),'Shows failed Library write');
  assert.deepEqual(f.readback().map(e=>e.id),['source']);
  assert.equal(f.writes(),0);
  assert.equal(f.byId('teaching-library-title').value,'Saved evaluation');
  f.failSave(false);
  f.click('teaching-library-save');
  await ready(()=>f.writes()===1,'Retries the retained Library draft');
  outcome(t,f.readback().filter(e=>e.asset_id==='synced-asset').length,1,'Retry persists exactly one Library entry');
  assert.equal(f.reviewWrites(),0);
});

async function sourceSelect(f){
  const row=()=>f.byId('teaching-library-page').querySelector('[data-entry-id="source"]');
  await ready(row,'Library renders the stored source');
  return row().querySelector('.library-select-entry');
}


test('[659-library-pending] a pending Library response causes no attachment or write',async t=>{
  const f=await fixture(t,{pending:true});
  f.click('studio-evaluation-editor-library');
  const page=f.byId('teaching-library-page');
  await ready(()=>page.querySelector('[data-entry-id="ready"]'),'Wait for the Library read');
  const button=page.querySelector('[data-entry-id="source"] .library-select-entry');
  if(button&&!button.disabled&&!button.hidden){
    button.click();
    assert.ok(f.notices.some(message=>message.includes('finish synchronizing')));
  }
  outcome(t,f.byId('studio-evaluation-feedback-clip-video').dataset.evaluationAsset,'synced-asset','Pending response preserves the original media');
  assert.equal(f.byId('studio-evaluation-feedback-note').value,'Public note');
  assert.equal(f.writes(),0);
  assert.equal(f.reviewWrites(),0);
});

test('[659-authoring-back] Authoring Back preserves an active draft and returns after it clears',async t=>{
  const {mountAuthoring}=await applicationImport('web/studio-authoring.js');
  const {document}=parseHTML('<html><body><section id="parent"></section><section id="authoring">'+
    '<button data-authoring-back></button><p data-authoring-status></p></section></body></html>');
  const root=document.getElementById('authoring'),parent=document.getElementById('parent');
  const window=new EventTarget();
  const parentState={filter:'draft'};
  let saving=false,moves=0,exits=0;
  window.history={state:parentState,pushState(state){this.state=state;},
    replaceState(state){this.state=state;},back(){moves++;}};
  document.defaultView.scrollTo=()=>{};
  const session=await mountAuthoring(root,{source:{accountId:'teacher',documentId:'fixture',workspace:'assignment',nodeId:'lesson'},
    locks:{request:(name,options,grant)=>grant({name})},historyWindow:window,parentRegions:[parent],canEdit:()=>true,
    pendingWork:()=>({saving}),actions:{back(){exits++;session.dispose();}}});
  t.after(()=>session.dispose());
  const click=()=>root.querySelector('[data-authoring-back]').click();
  const arrive=()=>{window.history.state=parentState;window.dispatchEvent(new Event('popstate'));};
  click();
  saving=true;
  arrive();
  assert.equal(exits,0);
  assert.equal(session.active(),true);
  assert.match(root.querySelector('[data-authoring-status]').textContent,/saving/i);
  assert.equal(parent.hidden,true);
  saving=false;
  click();
  assert.equal(moves,2);
  arrive();
  outcome(t,session.active(),false,'Approved Back restores the parent instead of remaining in Authoring');
  assert.equal(parent.hidden,false);
  assert.equal(exits,1);
  assert.deepEqual(window.history.state,parentState);
});
