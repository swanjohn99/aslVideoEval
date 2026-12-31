import {studioConnectivity,workspaceFetch} from '../studio-connectivity.js';
// Shared Phase 3 storage/transport for reusable instructional blobs. No legacy writes.
import {createIndexedClassStorage,teacherClassNamespace,namespaceKey,workspaceError} from './workspace-store.js';
import {withClassLock} from './class-blob-controller.js';
import {inWorker,createLibraryDecoder} from './preview-transport.js';
import {reportActivity} from '../background-activity.js';
import {protectedContentChanged} from '../../shared/classes-data/protected-instructions.js';
import {canonicalJson} from '../../shared/classes-data/contracts.js';
import {LIBRARY_TYPES,validateLibraryEntry} from '../../shared/classes-data/library-model.js';
import {MAX_PART_SIZE,readBounded} from '../../shared/classes-data/workspace-binary-limits.js';
import {collectLocalMediaRefs,subscribePendingMediaSync} from '../local-media.js';
import {releaseUnusedInstructionMediaPins} from './instructional-media-sync.js';
import {RELEASE_ID} from '../release-id.js';

// Observe with PerformanceObserver. Only stage names, elapsed time and counts.
export function libraryTiming(stage,start,count=1){
  if(!globalThis.performance?.measure)return;
  const name='library.'+stage;
  performance.measure(name,{start,detail:count});
  performance.clearMeasures(name);
}

export function libraryNamespace({accountId,type,origin}={}){
  if(!String(accountId??'').trim()||!LIBRARY_TYPES.includes(type))throw Error('Invalid Library workspace');
  return {...teacherClassNamespace({accountId,origin}),fixture:'library-'+type};
}
export const libraryLockPrefix=type=>'clipresponse:library-workspace:'+type+':';
const base='/api/classes-data/teacher/library/';
const validRevision=n=>Number.isSafeInteger(n)&&n>=0;
const fail=(message,code)=>workspaceError(code,message);
export function createLibraryTransport({accountId=undefined,fetchImpl=workspaceFetch}={}){
  const request=async(path,options={})=>{
    const res=await fetchImpl(base+path,{credentials:'same-origin',cache:'no-store',...options});
    if(!res.ok){const body=await res.json().catch(()=>({}));throw Object.assign(Error(body.error?.message||'Library request failed'),{status:res.status,code:body.error?.code});}
    return res;
  };
  return {
    async manifest(type,signal=undefined){return (await request('revisions'+(type?'?type='+encodeURIComponent(type):''),{signal})).json();},
    async read(id,signal=undefined){
      const res=await request(encodeURIComponent(id),{signal});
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
async function readSavedEntry(transport,type,row,signal){
  const remote=await transport.read(row.entry_id,signal);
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

async function applyResolvedMediaFlush({
  id,targetSaveId,nextBytes,storage,locked,scheduleBackgroundCommit
}){
  await locked(async()=>{
    let cur=await storage.readClass(id);
    if(!cur||!cur.outbox||cur.status!=='pending')return;
    if(nextBytes&&cur.outbox.save_id===targetSaveId){
      cur=await storage.updateClass(id,row=>row&&row.outbox&&row.outbox.save_id===targetSaveId
        ?{...row,bytes:nextBytes,outbox:{...row.outbox,bytes:nextBytes}}:row);
    }
    if(cur.outbox.save_id===targetSaveId)scheduleBackgroundCommit(id,targetSaveId);
  });
}

async function recordMediaFlushFailure({id,error,storage,locked,notify}){
  const status=saveFailureStatus(error);
  if(status!=='rejected'&&status!=='conflict')return;
  await locked(async()=>{
    await storage.updateClass(id,cur=>cur&&cur.outbox?{...cur,status,error:error.message}:cur);
    notify();
  }).catch(()=>{});
}

async function resolveFlushableMediaRecord({id,storage,decodeTimed,resolveMedia,encode,isClosed,online}){
  const rec=await storage.readClass(id);
  if(isClosed()||!rec||!rec.outbox||rec.outbox.deleted||rec.status!=='pending')return null;
  const targetSaveId=rec.outbox.save_id;
  const entry=await decodeTimed(rec.bytes);
  const resolved=await resolveMedia(entry,{wait:true});
  if(isClosed()||!resolved||!resolved.ready||!online())return null;
  const nextBytes=resolved.changed?await encode(resolved.entry):null;
  return {targetSaveId,nextBytes};
}

async function runMediaFlushTask({
  id,storage,resolveMedia,decodeTimed,encode,online,locked,
  scheduleBackgroundCommit,isClosed,isReadOnly,notify,mediaWaiters,scheduleMediaFlush
}){
  let targetSaveId=null;
  try{
    const prepared=await resolveFlushableMediaRecord({id,storage,decodeTimed,resolveMedia,encode,isClosed,online});
    if(!prepared)return;
    targetSaveId=prepared.targetSaveId;
    await applyResolvedMediaFlush({
      id,targetSaveId,nextBytes:prepared.nextBytes,storage,locked,scheduleBackgroundCommit
    });
  }catch(error){
    if(!isClosed()&&!isReadOnly()){
      await recordMediaFlushFailure({id,error,storage,locked,notify});
    }
  }finally{
    mediaWaiters.delete(id);
    if(!isClosed()&&online()){
      const latest=await storage.readClass(id).catch(()=>null);
      if(latest&&latest.outbox&&latest.status==='pending'&&targetSaveId&&latest.outbox.save_id!==targetSaveId){
        scheduleMediaFlush(id);
      }
    }
  }
}

function resolveLibraryWorkspaceDeps(opts){
  const accountId=opts.accountId;
  const type=opts.type;
  const origin=opts.origin;
  const namespace=opts.namespace??libraryNamespace({accountId,type,origin});
  const mediaStorage=opts.mediaStorage??null;
  const mediaSession=opts.mediaSession??null;
  return {
    accountId,type,origin,namespace,
    storage:opts.storage??createIndexedClassStorage(namespace,globalThis.indexedDB,{recordStore:'libraryEntries'}),
    transport:opts.transport??createLibraryTransport({accountId}),
    encode:opts.encode??(entry=>inWorker({operation:'encodeLibraryEntry',entry})),
    decode:opts.decode??createLibraryDecoder(),
    concurrency:opts.concurrency??4,
    online:opts.online??(()=>!studioConnectivity.isOffline()),
    authorize:opts.authorize??defaultAuthorize,
    canWrite:opts.canWrite??defaultCanWrite,
    canAddCopy:opts.canAddCopy??defaultCanAddCopy,
    onSaved:opts.onSaved??defaultOnSaved,
    resolveMedia:opts.resolveMedia??null,
    mediaStorage,
    activeMediaSession:mediaSession||(mediaStorage?mediaStorage.mediaSession:null),
    eventTarget:opts.eventTarget===undefined?globalThis.window:opts.eventTarget,
    saveId:opts.saveId??(()=>crypto.randomUUID()),
    releaseId:opts.releaseId??RELEASE_ID
  };
}

export function createLibraryWorkspace(options={}){
  const {
    accountId,type,namespace,storage,transport,encode,decode,concurrency,online,
    authorize,canWrite,canAddCopy,onSaved,resolveMedia,mediaStorage,activeMediaSession,
    eventTarget,saveId,releaseId
  }=resolveLibraryWorkspaceDeps(options);
  namespaceKey(namespace);
  const lifetime=new AbortController();
  const cache=new Map();
  let weight=0,version=0;
  const measure=async(name,fn)=>{
    const start=performance.now();
    try{return await fn();}
    finally{libraryTiming(name,start);}
  };
  let initialized=false;
  async function readAll(reconcile=null){
    const result=await measure('storage',()=>storage.readAll(reconcile));
    initialized=validRevision(result.meta?.library_revision);
    libraryTiming('bytes',performance.now(),Object.values(result.classes).reduce((n,r)=>n+(r.bytes?.byteLength||0)+(r.accepted_bytes?.byteLength||0),0));
    return result;
  }
  const fetchManifest=()=>measure('manifest',()=>transport.manifest(type,lifetime.signal));
  async function download(rows){
    const downloaded=new Map(),group=new AbortController();
    const cancel=()=>group.abort();
    lifetime.signal.addEventListener('abort',cancel);
    let index=0;
    async function next(){
      while(index<rows.length&&!group.signal.aborted){
        if(closed)throw fail('Library workspace closed.','CLOSED');
        const row=rows[index++];
        const rec=await measure('download',()=>readSavedEntry(transport,type,row,group.signal));
        await doc(rec);
        downloaded.set(rec.id,rec);
      }
    }
    try{
      // Each response is capped at MAX_PART_SIZE. Decode on one worker.
      const width=Math.min(rows.length,Math.max(1,Math.min(6,Math.floor(concurrency)||4)));
      await Promise.all(Array.from({length:width},next));
      return downloaded;
    }catch(error){cancel();throw error;}
    finally{lifetime.signal.removeEventListener('abort',cancel);}
  }
  const readMeta=()=>typeof storage.readMeta==='function'?measure('storage',()=>storage.readMeta()):readAll().then(r=>r.meta);
  const knownLibraryRevision=meta=>validRevision(meta?.library_revision)?meta.library_revision:-1;
  const currentBaseRevision=async()=>Math.max(knownLibraryRevision(await readMeta()),0);
  const protectedByRevision=(rec,manifestRevision)=>Boolean(rec&&validRevision(rec.min_delete_revision)&&manifestRevision<rec.min_delete_revision);
  let closed=false,readerSnapshot=null,readerRevision=-1;
  const isReadOnly=()=>closed||!canWrite();
  const check=()=>{if(isReadOnly())throw fail('Library is not editable in this tab.','READ_ONLY');};
  const locked=async fn=>{
    check();
    const start=performance.now();
    return withClassLock(namespace,'library-workspace',async()=>{
      libraryTiming('lock',start);
      check();
      return fn();
    });
  };
  const changes=libraryChannel('clipresponse:library-saved:'+String(accountId));
  const channel=libraryChannel('clipresponse:library:'+namespaceKey(namespace));
  const copyListeners=new Set();
  const updateListeners=new Set();
  const mediaWaiters=new Set();
  let copyEvents=Promise.resolve(),readerCopyVersion=0;
  const receiveCopy=message=>{
    if(closed||!message||message.type!=='library-copy'||message.library_type!==type||typeof message.id!=='string')return;
    copyEvents=copyEvents.then(async()=>{
      if(closed)return;
      const rec=await storage.readClass(message.id);
      const saved=acceptedRecord(rec);
      if(isReadOnly()&&saved){
        readerCopyVersion++;
        const existing=readerSnapshot?readerSnapshot.get(message.id):null;
        const existingRev=existing?existing.revision:0;
        if(readerSnapshot&&saved.revision>existingRev){
          if(readerSnapshot.has(message.id)||protectedByRevision(rec,readerRevision)){
            readerSnapshot.set(message.id,saved);
          }else{
            await refreshReader();
          }
        }
      }
      if(closed)return;
      for(const listener of copyListeners)listener(message.id);
    }).catch(error=>{if(!closed)console.warn('Library copy refresh failed',error);});
  };
  if(channel)channel.addEventListener('message',event=>receiveCopy(event.data));
  const notify=(copyId=null)=>{
    const message=copyId?{type:'library-copy',library_type:type,id:copyId}:{type:'library-updated',library_type:type};
    try{if(channel)channel.postMessage(message);}catch{ /* Cross-tab delivery is best effort. */ }
    if(copyId)receiveCopy(message);
    for(const listener of updateListeners)listener(copyId);
  };
  const decodeTimed=bytes=>measure('decode',()=>decode(bytes));
  async function doc(record){
    const {id,revision,bytes}=record;
    const hit=cache.get(id);
    // Media resolution can change draft bytes without changing revision or save ID.
    if(hit&&bytes instanceof Uint8Array&&hit.revision===revision&&
      (hit.bytes===bytes||(hit.bytes.length===bytes.length&&hit.bytes.every((v,i)=>v===bytes[i])))){
      return structuredClone(hit.entry);
    }
    const entry=await decodeTimed(bytes);
    if(entry.id!==id||entry.library_type!==type)throw Error('Library cache identity mismatch');
    version++;
    const value={...entry,revision};
    const size=bytes instanceof Uint8Array?bytes.byteLength*3:Infinity;
    const prior=cache.get(id);
    if(prior){cache.delete(id);weight-=prior.size;}
    if(!closed&&size<=8_000_000){
      cache.set(id,{revision,bytes:bytes.slice(),entry:structuredClone(value),size});
      weight+=size;
      while(weight>8_000_000||cache.size>512){
        const oldest=cache.keys().next().value;
        weight-=cache.get(oldest).size;
        cache.delete(oldest);
      }
    }
    return value;
  }
  async function cachedRecords(){return Object.values((await readAll()).classes);}
  async function acceptedCache(){return (await cachedRecords()).map(acceptedRecord).filter(Boolean);}
  async function records(){
    if(!isReadOnly())return cachedRecords();
    return readerSnapshot===null?acceptedCache():[...readerSnapshot.values()];
  }
  async function catalog(rows=undefined){
    const result=[];
    rows??=await records();
    for(const rec of rows){
      if(closed)throw fail('Library workspace closed.','CLOSED');
      if(!rec.deleted)result.push(await doc(rec));
    }
    return {version,initialized:initialized||readerRevision>=0||rows.length>0,entries:result.sort((a,b)=>a.title.localeCompare(b.title)),pending:rows.filter(r=>r.outbox)};
  }
  const list=async ()=>(await catalog()).entries;
  async function verify(write=true){
    if(!await measure('authorize',()=>authorize(write)))throw fail('Sign in as the same account before syncing Library changes.','ACCOUNT_CHANGED');
    if(closed)throw fail('Library workspace closed.','CLOSED');
    if(!write)return;
    check();
  }
  async function refreshReader(providedManifest=undefined){
    if(closed)throw fail('Library workspace closed.','CLOSED');
    // Only a successful online manifest can replace an authoritative reader snapshot.
    // Before the first manifest, list reads the available accepted shared cache.
    if(!online())return catalog();
    const copyVersion=readerCopyVersion;
    const cached=new Map((await acceptedCache()).map(rec=>[rec.id,rec]));
    await verify(false);
    const manifest=providedManifest||await fetchManifest();
    manifestEntries(manifest,type);
    if(manifest.library_revision<readerRevision)return catalog();
    const next=new Map(),missing=[];
    for(const row of manifest.entries){
      const id=row.entry_id;
      const previous=readerSnapshot?.get(id),local=cached.get(id);
      const rec=previous?.revision===row.revision?previous:local?.revision===row.revision?local:null;
      next.set(id,rec);
      if(!rec)missing.push(row);
      else await doc(rec);
    }
    for(const [id,rec] of await download(missing))next.set(id,rec);
    if(manifest.library_revision<readerRevision)return catalog();
    if(closed)throw fail('Library workspace closed.','CLOSED');
    if(copyVersion!==readerCopyVersion)return refreshReader();
    readerSnapshot=next;
    readerRevision=manifest.library_revision;
    return catalog();
  }
  const reportSave=(id,status,message)=>globalThis.indexedDB&&reportActivity(accountId,{
    id:'library-save:'+id,title:'Library save',status,message});
  const isAdditiveCopy=rec=>Boolean(rec?.outbox?.addCopy===true&&rec.revision===0&&rec.outbox.revision===0&&!rec.outbox.deleted);
  async function prepareOutboxMedia(rec){
    if(!resolveMedia||rec.outbox?.deleted)return {ready:true,record:rec};
    const entry=await decodeTimed(rec.bytes);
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
  async function releasePinsForEntry(entryId,committedDoc){
    if(!activeMediaSession)return;
    try{
      await releaseUnusedInstructionMediaPins({
        session:activeMediaSession,
        ownerId:accountId,
        workspace:type,
        documentId:entryId,
        confirmedDoc:committedDoc,
        readDocs:async()=>{
          const all=(await readAll()).classes||{};
          const latestRec=all[entryId]||await storage.readClass(entryId).catch(()=>null);
          const activeDocs=[];
          const preservedDocs=[];
          if(committedDoc)activeDocs.push(committedDoc);
          for(const candidateBytes of [latestRec?.bytes,latestRec?.accepted_bytes,latestRec?.outbox?.bytes]){
            if(!candidateBytes)continue;
            try{activeDocs.push(await decodeTimed(candidateBytes));}catch{ /* Skip unreadable bytes. */ }
          }
          for(const row of Object.values(all)){
            if(row?.id===entryId&&row?.status&&['conflict','rejected'].includes(row.status)&&row.bytes){
              try{preservedDocs.push(await decodeTimed(row.bytes));}catch{ /* Skip unreadable conflict bytes. */ }
            }
          }
          return {activeDocs,preservedDocs};
        }
      });
    }catch{ /* Best-effort pin cleanup after durable ack. */ }
  }
  function scheduleMediaFlush(id){
    if(closed||!resolveMedia||!online()||mediaWaiters.has(id))return;
    mediaWaiters.add(id);
    void runMediaFlushTask({
      id,storage,resolveMedia,decodeTimed,encode,online,locked,
      scheduleBackgroundCommit,isClosed:()=>closed,isReadOnly,notify,mediaWaiters,scheduleMediaFlush
    });
  }
  async function resolveCommitRecord(rec){
    if(rec.outbox.deleted||!resolveMedia)return rec;
    const prepared=await prepareOutboxMedia(rec);
    if(prepared.ready)return prepared.record;
    scheduleMediaFlush(rec.id);
    return null;
  }
  async function prepareAndMarkAttempted(rec){
    const readyRec=await resolveCommitRecord(rec);
    if(!readyRec)return null;
    const box=readyRec.outbox;
    if(!box.deleted){
      const candidateEntry=await decodeTimed(readyRec.bytes);
      if(collectLocalMediaRefs(candidateEntry).localVideos.size>0){
        scheduleMediaFlush(readyRec.id);
        return null;
      }
    }
    await storage.updateClass(readyRec.id,current=>{
      if(current?.outbox?.save_id!==box.save_id)throw fail('Local Library changed.','LOCAL_CHANGED');
      return {...current,attempted:true};
    });
    return {rec:readyRec,box};
  }
  async function applyCommitReceipt(rec,box,receipt){
    if(receipt.entry_id!==rec.id||receipt.save_id!==box.save_id||
      (box.deleted?receipt.deleted!==true:receipt.revision!==box.revision+1||receipt.library_type!==type))
      throw Error('Library save acknowledgment did not match the frozen request');
    check();
    const knownRev=knownLibraryRevision((await readAll()).meta);
    const baseRev=validRevision(box.base_library_revision)?box.base_library_revision:Math.max(knownRev,0);
    const commitRev=validRevision(receipt.library_revision)?receipt.library_revision:Math.max(knownRev,baseRev+1);
    const preCurrent=await storage.readClass(rec.id);
    const isSuperseded=Boolean(preCurrent&&preCurrent.outbox?.save_id!==box.save_id);
    if(!isSuperseded){
      const committedDoc=!box.deleted&&rec.bytes?await decodeTimed(rec.bytes).catch(()=>null):null;
      await releasePinsForEntry(rec.id,committedDoc);
    }
    let superseded=false;
    const next=await storage.updateClass(rec.id,current=>{
      if(!current)return null;
      if(current.outbox?.save_id!==box.save_id){
        if(current.outbox&&!box.deleted){
          superseded=true;
          return {
            ...current,
            revision:receipt.revision,
            accepted_bytes:rec.bytes,
            attempted:false,
            outbox:{...current.outbox,revision:receipt.revision}
          };
        }
        throw fail('Local Library changed.','LOCAL_CHANGED');
      }
      return box.deleted?null:{id:rec.id,type,revision:receipt.revision,bytes:rec.bytes,status:'clean',outbox:null,min_delete_revision:commitRev+1};
    });
    await storage.updateMeta(meta=>({...meta,library_revision:Math.max(knownLibraryRevision(meta),commitRev)}));
    notify();
    if(superseded&&next?.outbox){
      scheduleBackgroundCommit(rec.id,next.outbox.save_id);
      return {status:'pending',record:next,superseded:true};
    }
    void reportSave(rec.id,'success','Library changes saved.');
    if(box.propagate!==false){
      const message={type:'library-saved',libraryEntryId:rec.id,libraryType:type,
        revision:receipt.revision,protectedContentChanged:box.protectedContentChanged};
      try{changes?.postMessage(message);}catch{ /* Save succeeded. Cross-tab notification is best effort. */ }
      void Promise.resolve().then(()=>onSaved(message)).catch(()=>{});
    }
    return {status:'saved',record:next};
  }
  async function applyCommitError(rec,box,error){
    if(isReadOnly())return {status:'pending',record:rec,error};
    const status=saveFailureStatus(error);
    const next=await storage.updateClass(rec.id,current=>current?.outbox?.save_id===box.save_id?
      {...current,status,error:error.message}:current);
    const activity=status==='pending'?'waiting':'error';
    void reportSave(rec.id,activity,error.message);
    notify();return {status,record:next,error};
  }
  async function commit(rec){
    if(!rec?.outbox||!online())return {status:'pending',record:rec};
    if(['conflict','rejected'].includes(rec.status))return {status:rec.status,record:rec};
    let box=rec.outbox;
    // Never regenerate an ambiguous request after a release change; the same
    // idempotency token/bytes must be retried after successful release preflight.
    try{
      check();
      const prepared=await prepareAndMarkAttempted(rec);
      if(!prepared)return {status:'pending',record:rec};
      rec=prepared.rec;
      box=prepared.box;
      const receipt=await transport.commit(box);
      return await applyCommitReceipt(rec,box,receipt);
    }catch(error){
      return applyCommitError(rec,box,error);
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
    const knownRev=knownLibraryRevision(await readMeta());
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
    let box=rec.outbox;
    const reportCopy=(status,message)=>globalThis.indexedDB&&reportActivity(accountId,{
      id:'library-copy:'+type+':'+rec.id,title:copyTitle(rec),status,message,
      retry:status==='waiting'?'library-copy':null,jobId:rec.id,libraryType:type});
    try{
      if(closed)throw fail('Library workspace closed.','CLOSED');
      if(!box.deleted){
        const candidate=await decodeTimed(rec.bytes);
        if(collectLocalMediaRefs(candidate).localVideos.size>0){
          // A Studio video may still be uploading. Resolve its existing job
          // under the copy lock before freezing the first network request.
          if(type!=='response'||!resolveMedia)return {status:'pending',record:rec};
          await verifyCopyAccount();
          const prepared=await prepareOutboxMedia(rec);
          if(!prepared.ready)return {status:'pending',record:rec};
          rec=prepared.record;
          box=rec.outbox;
        }
      }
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
        addCopy:true,title:entry.title,protectedContentChanged:false,propagate:false,base_library_revision:await currentBaseRevision()};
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
  const activeCommits=new Map();
  function scheduleBackgroundCommit(id,saveIdToken,verified=false){
    const active=activeCommits.get(id);
    if(active){
      if(active.token!==saveIdToken)active.next=saveIdToken;
      return active.task;
    }
    const entry={token:saveIdToken,next:null,task:null};
    const task=(async()=>{
      if(closed||!online())return;
      let prepared=null;
      try{
        if(!verified)await verify();
        prepared=await locked(async()=>{
          const current=await storage.readClass(id);
          if(!current?.outbox||current.status!=='pending'||current.outbox.save_id!==saveIdToken)return null;
          return prepareAndMarkAttempted(current);
        });
      }catch{
        // Pending outbox remains durable for retry on refresh/online.
        return;
      }
      if(!prepared||closed)return;
      try{
        const receipt=await transport.commit(prepared.box);
        if(closed)return;
        await locked(()=>applyCommitReceipt(prepared.rec,prepared.box,receipt));
      }catch(error){
        if(closed)return;
        await locked(()=>applyCommitError(prepared.rec,prepared.box,error)).catch(()=>{});
      }
    })().finally(()=>{
      activeCommits.delete(id);
      if(entry.next&&!closed)return scheduleBackgroundCommit(id,entry.next);
    });
    entry.task=task;
    activeCommits.set(id,entry);
    return task;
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
  function assertMutationTarget(current,entry,deleted,createOnly){
    if(entry.library_type!==type||!validRevision(entry.revision))throw Error('Invalid Library edit');
    if(createOnly&&(deleted||entry.revision!==0))throw Error('Invalid Library creation');
    if(hasPendingOutbox(current))throw fail('Retry or resolve the pending Library change first.','SAVE_PENDING');
    if(!deleted&&createOnly){
      if(current)throw fail('Library entry already exists; refusing to overwrite.','ID_COLLISION');
    }else if(!deleted&&entry.revision>0&&!current){
      throw fail('Library entry no longer exists.','LOCAL_CHANGED');
    }
    if((current?.revision??0)!==entry.revision)throw fail('Library entry changed. Refresh before editing.','LOCAL_CHANGED');
  }
  async function mutate(entry,deleted,{backgroundCommit=false,createOnly=false}={}){
    return locked(async()=>{
      const current=await storage.readClass(entry.id);
      assertMutationTarget(current,entry,deleted,createOnly);
      if(deleted&&!current)return {status:'clean',record:null};
      if(deleted&&entry.revision===0){check();await storage.updateClass(entry.id,()=>null);notify();return {status:'saved',record:null};}
      const bytes=deleted?current.bytes:await encode(entry);
      const accepted=current?.outbox?current.accepted_bytes:current?.bytes;
      const before=accepted?await decodeTimed(accepted):null;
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
  async function refresh(options={}){
    return (await refreshCatalog(options)).entries;
  }
  async function refreshCatalog({flush=true,manifest:providedManifest=undefined}={}){
    if(isReadOnly())return refreshReader(providedManifest);
    if(!online())return catalog();
    await verify();
    const before=await readAll();
    if(flush){
      const queue=Object.values(before.classes).filter(rec=>rec.outbox&&rec.status==='pending');
      await measure('outbox',()=>Promise.all(queue.map(rec=>isAdditiveCopy(rec)
        ?resumeCopies(rec.id):scheduleBackgroundCommit(rec.id,rec.outbox.save_id,true))));
    }
    const manifest=providedManifest||await fetchManifest();
    const ids=manifestEntries(manifest,type);
    if(manifest.library_revision<knownLibraryRevision(before.meta))return catalog();
    const downloaded=await download(manifest.entries.filter(row=>{
      const current=before.classes[row.entry_id];
      return !current||(!current.outbox&&current.revision<row.revision);
    }));
    // Recheck the latest drafts and watermark inside the same transaction as all writes.
    const snapshot=await locked(()=>readAll(({classes,meta})=>{
      check();
      const changed=[];
      if(manifest.library_revision<knownLibraryRevision(meta))return changed;
      for(const row of manifest.entries){
        const id=row.entry_id,current=classes[id];
        if(current?.outbox||current?.revision>row.revision)continue;
        if(current?.revision===row.revision){
          if(!validRevision(current.min_delete_revision))continue;
          delete current.min_delete_revision;
        }else{
          const saved=downloaded.get(id);
          if(!saved)throw Error('Library changed during refresh; retry.');
          classes[id]={...saved,status:'clean',outbox:null};
        }
        changed.push(id);
      }
      for(const rec of Object.values(classes)){
        if(ids.has(rec.id)||rec.outbox||protectedByRevision(rec,manifest.library_revision))continue;
        delete classes[rec.id];
        changed.push(rec.id);
      }
      meta.library_revision=manifest.library_revision;
      return changed;
    }));
    return catalog(Object.values(snapshot.classes));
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
  const mediaSyncSub=(mediaStorage||activeMediaSession)
    ? subscribePendingMediaSync({
        storage:mediaStorage,
        session:activeMediaSession,
        owner:accountId,
        eventTarget,
        onEvent:()=>{
          if(closed||!online())return;
          if(type==='response'&&(canAddCopy()||!isReadOnly())){
            void resumeCopies().catch(error=>console.warn('Response copy sync deferred',error.message));
          }
          if(isReadOnly())return;
          void cachedRecords().then(rows=>{
            for(const row of rows){
              if(type==='response'&&isAdditiveCopy(row))continue;
              if(row?.outbox&&row.status==='pending'&&!row.outbox.deleted){
                scheduleBackgroundCommit(row.id,row.outbox.save_id);
              }
            }
          }).catch(()=>{});
        }
      })
    : null;
  async function recover(){
    if(isReadOnly()||!online())return;
    if(type==='response')await resumeCopies();
    const pending=(await cachedRecords()).filter(row=>row.status==='pending'&&row.outbox&&!isAdditiveCopy(row));
    if(!pending.length)return;
    await verify();
    await Promise.allSettled(pending.map(row=>scheduleBackgroundCommit(row.id,row.outbox.save_id,true)));
  }
  return {catalog,refreshCatalog,list,records,refresh,isReadOnly,addCopy,resumeCopies,recover,
    watchCopies(listener){copyListeners.add(listener);return ()=>copyListeners.delete(listener);},
    watchUpdates(listener){updateListeners.add(listener);return ()=>updateListeners.delete(listener);},
    create:(entry,options)=>mutate(entry,false,{...options,createOnly:true}),
    save:(entry,options)=>mutate(entry,false,options),remove:entry=>mutate(entry,true),discard,getAccepted,
    async get(id){
      if(isReadOnly())return getAccepted(id);
      const rec=await storage.readClass(id);return rec&&!rec.deleted?doc(rec):null;
    },
    async isBlocked(id){
      if(isReadOnly())return false;
      const rec=await storage.readClass(id);
      return Boolean(rec?.outbox&&rec.attempted!==false);
    },
    close(){closed=true;mediaSyncSub?.unsubscribe?.();lifetime.abort();cache.clear();copyListeners.clear();updateListeners.clear();mediaWaiters.clear();channel?.close();changes?.close();storage.close?.();}};
}
