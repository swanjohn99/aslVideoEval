import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

test('catalog acquires the destination lock only for an authorized explicit export',async t=>{
  const owners=new Set(),events=[];
  const previous=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  const locks={request(name,options,callback){
    assert.deepEqual(options,{mode:'exclusive',ifAvailable:true});
    if(owners.has(name))return Promise.resolve(callback(null));
    owners.add(name);
    return Promise.resolve(callback({name})).finally(()=>owners.delete(name));
  }};
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{onLine:true,locks}});
  t.after(()=>Object.defineProperty(globalThis,'navigator',previous));
  globalThis.catalogFixture=({type,canWrite})=>({
    async save(entry){assert.equal(canWrite(),true);events.push(['save',type,entry.id]);return {status:'saved'};},
    async refresh(){events.push(['refresh',type,canWrite()]);},
    async list(){return [];},
    async getAccepted(id){return type==='lesson'&&id==='saved-source'?{id,library_type:type,revision:1,title:'Accepted lesson',tags:[],favorite:false,comments:[]}:null;},
    close(){events.push(['close',type]);}
  });
  t.after(()=>delete globalThis.catalogFixture);
  const hooks=registerHooks({resolve(url,context,next){
    if(url.endsWith('/library-workspace.js'))return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent('export const libraryLockPrefix=type=>"test:"+type+":"; export const createLibraryWorkspace=globalThis.catalogFixture;')};
    return next(url,context);
  }});
  t.after(()=>hooks.deregister());
  const {createLibraryCatalog,libraryNode}=await import('../../web/classes-data/library-catalog.js');
  const {createActiveAppSession}=await import('../../web/active-app-session.js');
  const busy=createActiveAppSession({locks,prefix:'test:unit:'});
  let editable=true;
  const catalog=createLibraryCatalog({accountId:'teacher',canWrite:type=>editable&&type==='class',canExport:()=>editable});
  t.after(()=>{catalog.close();busy.release();});
  assert.deepEqual(await catalog.entries('unit'),[]);
  assert.deepEqual(events,[['refresh','unit',false]]);
  const entry=type=>({id:type+'-1',library_type:type});
  await catalog.save(entry('class'));
  assert.deepEqual(events.at(-1),['save','class','class-1']);
  editable=false;
  await assert.rejects(catalog.save(entry('lesson')),/read-only/);
  editable=true;
  assert.equal(await busy.acquire('teacher'),true);
  await assert.rejects(catalog.save(entry('unit')),/Close the other editor/);
  assert.equal(busy.snapshot().active,true);
  await catalog.save(entry('lesson'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(events.slice(-2),[['save','lesson','lesson-1'],['close','lesson']]);
  assert.equal(owners.has('test:lesson:teacher'),false);
  assert.equal(owners.has('test:unit:teacher'),true);
  const linked={id:'template',library_type:'unit',revision:1,title:'Unit template',tags:[],favorite:false,
    items:[{id:'child',slot_id:'slot',type:'lesson',title:'Linked lesson',reuse_mode:'link',library_id:'saved-source'}]};
  const sources=await catalog.dependencies(linked);
  assert.equal(sources.get('saved-source').title,'Accepted lesson');
  assert.equal(libraryNode(linked,'child').library_id,'saved-source');
  assert.throws(()=>libraryNode(linked,'missing'),/unavailable/);
  catalog.close();
});

test('Classes reconciliation reads Library manifests without flushing other workspace writes',async t=>{
  const events=[];
  globalThis.reconciliationFixture=({
    manifest:async()=>({library_revision:2,entries:[{entry_id:'source',library_type:'lesson',revision:2}]}),
    workspace:({type,canWrite})=>({
      async refresh({manifest}){assert.equal(canWrite(),false);events.push([type,manifest.entries.map(e=>e.entry_id)]);return manifest.entries.map(e=>({id:e.entry_id,revision:e.revision,library_type:type,title:'Accepted lesson'}));},
      close(){events.push(['close',type]);}
    })
  });
  t.after(()=>delete globalThis.reconciliationFixture);
  const hooks=registerHooks({resolve(url,context,next){
    if(url.endsWith('/library-workspace.js'))return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent('export const createLibraryTransport=()=>globalThis.reconciliationFixture; export const createLibraryWorkspace=globalThis.reconciliationFixture.workspace;')};
    return next(url,context);
  }});
  t.after(()=>hooks.deregister());
  const {reconcileLibraryChanges}=await import('../../web/classes-data/library-reconciliation.js');
  const records={c:{active:1,dirty:true,working:{id:'c',title:'Class',units:[{id:'u',items:[{id:'l',type:'lesson',library_id:'source'}]}]}}};
  const patches=[];
  const result=await reconcileLibraryChanges({accountId:'teacher',revision:2,meta:{},records,
    controller:{editAndCommitClass(){assert.fail('Dirty class cannot be rewritten');}},setMeta:async p=>patches.push(p)});
  assert.deepEqual(events,[['class',[]],['close','class'],['unit',[]],['close','unit'],['assignment',[]],['close','assignment'],['lesson',['source']],['close','lesson']]);
  assert.equal(result.deferred.c,2);
  assert.equal(patches.at(-1).library_deferred.c,2);
  assert.equal(records.c.dirty,true);
});
