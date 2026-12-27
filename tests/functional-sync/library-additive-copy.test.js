import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeIndexedDB} from '../helpers/fake-indexeddb.js';
import {createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';
import {createLibraryWorkspace} from '../../web/classes-data/library-workspace.js';
import {prepareLibraryCopy} from '../../shared/classes-data/library-model.js';
import {encodeLibraryEntry,decodeLibraryEntry} from '../../web/classes-data/workspace-compression-worker.js';

const lesson=title=>prepareLibraryCopy({type:'lesson',id:'source',title,comments:[]},'lesson');

function setup(t){
  const previous=globalThis.indexedDB;
  globalThis.indexedDB=new FakeIndexedDB();
  t.after(()=>{
    if(previous===undefined)delete globalThis.indexedDB;
    else globalThis.indexedDB=previous;
  });
  const writes=[],storage=createMemoryClassStorage();
  function workspace({editor=false,canAddCopy=()=>true,authorize=async()=>true,store=storage}={}){
    const ws=createLibraryWorkspace({
      accountId:'teacher-497',type:'lesson',storage:store,
      canWrite:()=>editor,online:()=>!editor,canAddCopy,authorize,
      encode:encodeLibraryEntry,decode:decodeLibraryEntry,
      transport:{
        async commit(box){
          writes.push(structuredClone(box));
          return {save_id:box.save_id,entry_id:box.id,library_type:box.type,revision:1};
        }
      }
    });
    t.after(()=>ws.close());
    return ws;
  }
  return {storage,writes,workspace};
}

test('two same-title additions leave the busy editor and its unrelated draft unchanged',async t=>{
  const {workspace,writes}=setup(t);
  const editor=workspace({editor:true});
  const a=lesson('Draft A');
  const draft=await editor.save(a);
  assert.equal(draft.status,'pending');
  const first=workspace(),second=workspace();
  const copies=[lesson('D'),lesson('D')];
  const results=await Promise.all([first.addCopy(copies[0]),second.addCopy(copies[1])]);
  assert.deepEqual(results.map(r=>r.status),['saved','saved']);
  await Promise.all([first.resumeCopies(),second.resumeCopies()]);
  assert.equal(editor.isReadOnly(),false);
  assert.equal(first.isReadOnly(),true);
  assert.equal(second.isReadOnly(),true);
  assert.equal(writes.length,2);
  assert.equal(new Set(writes.map(box=>box.save_id)).size,2);
  assert.deepEqual(writes.map(box=>box.id).sort(),copies.map(e=>e.id).sort());
  assert.deepEqual((await editor.list()).map(e=>e.id).sort(),[a.id,...copies.map(e=>e.id)].sort());
  assert.deepEqual((await editor.records()).find(e=>e.id===a.id),draft.record);
  assert.deepEqual((await first.list()).map(e=>e.id).sort(),copies.map(e=>e.id).sort());
});

test('the insert-only exception rejects unauthorized or non-fresh work and aborts cleanly on local write failure',async t=>{
  const {storage,workspace,writes}=setup(t);
  const editor=workspace({editor:true});
  const existing=lesson('A');
  await editor.save(existing);
  const before=await editor.records();
  const incoming=lesson('D');
  const source=workspace();
  await assert.rejects(workspace({canAddCopy:()=>false}).addCopy(incoming),{code:'READ_ONLY'});
  await assert.rejects(workspace({authorize:async()=>false}).addCopy(incoming),{code:'ACCOUNT_CHANGED'});
  await assert.rejects(source.save(existing),{code:'READ_ONLY'});
  await assert.rejects(source.remove(existing),{code:'READ_ONLY'});
  await assert.rejects(source.addCopy({...incoming,revision:1}),/Invalid Library copy/);
  await assert.rejects(source.addCopy({...incoming,id:existing.id}),{code:'LOCAL_CHANGED'});
  const failing=workspace({store:{
    ...storage,
    updateClass:(id,change)=>storage.updateClass(id,current=>{
      change(current);
      throw new DOMException('Out of space','QuotaExceededError');
    })
  }});
  await assert.rejects(failing.addCopy(incoming),{name:'QuotaExceededError'});
  await source.resumeCopies();
  assert.deepEqual(await editor.records(),before);
  assert.deepEqual(writes,[]);
});
