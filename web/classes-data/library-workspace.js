// Shared Phase 3 storage/transport for reusable instructional blobs. No legacy writes.
import {createIndexedClassStorage,teacherClassNamespace,namespaceKey,workspaceError} from './workspace-store.js';
import {withClassLock} from './class-blob-controller.js';
import {inWorker} from './preview-transport.js';
import {reportActivity} from '../background-activity.js';
import {protectedContentChanged} from '../../shared/classes-data/protected-instructions.js';
import {canonicalJson} from '../../shared/classes-data/contracts.js';
import {LIBRARY_TYPES} from '../../shared/classes-data/library-model.js';
import {MAX_PART_SIZE,readBounded} from '../../shared/classes-data/workspace-binary-limits.js';
import {RELEASE_ID} from '../release-id.js';

export function libraryNamespace({accountId,type,origin}={}){
  if(!String(accountId??'').trim()||!LIBRARY_TYPES.includes(type))throw Error('Invalid Library workspace');
  return {...teacherClassNamespace({accountId,origin}),fixture:'library-'+type};
}
export const libraryLockPrefix=type=>'clipresponse:library-workspace:'+type+':';
const base='/api/classes-data/teacher/library/';
const validRevision=n=>Number.isSafeInteger(n)&&n>=0;
const fail=(message,code)=>workspaceError(code,message);
export function createLibraryTransport({fetchImpl=(...args)=>fetch(...args)}={}){
  const request=async(path,options={})=>{
    const res=await fetchImpl(base+path,{credentials:'same-origin',cache:'no-store',...options});
    if(!res.ok){const body=await res.json().catch(()=>({}));throw Object.assign(Error(body.error?.message||'Library request failed'),{status:res.status,code:body.error?.code});}
    return res;
  };
  return {
    async manifest(type){return (await request('revisions'+(type?'?type='+encodeURIComponent(type):''))).json();},
    async read(id){
      const res=await request(encodeURIComponent(id));
      const revision=Number(res.headers.get('X-Library-Revision'));
      if(!validRevision(revision)||revision<1)throw Error('Invalid Library revision');
      return {revision,type:res.headers.get('X-Library-Type'),bytes:await readBounded(res.body,MAX_PART_SIZE)};
    },
    async commit(box){
      const headers={'X-Base-Revision':String(box.revision),'X-Save-Id':box.save_id};
      if(!box.deleted){headers['X-Library-Type']=box.type;headers['Content-Type']='application/octet-stream';}
      return (await request(encodeURIComponent(box.id),{method:box.deleted?'DELETE':'PUT',headers,...(box.deleted?{}:{body:box.bytes})})).json();
    }
  };
}

export function createLibraryWorkspace({accountId,type,origin,namespace=libraryNamespace({accountId,type,origin}),
  storage=createIndexedClassStorage(namespace,globalThis.indexedDB,{recordStore:'libraryEntries'}),
  transport=createLibraryTransport(),encode=entry=>inWorker({operation:'encodeLibraryEntry',entry}),
  decode=bytes=>inWorker({operation:'decodeLibraryEntry',bytes}),online=()=>globalThis.navigator?.onLine!==false,
  authorize=async()=>true,canWrite=()=>true,readOnly=false,onSaved=()=>{},saveId=()=>crypto.randomUUID(),releaseId=RELEASE_ID}={}){
  namespaceKey(namespace);
  let closed=false,readSnapshot=null;
  const check=()=>{if(closed||readOnly||!canWrite())throw fail('Library is not editable in this tab.','READ_ONLY');};
  const locked=fn=>withClassLock(namespace,'library-workspace',async()=>{check();return fn();});
  const changes=typeof BroadcastChannel==='function'?new BroadcastChannel('clipresponse:library-saved:'+String(accountId)):null;
  changes?.unref?.();
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('clipresponse:library:'+namespaceKey(namespace)):null;
  channel?.unref?.();
  const notify=()=>{try{channel?.postMessage({type:'library-updated',library_type:type});}catch{}};
  async function doc(record){
    const entry=await decode(record.bytes);
    if(entry.id!==record.id||entry.library_type!==type)throw Error('Library cache identity mismatch');
    return {...entry,revision:record.revision};
  }
  async function list(){
    if(readOnly&&readSnapshot)return [...readSnapshot].sort((a,b)=>a.title.localeCompare(b.title));
    const {classes}=await storage.readAll(),result=[];
    for(const rec of Object.values(classes)){
      if(readOnly){
        // Pending edits and deletions belong to the editor; show only its saved version.
        const bytes=rec.outbox?rec.accepted_bytes:rec.deleted?null:rec.bytes;
        if(rec.revision>0&&bytes)result.push(await doc({...rec,bytes}));
      }else if(!rec.deleted)result.push(await doc(rec));
    }
    return result.sort((a,b)=>a.title.localeCompare(b.title));
  }
  async function records(){return Object.values((await storage.readAll()).classes);}
  async function verify(){
    if(!await authorize())throw fail('Sign in as the same account before syncing Library changes.','ACCOUNT_CHANGED');
    check();
  }
  const reportSave=(id,status,message)=>globalThis.indexedDB&&reportActivity(accountId,{
    id:'library-save:'+id,title:'Library save',status,message});
  async function commit(rec){
    if(!rec?.outbox||!online())return {status:'pending',record:rec};
    if(['conflict','rejected'].includes(rec.status))return {status:rec.status,record:rec};
    const box=rec.outbox;
    // Never regenerate an ambiguous request after a release change; the same
    // idempotency token/bytes must be retried after successful release preflight.
    try{
      check();
      await storage.updateClass(rec.id,current=>{
        if(current?.outbox?.save_id!==box.save_id)throw fail('Local Library changed.','LOCAL_CHANGED');
        return {...current,attempted:true};
      });
      const receipt=await transport.commit(box);
      if(receipt.entry_id!==rec.id||receipt.save_id!==box.save_id||
        (box.deleted?receipt.deleted!==true:receipt.revision!==box.revision+1||receipt.library_type!==type))
        throw Error('Library save acknowledgment did not match the frozen request');
      check();
      const next=await storage.updateClass(rec.id,current=>{
        if(current?.outbox?.save_id!==box.save_id)throw fail('Local Library changed.','LOCAL_CHANGED');
        return box.deleted?null:{id:rec.id,type,revision:receipt.revision,bytes:rec.bytes,status:'clean',outbox:null};
      });
      notify();
      void reportSave(rec.id,'success','Library changes saved.');
      if(box.propagate!==false){
        const message={type:'library-saved',libraryEntryId:rec.id,libraryType:type,
          revision:receipt.revision,protectedContentChanged:box.protectedContentChanged};
        try{changes?.postMessage(message);}catch{ /* Save succeeded. Cross-tab notification is best effort. */ }
        void Promise.resolve().then(()=>onSaved(message)).catch(()=>{});
      }
      return {status:'saved',record:next};
    }catch(error){
      const status=error.code==='WORKSPACE_CHANGED'||error.status===409?'conflict':
        [400,403,413,415,422].includes(error.status)?'rejected':'pending';
      const next=await storage.updateClass(rec.id,current=>current?.outbox?.save_id===box.save_id?
        {...current,status,error:error.message}:current);
      void reportSave(rec.id,status==='pending'?'waiting':'error',error.message);
      notify();return {status,record:next,error};
    }
  }
  async function mutate(entry,deleted){
    return locked(async()=>{
      if(entry.library_type!==type||!validRevision(entry.revision))throw Error('Invalid Library edit');
      const current=await storage.readClass(entry.id);
      if(current?.outbox&&current.attempted!==false)throw fail('Retry or resolve the pending Library change first.','SAVE_PENDING');
      if((current?.revision??0)!==entry.revision)throw fail('Library entry changed. Refresh before editing.','LOCAL_CHANGED');
      if(deleted&&!current)return {status:'clean',record:null};
      if(deleted&&entry.revision===0){await storage.updateClass(entry.id,()=>null);notify();return {status:'saved',record:null};}
      const bytes=deleted?current.bytes:await encode(entry);
      const accepted=current?.outbox?current.accepted_bytes:current?.bytes;
      const before=accepted?await decode(accepted):null;
      const visible=({tags,favorite,revision,updated_at,...content})=>canonicalJson(content);
      const box={id:entry.id,type,revision:entry.revision,
        protectedContentChanged:Boolean(current?.outbox?.protectedContentChanged||protectedContentChanged(before,deleted?null:entry)),
        propagate:deleted||!before||visible(before)!==visible(entry),save_id:saveId(),deleted,bytes:deleted?null:bytes,release_id:releaseId};
      check();
      const rec=await storage.updateClass(entry.id,()=>({id:entry.id,type,revision:entry.revision,bytes,deleted,status:'pending',attempted:false,accepted_bytes:current?.outbox?current.accepted_bytes:current?.bytes??null,outbox:box}));
      void reportSave(rec.id,'queued','Saving '+entry.title+'…');
      notify();
      if(!online())return {status:'pending',record:rec};
      try{await verify();}catch(error){return {status:'pending',record:rec,error};}
      return commit(rec);
    });
  }
  // A duplicate tab may check saved revisions, but never flush the editor's
  // outbox or install new records into the shared IndexedDB.
  async function refreshReader(providedManifest){
    if(closed)throw fail('Library is closed.','READ_ONLY');
    if(!online())return list();
    if(!await authorize())throw fail('Sign in as the same account before refreshing the Library.','ACCOUNT_CHANGED');
    const manifest=providedManifest||await transport.manifest(type);
    if(!validRevision(manifest.library_revision)||!Array.isArray(manifest.entries))throw Error('Invalid Library manifest');
    const cached=new Map((await list()).map(entry=>[entry.id,entry]));
    const next=[],ids=new Set();
    for(const row of manifest.entries){
      if(typeof row.entry_id!=='string'||!row.entry_id||row.library_type!==type||!validRevision(row.revision)||row.revision<1||ids.has(row.entry_id))throw Error('Invalid Library manifest entry');
      ids.add(row.entry_id);
      const entry=cached.get(row.entry_id);
      if(entry?.revision===row.revision){next.push(entry);continue;}
      const remote=await transport.read(row.entry_id);
      if(remote.type!==type||remote.revision!==row.revision)throw Error('Library changed during refresh; retry.');
      next.push(await doc({id:row.entry_id,revision:remote.revision,bytes:remote.bytes}));
    }
    if(closed)throw fail('Library is closed.','READ_ONLY');
    readSnapshot=next;
    return list();
  }
  async function refresh({flush=true,manifest:providedManifest}={}){
    if(readOnly)return refreshReader(providedManifest);
    return locked(async()=>{
      if(!online())return list();
      await verify();
      for(const rec of await records())if(flush&&rec.outbox&&rec.status==='pending')await commit(rec);
      const manifest=providedManifest||await transport.manifest(type);
      if(!validRevision(manifest.library_revision)||!Array.isArray(manifest.entries))throw Error('Invalid Library manifest');
      const ids=new Set();
      for(const row of manifest.entries){
        if(typeof row.entry_id!=='string'||!row.entry_id||row.library_type!==type||!validRevision(row.revision)||row.revision<1||ids.has(row.entry_id))throw Error('Invalid Library manifest entry');
        ids.add(row.entry_id);
      }
      for(const row of manifest.entries){
        const current=await storage.readClass(row.entry_id);
        if(current?.outbox||current?.revision===row.revision)continue;
        const remote=await transport.read(row.entry_id);
        if(remote.type!==type||remote.revision!==row.revision)throw Error('Library changed during refresh; retry.');
        await doc({id:row.entry_id,revision:remote.revision,bytes:remote.bytes});
        check();
        await storage.updateClass(row.entry_id,cur=>cur?.outbox?cur:{id:row.entry_id,type,revision:remote.revision,bytes:remote.bytes,status:'clean',outbox:null});
      }
      for(const rec of await records())if(!ids.has(rec.id)&&!rec.outbox){
        check();await storage.updateClass(rec.id,cur=>cur?.outbox?cur:null);
      }
      check();await storage.updateMeta(meta=>({...meta,library_revision:manifest.library_revision}));
      return list();
    });
  }
  // Explicitly discard only a terminal conflict/rejection, never an ambiguous save.
  async function discard(id){
    return locked(async()=>{
      const rec=await storage.readClass(id);
      if(!rec||!['conflict','rejected'].includes(rec.status))throw fail('Only rejected or conflicted changes can be discarded.','SAVE_PENDING');
      if(!online())throw Error('Connect to reload the saved Library entry.');
      await verify();
      let remote;
      try{remote=await transport.read(id);}catch(error){if(error.status!==404)throw error;}
      if(remote){if(remote.type!==type)throw Error('Invalid Library type');await doc({id,revision:remote.revision,bytes:remote.bytes});}
      check();await storage.updateClass(id,()=>remote?{id,type,revision:remote.revision,bytes:remote.bytes,status:'clean',outbox:null}:null);
      notify();return list();
    });
  }
  return {list,records,refresh,save:entry=>mutate(entry,false),remove:entry=>mutate(entry,true),discard,
    async get(id){if(readOnly)return (await list()).find(entry=>entry.id===id)||null;const rec=await storage.readClass(id);return rec&&!rec.deleted?doc(rec):null;},
    async getAccepted(id){
      if(readOnly)return (await list()).find(entry=>entry.id===id)||null;
      const rec=await storage.readClass(id);
      if(!rec||rec.revision<1)return null;
      if(!rec.outbox)return rec.deleted?null:doc(rec);
      if(rec.accepted_bytes)return doc({...rec,bytes:rec.accepted_bytes});
      if(!online())throw Error('The saved linked source is unavailable offline. Reconnect before reusing it.');
      const remote=await transport.read(id);
      return doc({id,revision:remote.revision,bytes:remote.bytes});
    },
    close(){closed=true;channel?.close();changes?.close();storage.close?.();}};
}
