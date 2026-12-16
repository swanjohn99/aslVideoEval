import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {workspaceDocument,settleUntil} from '../helpers/workspace-template-dom.mjs';

test('Classes page routes exports to the authorized catalog and guards instructional Studio handoff',async t=>{
  const doc=workspaceDocument('classes.html');
  const lesson={id:'l',title:'Saved lesson',kind:'lesson',type:'lesson',publication_state:'published',comments:[]};
  const unit={id:'u',title:'Saved unit',publication_state:'published',items:[lesson],content_items:[lesson]};
  const course={id:'c',title:'Saved class',publication_state:'published',units:[unit]};
  const events=new Map(),exports=[],commands=[];
  let editable=true,options,openCount=0,closed=0,receive,picker,requests=0;
  const state=()=>({editable,readOnly:!editable,status:'clean',dashboard:{classes_teaching:[course]},
    classStates:{c:{revision:1,status:'clean'}},dirtyCount:0,saveableCount:0});
  const find=(host,label)=>host.querySelectorAll('button').find(b=>b.textContent===label);
  const host=doc.getElementById('teaching-classes');
  doc.querySelector=selector=>selector==='meta[name="classes-account"]'?{content:'teacher'}:
    selector==='meta[name="classes-user"]'?{content:JSON.stringify({id:'teacher',studio_view:'teaching'})}:null;
  Object.assign(globalThis,{
    document:doc,location:{origin:'https://example.invalid',search:'?view=teaching'},
    window:{addEventListener(name,fn){events.set(name,fn);}},
    prompt:()=> 'Exported class',alert(){},confirm:()=>true,
    classesReaderFixture:{
      catalog:config=>{options=config;return {
        async save(value){assert.equal(config.canExport(),true);assert.equal(await config.authorize(true),true);exports.push(value);return {status:'saved'};},
        async instantiate(){return {id:'copy',title:'Copied class',units:[]};},close(){closed++;}
      };},
      picker:config=>{picker=config;},
      adapter:({onChange})=>{receive=onChange;return {
        async load({beforeFresh}){await beforeFresh();onChange(state());},
        librarySource(id){assert.equal(editable,true);assert.equal(id,'c');return course;},
        async edit(command){commands.push(command);},close(){closed++;}
      };},
      organizer:()=>({load:async()=>{},classes:()=>[course],sortFor:()=>({}),
        rowRenderContext:()=>null,showDraft(){},dispose(){}}),
      request:async()=>{requests++;return {account_id:'teacher',user:{id:'teacher'},writes_available:true};},
      matches:()=>[{course,title:false,units:new Map([['u',{title:false,items:new Set()}]])}],
      render:(parent,results,render)=>parent.replaceChildren(...results.map(render)),
      decorate:(row)=>{const action=doc.createElement('div'),more=doc.createElement('div'),menu=doc.createElement('div');
        action.className='hierarchy-row-actions';more.className='browser-actions';menu.className='row-menu-options';
        more.append(menu);action.append(more);row.append(action);},
      icon:()=>doc.createElement('span'),
      openStudio:async()=>{openCount++;}
    }
  });
  t.after(()=>delete globalThis.classesReaderFixture);
  const doubles={
    'library-catalog.js':'export const createLibraryCatalog=globalThis.classesReaderFixture.catalog;',
    'class-library-ui.js':'export const openLibraryPicker=globalThis.classesReaderFixture.picker;',
    'workspace-store.js':'export const createClassStore=()=>({}),teacherClassNamespace=value=>value;',
    'classes-adapter.js':'export const createClassesAdapter=globalThis.classesReaderFixture.adapter;',
    'preview-transport.js':'export const request=globalThis.classesReaderFixture.request,createPreviewTransport=()=>({}),prepareClassSave=null;',
    'offline-shell.js':'export function registerClassesOffline(fn){fn(true);}',
    'release-guard.js':'export const refreshWithReleaseCheck=fn=>fn();',
    'class-organizer-ui.js':'export const createClassOrganizer=globalThis.classesReaderFixture.organizer;',
    'class-organization.js':'export const sortBrowserItems=items=>items,teacherGraceWarnings=()=>[],teacherClassBoundary=()=>null;',
    'class-browser.js':'export const browserSortHeader=()=>null,contentKindIcon=globalThis.classesReaderFixture.icon,decorateMenuIcons=()=>{},renderBrowserRows=globalThis.classesReaderFixture.render,jumpToClassYear=()=>{},decorateTeacherContentRow=globalThis.classesReaderFixture.decorate;',
    'cloud-portal-order.js':'export const searchTeachingClasses=globalThis.classesReaderFixture.matches,branchExpanded=()=>true,setBranchExpanded=()=>{},findCurrentClassNameMatch=()=>false;',
    'schedule-summary.js':'export const classesOutlineSchedule=()=>({label:"Dates",detail:"Dates"});',
    'node-editor.js':'export const openNodeEditor=()=>{},studioEditUrl=()=>"/studio?edit=1",isLinkedLibraryItem=()=>false;',
    'student-access-dialog.js':'export const openStudentAccessDialog=()=>{};',
    'submission-settings.js':'export const getNewClassSubmissionDefaults=async()=>({});',
    'background-activity-ui.js':'export const mountBackgroundActivity=()=>{};',
    'account-menu.js':'export const mountAccountMenu=()=>({setUser(){}}),signOutAccount=()=>{};',
    'studio-tab.js':'export const bindStudioLink=()=>{},openStudioTab=globalThis.classesReaderFixture.openStudio;',
    'student-classes-view.js':'export const startStudentClasses=()=>{};',
    'classes-render-reconcile.js':'export const classMatchSignature=()=>"",renderSignature=()=>"";'
  };
  const hooks=registerHooks({resolve(url,context,next){
    const stub=doubles[url.split('/').at(-1)];
    return stub?{shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(stub)}:next(url,context);
  }});
  t.after(()=>hooks.deregister());
  await import('../../web/classes-data/preview.js');
  await settleUntil(()=>Boolean(find(host,'Edit in Studio')));
  const click=async(label,container=host)=>{const action=find(container,label);assert.ok(action,label);assert.equal(action.disabled,false,label);action.onclick();await new Promise(resolve=>setImmediate(resolve));};
  await click('Save to Class Library');
  await settleUntil(()=>exports.length===1);
  const unitCard=host.querySelector('.teaching-unit');
  await click('Add to Library',unitCard);
  await settleUntil(()=>exports.length===2);
  await click('Add to Library',host.querySelector('.ordered-content-row'));
  await settleUntil(()=>exports.length===3);
  assert.deepEqual(exports.map(x=>x.library_type),['class','unit','lesson']);
  assert.ok(requests>=3);
  assert.equal(await options.authorize(false),true);
  await click('Edit in Studio');await settleUntil(()=>openCount===1);
  doc.getElementById('add-class-from-library').onclick();
  await settleUntil(()=>Boolean(picker));
  assert.equal(await picker.onChoose({id:'source',title:'Saved class',revision:1},'copy'),true);
  assert.equal(commands.at(-1).type,'create_from_library');
  const oldStudio=find(host,'Edit in Studio');
  editable=false;receive(state());await new Promise(resolve=>setImmediate(resolve));
  oldStudio.onclick();
  await settleUntil(()=>/read-only/.test(doc.getElementById('error').textContent));
  assert.equal(openCount,1);
  assert.equal(find(host,'Edit in Studio').disabled,true);
  assert.equal(options.canExport(),false);
  events.get('pagehide')();
  assert.equal(closed,2);
});
