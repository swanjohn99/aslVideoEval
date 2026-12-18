import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const message='RED-GREEN: Library catalog grants write access only to its owned type';
const outcome=async operation=>{
  try{return await operation();}
  catch(error){if(error.code==='READ_ONLY')return 'read-only';throw error;}
};

test('Library catalog grants write access only to its owned type',async t=>{
  const writes=[];
  globalThis.libraryCatalogPermissionProof=({type,canWrite})=>({
    async save(){
      if(!canWrite())throw Object.assign(Error('read-only workspace'),{code:'READ_ONLY'});
      writes.push(type);
      return 'saved';
    },
    close(){}
  });
  t.after(()=>delete globalThis.libraryCatalogPermissionProof);
  const hooks=registerHooks({resolve(url,context,next){
    if(url.endsWith('/library-workspace.js'))return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(
      'export const createLibraryWorkspace=globalThis.libraryCatalogPermissionProof; export const libraryLockPrefix=type=>"proof:"+type+":";')};
    return next(url,context);
  }});
  t.after(()=>hooks.deregister());
  const {createLibraryCatalog}=await import('../../web/classes-data/library-catalog.js');
  const catalog=createLibraryCatalog({accountId:'permission-proof',canWrite:type=>type==='lesson',canExport:()=>false});
  try{
    const result=[];
    for(const type of ['class','unit','assignment','lesson']){
      result.push(await outcome(()=>catalog.workspace(type).save({library_type:type})));
    }
    assert.deepEqual(result,['read-only','read-only','read-only','saved'],message);
    assert.deepEqual(writes,['lesson'],message);
    await assert.rejects(catalog.save({library_type:'class'}),/read-only/,message);
    assert.deepEqual(writes,['lesson'],message);
  }finally{catalog.close();}
});
