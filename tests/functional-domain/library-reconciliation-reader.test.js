import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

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
  const expectedEntries={class:[],unit:[],assignment:[],lesson:['source']};
  assert.equal(events.length,Object.keys(expectedEntries).length*2);
  for(const [type,entries] of Object.entries(expectedEntries)){
    assert.deepEqual(events.filter(event=>event[0]===type||event[0]==='close'&&event[1]===type),
      [[type,entries],['close',type]]);
  }
  assert.equal(result.deferred.c,2);
  assert.equal(patches.at(-1).library_deferred.c,2);
  assert.equal(records.c.dirty,true);
});
