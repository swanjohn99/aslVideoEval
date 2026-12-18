import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

// Test catalog policy at its workspace and destination-lock boundaries. Real
// multi-page Web Lock and IndexedDB behavior is verified by the native suite.
test('Library catalog authorizes owned saves and temporary destination exports independently',async t=>{
  let busy=false,active=false,failSave=false,exportAllowed=true;
  const actions=[];
  globalThis.catalogOwnershipFixture={
    workspace:({type,canWrite})=>({
      async save(entry){
        if(!canWrite())throw Error('read-only destination');
        actions.push(['save',type,entry.title]);
        if(failSave)throw Error('save failed');
        return {status:'saved'};
      },
      async refresh(){actions.push(['refresh',type]);},
      async list(){return [{library_type:type}];},
      close(){actions.push(['close',type]);}
    }),
    gate:({prefix})=>({
      async acquire(accountId){
        actions.push(['acquire',prefix,accountId]);
        active=!busy;
        return active;
      },
      snapshot:()=>({active}),
      release(){active=false;actions.push(['release',prefix]);}
    })
  };
  t.after(()=>delete globalThis.catalogOwnershipFixture);
  const hooks=registerHooks({resolve(url,context,next){
    if(url.endsWith('/library-workspace.js'))return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(
      'export const createLibraryWorkspace=globalThis.catalogOwnershipFixture.workspace; export const libraryLockPrefix=type=>"library:"+type+":";')};
    if(url.endsWith('/active-app-session.js'))return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(
      'export const createActiveAppSession=globalThis.catalogOwnershipFixture.gate;')};
    return next(url,context);
  }});
  t.after(()=>hooks.deregister());
  const {createLibraryCatalog}=await import('../../web/classes-data/library-catalog.js');
  const catalog=createLibraryCatalog({accountId:'teacher',canWrite:type=>type==='lesson',canExport:()=>exportAllowed});
  const entry=type=>({library_type:type,title:'Template'});
  try{
    assert.deepEqual(await catalog.save(entry('lesson')),{status:'saved'});
    assert.deepEqual(actions.splice(0),[['save','lesson','Template']]);
    assert.deepEqual(await catalog.entries('unit',{refresh:false}),[{library_type:'unit'}]);
    assert.deepEqual(actions.splice(0),[]);
    await catalog.entries('unit');
    assert.deepEqual(actions.splice(0),[['refresh','unit']]);
    exportAllowed=false;
    await assert.rejects(catalog.save(entry('class')),/read-only/);
    assert.deepEqual(actions.splice(0),[]);
    exportAllowed=true;busy=true;
    await assert.rejects(catalog.save(entry('class')),/Close the other editor/);
    assert.deepEqual(actions.splice(0),[['acquire','library:class:','teacher']]);
    busy=false;
    assert.deepEqual(await catalog.save(entry('class')),{status:'saved'});
    assert.deepEqual(actions.splice(0),[['acquire','library:class:','teacher'],['save','class','Template'],['close','class'],['release','library:class:']]);
    assert.equal(active,false);
    failSave=true;
    await assert.rejects(catalog.save(entry('class')),/save failed/);
    assert.deepEqual(actions.splice(0),[['acquire','library:class:','teacher'],['save','class','Template'],['close','class'],['release','library:class:']]);
    assert.equal(active,false);
  }finally{catalog.close();}
  assert.deepEqual(actions,[['close','lesson'],['close','unit'],['close','class']]);
});
