import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const message='RED-GREEN: Classes reconciliation cannot edit Library workspaces';
test('Classes reconciliation cannot edit Library workspaces',async t=>{
  const permissions=[],refreshed=[],closed=[];
  globalThis.readerReconciliationProof={
    manifest:async()=>({library_revision:2,entries:[{entry_id:'source',library_type:'lesson',revision:2}]}),
    workspace:({type,canWrite})=>({
      async refresh({manifest}){
        permissions.push([type,canWrite()]);
        refreshed.push(...manifest.entries.map(row=>row.entry_id));
        return manifest.entries.map(row=>({id:row.entry_id,revision:row.revision,library_type:type,title:'Accepted lesson'}));
      },
      async records(){return [];},
      close(){closed.push(type);}
    })
  };
  t.after(()=>delete globalThis.readerReconciliationProof);
  const hooks=registerHooks({resolve(url,context,next){
    if(url.endsWith('/library-workspace.js'))return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent('export const createLibraryTransport=()=>globalThis.readerReconciliationProof; export const createLibraryWorkspace=globalThis.readerReconciliationProof.workspace;')};
    return next(url,context);
  }});
  t.after(()=>hooks.deregister());
  const {reconcileLibraryChanges}=await import('../../web/classes-data/library-reconciliation.js');
  const working={id:'c',title:'Class',units:[{id:'u',items:[{id:'l',type:'lesson',library_id:'source'}]}]};
  const records={c:{active:1,dirty:true,working}};
  const patches=[];
  const result=await reconcileLibraryChanges({accountId:'reader-proof',revision:2,meta:{},records,
    controller:{editAndCommitClass(){assert.fail('Dirty class cannot be rewritten');}},setMeta:async patch=>patches.push(patch)});
  assert.deepEqual(permissions,[['class',false],['unit',false],['assignment',false],['lesson',false]],message);
  assert.deepEqual(refreshed,['source'],message);
  assert.deepEqual(closed,['class','unit','assignment','lesson'],message);
  assert.equal(result.deferred.c,2,message);
  assert.equal(patches.at(-1).library_deferred.c,2,message);
  assert.equal(records.c.dirty,true,message);
});
