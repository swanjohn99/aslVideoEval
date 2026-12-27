// Shared Phase 3 storage/transport for reusable instructional blobs. No legacy writes.
import {createIndexedClassStorage,teacherClassNamespace,namespaceKey,workspaceError} from './workspace-store.js';
import {withClassLock} from './class-blob-controller.js';
import {inWorker} from './preview-transport.js';
import {reportActivity} from '../background-activity.js';
import {protectedContentChanged} from '../../shared/classes-data/protected-instructions.js';
import {canonicalJson} from '../../shared/classes-data/contracts.js';
import {LIBRARY_TYPES,validateLibraryEntry} from '../../shared/classes-data/library-model.js';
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
export function createLibraryTransport({accountId=undefined,fetchImpl=(...args)=>fetch(...args)}={}){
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
      if(box.addCopy)headers['X-Expected-Account']=String(accountId);
      if(!box.deleted){headers['X-Library-Type']=box.type;headers['Content-Type']='application/octet-stream';}
      return (await request(encodeURIComponent(box.id),{method:box.deleted?'DELETE':'PUT',headers,...(box.deleted?{}:{body:box.bytes})})).json();
    }
  };
}

function saveFailureStatus(error){
  if(error.code==='WORKSPACE_CHANGED'||error.status===409)return 'conflict';
  if([400,403,413,415,422].includes(error.status))return 'rejected';
  return 'pending';
}

// Accepted snapshots deliberately exclude working bytes, deletion intent and outbox metadata.
function acceptedRecord(rec){
  if(!rec||rec.revision<1)return null;
  const bytes=rec.outbox?rec.accepted_bytes:rec.deleted?null:rec.bytes;
  return bytes?{id:rec.id,type:rec.type,revision:rec.revision,bytes}:null;
}
function manifestEntries(manifest,type){
  if(!validRevision(manifest.library_revision)||!Array.isArray(manifest.entries))throw Error('Invalid Library manifest');
  const ids=new Set();
  for(const row of manifest.entries){
    if(typeof row.entry_id!=='string'||!row.entry_id||row.library_type!==type||!validRevision(row.revision)||row.revision<1||ids.has(row.entry_id))throw Error('Invalid Library manifest entry');
    ids.add(row.entry_id);
  }
  return ids;
}
async function readSavedEntry(transport,type,row){
  const remote=await transport.read(row.entry_id);
  if(remote.type!==type||remote.revision!==row.revision)throw Error('Library changed during refresh; retry.');
  return {id:row.entry_id,type,revision:remote.revision,bytes:remote.bytes};
}

/** @type {(write: boolean) => Promise<boolean>} */
const defaultAuthorize=async()=>true;
/** @type {() => boolean} */
const defaultCanWrite=()=>true;
/** @type {() => boolean} */
const defaultCanAddCopy=()=>false;
/** @type {(message: object) => void} */
const defaultOnSaved=()=>{};

function libraryChannel(name){
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel(name):null;
  if(channel&&'unref' in channel&&typeof channel.unref==='function')channel.unref();
  return channel;
}

export function createLibraryWorkspace({accountId=undefined,type=undefined,origin=undefined,namespace=libraryNamespace({accountId,type,origin}),
  storage=createIndexedClassStorage(namespace,globalThis.indexedDB,{recordStore:'libraryEntries'}),
  transport=createLibraryTransport({accountId}),encode=entry=>inWorker({operation:'encodeLibraryEntry',entry}),
  decode=bytes=>inWorker({operation:'decodeLibraryEntry',bytes}),online=()=>globalThis.navigator?.onLine!==false,
  authorize=defaultAuthorize,canWrite=defaultCanWrite,canAddCopy=defaultCanAddCopy,onSaved=defaultOnSaved,
  resolveMedia=null,saveId=()=>crypto.randomUUID(),releaseId=RELEASE_ID}={}){
  namespaceKey(namespace);
  const knownLibraryRevision=meta=>validRevision(meta?.library_revision)?meta.library_revision:-1;
  const currentBaseRevision=async()=>Math.max(knownLibraryRevision((await storage.readAll()).meta),0);
  const protectedByRevision=(rec,manifestRevision)=>Boolean(rec&&validRevision(rec.min_delete_revision)&&manifestRevision<rec.min_delete_revision);
  let closed=false,readerSnapshot=null,readerRevision=-1;
  const isReadOnly=()=>closed||!canWrite();
  const check=()=>{if(isReadOnly())throw fail('Library is not editable in this tab.','READ_ONLY');};
  const locked=async fn=>{check();return withClassLock(namespace,'library-workspace',async()=>{check();return fn();});};
  const changes=libraryChannel('clipresponse:library-saved:'+String(accountId));
  const channel=libraryChannel('clipresponse:library:'+namespaceKey(namespace));
  const copyListeners=new Set();
  const updateListeners=new Set();
  const mediaWaiters=new Set();
  let copyEvents=Promise.resolve(),readerCopyVersion=0;
  const receiveCopy=message=>{
    if(closed||message?.type!=='library-copy'||message.library_type!==type||typeof message.id!=='string')return;
    copyEvents=copyEvents.then(async()=>{
      if(closed)return;
      const rec=await storage.readClass(message.id);
      const saved=acceptedRecord(rec);
      if(isReadOnly()&&saved){
        // A single receipt cannot advance the revision of a complete manifest.
        // Invalidate any snapshot being assembled before this acknowledgement.
        readerCopyVersion++;
        if(readerSnapshot&&saved.revision>(readerSnapshot.get(message.id)?.revision??0)){
          if(readerSnapshot.has(message.id)||protectedByRevision(rec,readerRevision)){
            readerSnapshot.set(message.id,saved);
          }else{
            // PUT may omit the global revision. Resolve ambiguous ordering
            // against the server instead of resurrecting a deleted entry.
            await refreshReader();
          }
        }
      }
      if(closed)return;
      for(const listener of copyListeners)listener(message.id);
    }).catch(error=>{if(!closed)console.warn('Library copy refresh failed',error);});
  };
  channel?.addEventListener('message',event=>receiveCopy(event.data));
  const notify=(copyId=null)=>{
    const message=copyId?{type:'library-copy',library_type:type,id:copyId}:{type:'library-updated',library_type:type};
    try{channel?.postMessage(message);}catch{ /* Cross-tab delivery is best effort. */ }
    if(copyId)receiveCopy(message);
    for(const listener of updateListeners)listener(copyId);
  };
  async function doc(record){
    const entry=await decode(record.bytes);
    if(entry.id!==record.id||entry.library_type!==type)throw Error('Library cache identity mismatch');
    return {...entry,revision:record.revision};
  }
  async function cachedRecords(){return Object.values((await storage.readAll()).classes);}
  async function acceptedCache(){return (await cachedRecords()).map(acceptedRecord).filter(Boolean);}
  async function records(){
    if(!isReadOnly())return cachedRecords();
    return readerSnapshot===null?acceptedCache():[...readerSnapshot.values()];
  }
  async function list(){
    const result=[];
    for(const rec of await records()){
      if(!rec.deleted)result.push(await doc(rec));
    }
    return result.sort((a,b)=>a.title.localeCompare(b.title));
  }
  async function verify(write=true){
    if(!await authorize(write))throw fail('Sign in as the same account before syncing Library changes.','ACCOUNT_CHANGED');
    if(closed)throw fail('Library workspace closed.','CLOSED');
    if(!write)return;
    check();
  }
  async function refreshReader(providedManifest=undefined){
    if(closed)throw fail('Library workspace closed.','CLOSED');
    // Only a successful online manifest can replace an authoritative reader snapshot.
    // Before the first manifest, list reads the available accepted shared cache.
    if(!online())return list();
    const copyVersion=readerCopyVersion;
    const cached=new Map((await acceptedCache()).map(rec=>[rec.id,rec]));
    await verify(false);
    const manifest=providedManifest||await transport.manifest(type);
    manifestEntries(manifest,type);
    if(manifest.library_revision<readerRevision)return list();
    const next=new Map();
    for(const row of manifest.entries){
      const id=row.entry_id;
      const previous=readerSnapshot?.get(id);
      const local=cached.get(id);
      const rec=previous?.revision===row.revision?previous:
        local?.revision===row.revision?local:await readSavedEntry(transport,type,row);
      await doc(rec);
      next.set(id,rec);
    }
    if(manifest.library_revision<readerRevision)return list();
    if(closed)throw fail('Library workspace closed.','CLOSED');
    if(copyVersion!==readerCopyVersion)return refreshReader();
    readerSnapshot=next;
    readerRevision=manifest.library_revision;
    return list();
  }
  const reportSave=(id,status,message)=>globalThis.indexedDB&&reportActivity(accountId,{
    id:'library-save:'+id,title:'Library save',status,message});
  const isAdditiveCopy=rec=>Boolean(rec?.outbox?.addCopy===true&&rec.revision===0&&rec.outbox.revision===0&&!rec.outbox.deleted);
  async function prepareOutboxMedia(rec){
    if(!resolveMedia||rec.outbox?.deleted)return {ready:true,record:rec};
    const entry=await decode(rec.bytes);
    const resolved=await resolveMedia(entry,{wait:false});
    if(!resolved?.ready)return {ready:false,record:rec};
    if(!resolved.changed)return {ready:true,record:rec};
    const nextBytes=await encode(resolved.entry);
    const updated=await storage.updateClass(rec.id,current=>{
      if(current?.outbox?.save_id!==rec.outbox.save_id)throw fail('Local Library changed.','LOCAL_CHANGED');
      return {...current,bytes:nextBytes,outbox:{...current.outbox,bytes:nextBytes}};
    });
    return {ready:true,record:updated};
  }
  function scheduleMediaFlush(id){
    if(closed||!resolveMedia||!online()||mediaWaiters.has(id))return;
    mediaWaiters.add(id);
    void (async()=>{
      try{
        const rec=await storage.readClass(id);
        if(closed||!rec?.outbox||rec.outbox.deleted||rec.status!=='pending')return;
        const entry=await decode(rec.bytes);
        const resolved=await resolveMedia(entry,{wait:true});
        if(closed||!resolved?.ready||!online())return;
        const nextBytes=resolved.changed?await encode(resolved.entry):null;
        await locked(async()=>{
          let cur=await storage.readClass(id);
          if(!cur?.outbox||cur.status!=='pending')return;
          if(nextBytes&&cur.outbox.save_id===rec.outbox.save_id){
            cur=await storage.updateClass(id,row=>row?.outbox?.save_id===rec.outbox.save_id
              ?{...row,bytes:nextBytes,outbox:{...row.outbox,bytes:nextBytes}}:row);
          }
          await verify();
          await commit(cur);
        });
      }catch(error){
        if(closed||isReadOnly())return;
        const status=saveFailureStatus(error);
        if(status==='rejected'||status==='conflict'){
          await locked(async()=>{
            await storage.updateClass(id,cur=>cur?.outbox?{...cur,status,error:error.message}:cur);
            notify();
          }).catch(()=>{});
        }
      }finally{
        mediaWaiters.delete(id);
      }
    })();
  }
  async function resolveCommitRecord(rec){
    if(rec.outbox.deleted||!resolveMedia)return rec;
    const prepared=await prepareOutboxMedia(rec);
    if(prepared.ready)return prepared.record;
    scheduleMediaFlush(rec.id);
    return null;
  }
  async function commit(rec){
    if(!rec?.outbox||!online())return {status:'pending',record:rec};
    if(['conflict','rejected'].includes(rec.status))return {status:rec.status,record:rec};
    let box=rec.outbox;
    // Never regenerate an ambiguous request after a release change; the same
    // idempotency token/bytes must be retried after successful release preflight.
    try{
      check();
      const readyRec=await resolveCommitRecord(rec);
      if(!readyRec)return {status:'pending',record:rec};
      rec=readyRec;
      box=rec.outbox;
      await storage.updateClass(rec.id,current=>{
        if(current?.outbox?.save_id!==box.save_id)throw fail('Local Library changed.','LOCAL_CHANGED');
        return {...current,attempted:true};
      });
      const receipt=await transport.commit(box);
      if(receipt.entry_id!==rec.id||receipt.save_id!==box.save_id||
        (box.deleted?receipt.deleted!==true:receipt.revision!==box.revision+1||receipt.library_type!==type))
        throw Error('Library save acknowledgment did not match the frozen request');
      check();
      const knownRev=knownLibraryRevision((await storage.readAll()).meta);
      const baseRev=validRevision(box.base_library_revision)?box.base_library_revision:Math.max(knownRev,0);
      const commitRev=validRevision(receipt.library_revision)?receipt.library_revision:Math.max(knownRev,baseRev+1);
      const next=await storage.updateClass(rec.id,current=>{
        if(current?.outbox?.save_id!==box.save_id)throw fail('Local Library changed.','LOCAL_CHANGED');
        return box.deleted?null:{id:rec.id,type,revision:receipt.revision,bytes:rec.bytes,status:'clean',outbox:null,min_delete_revision:commitRev+1};
      });
      await storage.updateMeta(meta=>({...meta,library_revision:Math.max(knownLibraryRevision(meta),commitRev)}));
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
      // A released editor cannot change the durable outbox, even after a lost response.
      if(isReadOnly())return {status:'pending',record:rec,error};
      const status=saveFailureStatus(error);
      const next=await storage.updateClass(rec.id,current=>current?.outbox?.save_id===box.save_id?
        {...current,status,error:error.message}:current);
      const activity=status==='pending'?'waiting':'error';
      void reportSave(rec.id,activity,error.message);
      notify();return {status,record:next,error};
    }
  }
  function broadcastSaved(entryId,revision,protectedContentChanged){
    const message={type:'library-saved',libraryEntryId:entryId,libraryType:type,revision,protectedContentChanged};
    try{changes?.postMessage(message);}catch{ /* Save succeeded. Cross-tab notification is best effort. */ }
    void Promise.resolve().then(()=>onSaved(message)).catch(()=>{});
  }
  function markCopyAttempted(rec,box){
    return storage.updateClass(rec.id,current=>{
      if(current?.outbox?.save_id!==box.save_id)throw fail('Local Library changed.','LOCAL_CHANGED');
      return {...current,attempted:true};
    });
  }
  function assertCopyReceipt(receipt,rec,box){
    if(receipt.entry_id!==rec.id||receipt.save_id!==box.save_id||receipt.revision!==1||receipt.library_type!==type){
      throw Error('Library save acknowledgment did not match the frozen request');
    }
  }
  async function finishCopyCommit(rec,box,receipt,reportCopy){
    const knownRev=knownLibraryRevision((await storage.readAll()).meta);
    const baseRev=validRevision(box.base_library_revision)?box.base_library_revision:Math.max(knownRev,0);
    const commitRev=validRevision(receipt.library_revision)?receipt.library_revision:Math.max(knownRev,baseRev+1);
    const next=await storage.updateClass(rec.id,current=>{
      if(current?.outbox?.save_id!==box.save_id)throw fail('Local Library changed.','LOCAL_CHANGED');
      return {id:rec.id,type,revision:receipt.revision,bytes:rec.bytes,status:'clean',outbox:null,min_delete_revision:commitRev+1};
    });
    try{await storage.updateMeta(meta=>({...meta,library_revision:Math.max(knownLibraryRevision(meta),commitRev)}));}
    catch(error){console.warn('Library copy saved; revision watermark will refresh:',error);}
    notify(rec.id);
    await reportCopy('success','Copy saved to the Library.');
    if(box.propagate!==false)broadcastSaved(rec.id,receipt.revision,box.protectedContentChanged);
    return {status:'saved',record:next};
  }
  function copyTitle(rec){
    return 'Add to '+type+' Library · '+rec.id.slice(-8)+': '+rec.outbox.title;
  }
  async function commitCopy(rec){
    if(!rec?.outbox||!online())return {status:'pending',record:rec};
    if(['conflict','rejected'].includes(rec.status))return {status:rec.status,record:rec};
    const box=rec.outbox;
    const reportCopy=(status,message)=>globalThis.indexedDB&&reportActivity(accountId,{
      id:'library-copy:'+type+':'+rec.id,title:copyTitle(rec),status,message,
      retry:status==='waiting'?'library-copy':null,jobId:rec.id,libraryType:type});
    try{
      if(closed)throw fail('Library workspace closed.','CLOSED');
      await verifyCopyAccount();
      await markCopyAttempted(rec,box);
      const receipt=await transport.commit(box);
      assertCopyReceipt(receipt,rec,box);
      if(closed)throw fail('Library workspace closed.','CLOSED');
      return finishCopyCommit(rec,box,receipt,reportCopy);
    }catch(error){
      if(closed)return {status:'pending',record:rec,error};
      const status=saveFailureStatus(error);
      const next=await storage.updateClass(rec.id,current=>current?.outbox?.save_id===box.save_id?
        {...current,status,error:error.message}:current);
      if(status==='pending')await reportCopy('waiting',error.message);
      else await reportCopy('error','Open the editable '+type+' Library to review or discard this local copy. '+error.message);
      notify(rec.id);return {status,record:next,error};
    }
  }
  async function verifyCopyAccount(){
    if(closed||!await authorize(true)||closed)throw fail('Sign in as the same account with write access to sync Library copies.','ACCOUNT_CHANGED');
  }
  // PROTOTYPE(#497): narrow insert-only exception. The source gate is checked
  // at local acceptance; recovery never needs the destination editor gate.
  async function addCopy(entry){
    if(closed||!canAddCopy())throw fail('This workspace is read-only.','READ_ONLY');
    if(entry.library_type!==type||entry.revision!==0)throw Error('Invalid Library copy');
    entry=validateLibraryEntry(entry);
    const bytes=await encode(entry);
    if(online())await verifyCopyAccount();
    return withClassLock(namespace,'library-workspace',async()=>{
      if(closed||!canAddCopy())throw fail('This workspace is read-only.','READ_ONLY');
      const box={id:entry.id,type,revision:0,save_id:saveId(),deleted:false,bytes,release_id:releaseId,
        addCopy:true,title:entry.title,protectedContentChanged:false,propagate:true,base_library_revision:await currentBaseRevision()};
      const rec=await storage.updateClass(entry.id,current=>{
        if(closed||!canAddCopy())throw fail('This workspace is read-only.','READ_ONLY');
        if(current)throw fail('Library copy already exists.','LOCAL_CHANGED');
        return {id:entry.id,type,revision:0,bytes,status:'pending',attempted:true,accepted_bytes:null,outbox:box};
      });
      await reportActivity(accountId,{id:'library-copy:'+type+':'+rec.id,title:copyTitle(rec),
        status:'waiting',message:'Copy saved locally; waiting for server confirmation.',retry:'library-copy',jobId:rec.id,libraryType:type});
      notify(rec.id);
      return commitCopy(rec);
    });
  }
  async function resumeCopies(id=null){
    if(closed||!online())return;
    return withClassLock(namespace,'library-workspace',async()=>{
      const rows=id?[await storage.readClass(id)]:await cachedRecords();
      for(const rec of rows)if(isAdditiveCopy(rec)&&rec.status==='pending'){
        await commitCopy(rec);
      }
    });
  }
  const hasPendingOutbox=current=>Boolean(current?.outbox&&(current.outbox.addCopy||current.attempted!==false));
  function scheduleBackgroundCommit(id,saveIdToken){
    void (async()=>{
      if(closed||!online())return;
      try{
        await locked(async()=>{
          const current=await storage.readClass(id);
          if(!current?.outbox||current.outbox.save_id!==saveIdToken)return;
          await verify();
          await commit(current);
        });
      }catch{
        // Pending outbox remains durable for retry on refresh/online.
      }
    })();
  }
  async function dispatchMutatedSave(rec,box,backgroundCommit){
    if(!online())return {status:'pending',record:rec};
    if(backgroundCommit){
      scheduleBackgroundCommit(rec.id,box.save_id);
      return {status:'pending',record:rec};
    }
    try{await verify();}catch(error){return {status:'pending',record:rec,error};}
    return commit(rec);
  }
  async function mutate(entry,deleted,{backgroundCommit=false}={}){
    return locked(async()=>{
      if(entry.library_type!==type||!validRevision(entry.revision))throw Error('Invalid Library edit');
      const current=await storage.readClass(entry.id);
      if(hasPendingOutbox(current))throw fail('Retry or resolve the pending Library change first.','SAVE_PENDING');
      if((current?.revision??0)!==entry.revision)throw fail('Library entry changed. Refresh before editing.','LOCAL_CHANGED');
      if(deleted&&!current)return {status:'clean',record:null};
      if(deleted&&entry.revision===0){check();await storage.updateClass(entry.id,()=>null);notify();return {status:'saved',record:null};}
      const bytes=deleted?current.bytes:await encode(entry);
      const accepted=current?.outbox?current.accepted_bytes:current?.bytes;
      const before=accepted?await decode(accepted):null;
      const visible=({tags,favorite,revision,updated_at,...content})=>canonicalJson(content);
      const box={id:entry.id,type,revision:entry.revision,
        protectedContentChanged:Boolean(current?.outbox?.protectedContentChanged||protectedContentChanged(before,deleted?null:entry)),
        propagate:deleted||!before||visible(before)!==visible(entry),save_id:saveId(),deleted,bytes:deleted?null:bytes,release_id:releaseId,
        base_library_revision:await currentBaseRevision()};
      check();
      const rec=await storage.updateClass(entry.id,()=>({id:entry.id,type,revision:entry.revision,bytes,deleted,status:'pending',attempted:false,accepted_bytes:current?.outbox?current.accepted_bytes:current?.bytes??null,outbox:box}));
      void reportSave(rec.id,'queued','Saving '+entry.title+'…');
      notify();
      return dispatchMutatedSave(rec,box,backgroundCommit);
    });
  }
  /**
   * @param {{flush?: boolean, manifest?: {library_revision: number, entries: Array<{entry_id: string, library_type: string, revision: number}>}}} [options]
   */
  async function refresh({flush=true,manifest:providedManifest}={}){
    if(isReadOnly())return refreshReader(providedManifest);
    return (async()=>{
      if(!online())return list();
      await verify();
      if(flush){
        await locked(async()=>{
          for(const rec of await records())if(rec.outbox&&rec.status==='pending')await (isAdditiveCopy(rec)?commitCopy(rec):commit(rec));
        });
      }
      const manifest=providedManifest||await transport.manifest(type);
      const ids=manifestEntries(manifest,type);
      const before=await storage.readAll();
      if(manifest.library_revision<knownLibraryRevision(before.meta))return list();
      const downloaded=new Map();
      for(const row of manifest.entries){
        const current=before.classes[row.entry_id];
        if(current?.outbox||(current&&current.revision>=row.revision))continue;
        const saved=await readSavedEntry(transport,type,row);
        await doc(saved);
        downloaded.set(row.entry_id,saved);
      }
      return locked(async()=>{
        const snapshot=await storage.readAll();
        if(manifest.library_revision<knownLibraryRevision(snapshot.meta))return list();
        for(const row of manifest.entries){
          const current=snapshot.classes[row.entry_id];
          if(current?.outbox||(current&&current.revision>row.revision))continue;
          if(current?.revision===row.revision){
            if(validRevision(current.min_delete_revision)){
              check();
              await storage.updateClass(row.entry_id,cur=>cur?.outbox||cur?.revision!==row.revision?cur:
                {id:cur.id,type:cur.type,revision:cur.revision,bytes:cur.bytes,status:'clean',outbox:null});
            }
            continue;
          }
          const saved=downloaded.get(row.entry_id);
          if(!saved)continue;
          check();
          await storage.updateClass(row.entry_id,cur=>cur?.outbox||(cur&&cur.revision>saved.revision)?cur:{...saved,status:'clean',outbox:null});
        }
        for(const rec of await records())if(!ids.has(rec.id)&&!rec.outbox&&!protectedByRevision(rec,manifest.library_revision)){
          check();
          await storage.updateClass(rec.id,cur=>cur?.outbox||protectedByRevision(cur,manifest.library_revision)?cur:null);
        }
        check();
        await storage.updateMeta(meta=>({...meta,library_revision:Math.max(knownLibraryRevision(meta),manifest.library_revision)}));
        return list();
      });
    })();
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
      if(isAdditiveCopy(rec)){
        await reportActivity(accountId,{id:'library-copy:'+type+':'+id,title:copyTitle(rec),status:'dismissed'});
        notify(id);
      }else notify();
      return list();
    });
  }
  async function getAccepted(id){
    if(isReadOnly()&&readerSnapshot!==null){
      const saved=readerSnapshot.get(id);
      return saved?doc(saved):null;
    }
    const rec=await storage.readClass(id);
    const saved=acceptedRecord(rec);
    if(saved)return doc(saved);
    if(!rec?.outbox||rec.revision<1)return null;
    if(!online())throw Error('The saved linked source is unavailable offline. Reconnect before reusing it.');
    await verify(false);
    const remote=await transport.read(id);
    return doc({id,revision:remote.revision,bytes:remote.bytes});
  }
  return {list,records,refresh,isReadOnly,addCopy,resumeCopies,
    watchCopies(listener){copyListeners.add(listener);return ()=>copyListeners.delete(listener);},
    watchUpdates(listener){updateListeners.add(listener);return ()=>updateListeners.delete(listener);},
    save:(entry,options)=>mutate(entry,false,options),remove:entry=>mutate(entry,true),discard,getAccepted,
    async get(id){
      if(isReadOnly())return getAccepted(id);
      const rec=await storage.readClass(id);return rec&&!rec.deleted?doc(rec):null;
    },
    close(){closed=true;copyListeners.clear();updateListeners.clear();mediaWaiters.clear();channel?.close();changes?.close();storage.close?.();}};
}
