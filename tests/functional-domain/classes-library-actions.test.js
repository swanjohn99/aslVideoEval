import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {setImmediate as settle} from 'node:timers/promises';
import {exportBranchToLibrary} from '../../shared/classes-data/library-model.js';

test('Classes actions authorize each export and recheck ownership before opening Studio',async t=>{
  const nodes=[],fields=new Map(),listeners={},exports=[],studio=[];
  function element(){
    const node={dataset:{},value:'',classList:{add(){},toggle(){}},
      append(){},prepend(){},before(){},replaceWith(){},remove(){},setAttribute(){},
      querySelector:()=>element(),querySelectorAll:()=>[],get firstElementChild(){return element();}};
    nodes.push(node);
    return node;
  }
  const lesson={id:'l',title:'Lesson',kind:'lesson',type:'lesson'};
  const unit={id:'u',title:'Unit',items:[lesson],content_items:[lesson]};
  const course={id:'c',title:'Class',units:[unit]};
  const state={editable:true,dashboard:{classes_teaching:[course]},classStates:{c:{revision:1,status:'clean'}}};
  let account='teacher',closed=false,onAdapterChange=null;
  Object.assign(globalThis,{
    document:{getElementById(id){
      if(id==='account-menu-host')return null;
      if(!fields.has(id))fields.set(id,element());
      return fields.get(id);
    },createElement:element,querySelector:selector=>selector==='[data-authoring]'?element():null,querySelectorAll:selector=>selector==='dialog.classes-node-editor[open]'?[{dispatchEvent(){}}]:[],addEventListener(){}},
    location:{search:'',origin:'https://example.invalid'},
    window:{addEventListener:(name,fn)=>{listeners[name]=fn;},removeEventListener:(name,fn)=>{
      if(listeners[name]===fn)delete listeners[name];
    }},
    prompt:()=>course.title,alert(){},
    fixture:{nodes,element,course,studio,request:async()=>({account_id:account,writes_available:true}),
      adapter:({onChange})=>({load:()=>{onAdapterChange=onChange;onChange(state);},librarySource:()=>course,close(){}}),
      catalog:({authorize,canExport})=>({
        async addCopy(source,type,options={}){
          if(!canExport())throw Error('denied');
          const entry=exportBranchToLibrary(options.title?{...source,title:options.title}:source,type);
          if(!await authorize(true))throw Error('denied');
          exports.push(entry.library_type);
          return {status:'saved'};
        },
        close(){closed=true;}
      })}
  });
  const doubles={
    'library-catalog.js':'export const createLibraryCatalog=fixture.catalog;',
    'classes-adapter.js':'export const createClassesAdapter=fixture.adapter;',
    'preview-transport.js':'export const request=fixture.request,createPreviewTransport=()=>({}),prepareClassSave=null;',
    'workspace-store.js':'export const teacherClassNamespace=()=>({}),createClassStore=()=>({});',
    'class-organizer-ui.js':'export const createClassOrganizer=()=>({load(){fixture.nodes.length=0;},dispose(){},classes:()=>[fixture.course],sortFor:()=>"manual"});',
    'class-browser.js':'export const browserSortHeader=null,contentKindIcon=fixture.element,decorateMenuIcons=()=>{},renderBrowserRows=(host,rows,render)=>rows.forEach(render),jumpToClassYear=null,decorateTeacherContentRow=()=>{};',
    'cloud-portal-order.js':'export const searchTeachingClasses=()=>[{course:fixture.course,units:new Map()}],branchExpanded=()=>true,setBranchExpanded=null,findCurrentClassNameMatch=null;',
    'controls.js':'export const cloneHtmlTemplate=fixture.element,el=(tag,cls,text)=>{const n=fixture.element();if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;},button=(t,fn)=>{const b=el("button","",t);b.onclick=fn;return b;};',
    'node-editor.js':'export const openNodeEditor=null,isLinkedLibraryItem=()=>false;',
    'studio-tab.js':'export const bindStudioLink=()=>{};',
    'studio-authoring.js':'export const mountAuthoring=async(root,options)=>{fixture.studio.push(options.source.nodeId);return {active:()=>true,dispose(){}};};',
    'cloudflare-storage.js':'export class CloudflareStorage {setUser(){}}',
    'background-activity-ui.js':'export function mountBackgroundActivity(){}',
    'offline-shell.js':'export function registerClassesOffline(){}'
  };
  const hooks=registerHooks({resolve(url,context,next){
    const parent=context.parentURL||'';
    const match=parent.endsWith('/preview.js')||parent.endsWith('/instructional-tree.js')||parent.endsWith('/instructional-actions.js')||parent.endsWith('/hierarchy-ui.js');
    const source=match&&doubles[url.split('/').at(-1)];
    return source?{shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(source)}:next(url,context);
  }});
  t.after(()=>hooks.deregister());
  await import('../../web/studio-connectivity.js');
  await import('../../web/classes-data/preview.js');
  await settle();
  const error=()=>fields.get('error').textContent;
  assert.equal(error(),'');
  const actions=label=>nodes.filter(node=>node.textContent===label);
  const add=actions('Add to Library'),edit=actions('Edit in Studio')[0];
  assert.equal(add.length,3);
  for(const action of [...add,edit]){
    action.onclick();
    await settle();
    assert.equal(error(),'');
  }
  assert.deepEqual(exports,['class','unit','lesson']);
  assert.deepEqual(studio,['l']);
  account='other';
  add[0].onclick();
  await settle();
  assert.equal(error(),'denied');
  assert.equal(exports.length,3);
  state.editable=false;
  onAdapterChange(state);
  edit.onclick();
  await settle();
  assert.match(error(),/read-only/);
  assert.equal(studio.length,1);
  listeners.pagehide();
  assert.equal(closed,true);
});
