// Local-first per-class IndexedDB store and sync client for Student Studio (class_blobs).
// Reuses the Classes per-class IndexedDB storage and browser Web Worker gunzip.
import {createIndexedClassStorage, classSyncChannelName, namespaceKey} from './workspace-store.js';
import {MAX_PART_SIZE,readBounded} from '../../shared/classes-data/workspace-binary-limits.js';

import {normalizeLegacyAssignmentDates} from '../../shared/classes-data/model.js';

const API_PREFIX='/api/classes-data';
const validRevision=value=>Number.isSafeInteger(value)&&value>=0;
export const STUDENT_SYNC_MAX_AGE_MS=45_000;

// Version the key so previously cached teacher-wide keys cannot match.
function assetKey(own,pairs,accessPairs=null){
  if(!validRevision(own)||!Array.isArray(pairs)||pairs.some(pair=>
    !Array.isArray(pair)||typeof pair[0]!=='string'||!validRevision(pair[1])))
    throw Error('Invalid student asset revisions');
  const sortedPairs=[...pairs].sort((a,b)=>a[0].localeCompare(b[0]));
  if(Array.isArray(accessPairs)){
    if(accessPairs.some(pair=>!Array.isArray(pair)||typeof pair[0]!=='string'||!validRevision(pair[1])))
      throw Error('Invalid student assignment access revisions');
    const nonZeroAccessPairs=[...accessPairs]
      .filter(pair=>pair[1]>0)
      .sort((a,b)=>a[0].localeCompare(b[0]));
    if(nonZeroAccessPairs.length>0){
      return JSON.stringify(['class-assets-v1',own,sortedPairs,nonZeroAccessPairs]);
    }
  }
  return JSON.stringify(['class-assets-v1',own,sortedPairs]);
}
function classAssetKey(list){
  return assetKey(
    list.own_assets_revision,
    list.map(c=>[c.class_id,c.assets_revision]),
    list.map(c=>[c.class_id,Number(c.assignment_access_revision||0)])
  );
}
function sameClassAssetScope(a,b){
  try{
    const x=JSON.parse(a),y=JSON.parse(b);
    return x[0]===y[0]&&JSON.stringify(x[2])===JSON.stringify(y[2])&&JSON.stringify(x[3]||[])===JSON.stringify(y[3]||[]);
  }catch{return false;}
}
const localSyncLocks=new Map();
function withSyncLock(name,lockManager,task){
  if(lockManager?.request)return lockManager.request(name,task);
  const previous=localSyncLocks.get(name)||Promise.resolve();
  const next=previous.catch(()=>{}).then(task);
  const tail=next.catch(()=>{});
  localSyncLocks.set(name,tail);
  void tail.then(()=>{if(localSyncLocks.get(name)===tail)localSyncLocks.delete(name);});
  return next;
}

function decodeInWorker(bytes){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./workspace-compression-worker.js',import.meta.url),{type:'module'});
    const finish=(fn,value)=>{worker.terminate();fn(value);};
    worker.onmessage=({data})=>data.error
      ?finish(reject,Object.assign(Error(data.error.message),{code:data.error.code}))
      :finish(resolve,data.result);
    worker.onerror=()=>finish(reject,Error('Student class decompression worker failed'));
    worker.onmessageerror=()=>finish(reject,Error('Invalid decompression worker response'));
    try{worker.postMessage({operation:'decodeStudentClass',bytes},[bytes.buffer]);}
    catch(error){finish(reject,error);}
  });
}

export function createStudentBlobTransport({fetchImpl=globalThis.fetch,decode=decodeInWorker}={}){
  return {
    async readRevisions(){
      const res=await fetchImpl(API_PREFIX+'/student/classes/revisions?asset_revisions=1',{credentials:'same-origin',cache:'no-store'});
      if(!res.ok){
        const body=await res.json().catch(()=>({}));
        throw Object.assign(Error(body?.error?.message||'Student class revision check failed'),body?.error||{},{status:res.status});
      }
      const data=await res.json();
      if(!Array.isArray(data?.classes))throw Error('Invalid student class revision response');
      const list=data.classes.map(item=>{
        if(typeof item?.class_id!=='string'||!validRevision(item.revision))throw Error('Invalid student class revision entry');
        return {
          class_id:item.class_id,
          active:item.active===0?0:1,
          revision:item.revision,
          assignment_access_revision:validRevision(item.assignment_access_revision)?item.assignment_access_revision:0,
          assets_revision:item.assets_revision,
          updated_at:item.updated_at??null
        };
      });
      list.own_assets_revision=data.own_assets_revision;
      classAssetKey(list);
      return list;
    },
    async readClass(classId){
      const res=await fetchImpl(API_PREFIX+'/student/classes/'+encodeURIComponent(classId),{credentials:'same-origin',cache:'no-store'});
      if(res.status===404)return null;
      if(!res.ok){
        const body=await res.json().catch(()=>({}));
        throw Object.assign(Error(body?.error?.message||'Student class download failed'),body?.error||{},{status:res.status});
      }
      const revision=Number(res.headers.get('X-Student-Revision'));
      const rawAccessRev=res.headers.get('X-Assignment-Access-Revision');
      const assignmentAccessRevision=rawAccessRev===null?0:Number(rawAccessRev);
      const active=Number(res.headers.get('X-Class-Active')??'1');
      if(!res.headers.has('X-Student-Revision')||!validRevision(revision)||revision<1)throw Error('Invalid student class revision');
      if(rawAccessRev!==null&&!validRevision(assignmentAccessRevision))throw Error('Invalid assignment access revision');
      const bytes=await readBounded(res.body,MAX_PART_SIZE);
      const course=await decode(bytes);
      if(course.id!==classId)throw Error('Downloaded student class ID mismatch');
      return {
        class_id:classId,
        active:active===0?0:1,
        revision,
        assignment_access_revision:assignmentAccessRevision,
        course
      };
    },
    async readAssets(){
      const res=await fetchImpl(API_PREFIX+'/student/assets?asset_revisions=1',{credentials:'same-origin',cache:'no-store'});
      if(!res.ok){
        const body=await res.json().catch(()=>({}));
        throw Object.assign(Error(body?.error?.message||'Student asset metadata failed'),body?.error||{},{status:res.status});
      }
      const data=await res.json();
      if(!Array.isArray(data?.assets))throw Error('Invalid student asset metadata');
      return {
        assets:data.assets,
        revisionKey:assetKey(data.own_assets_revision,data.class_asset_revisions,data.class_access_revisions)
      };
    }
  };
}

export function createStudentStudioStore({
  accountId,
  origin=globalThis.location?.origin||'http://localhost',
  storage,
  transport=createStudentBlobTransport(),
  lockManager=globalThis.navigator?.locks,
  channelFactory=typeof globalThis.BroadcastChannel==='function'?name=>new globalThis.BroadcastChannel(name):null,
  onRemovedAssets=null,
  now=()=>Date.now()
}){
  const namespace={environment:'student-studio',origin,accountId:String(accountId),fixture:'class-blobs',schema:1};
  const db=storage||createIndexedClassStorage(namespace);
  const lockName='clipresponse:student-class-sync:'+namespaceKey(namespace);
  const listeners=new Set();
  let channel=null,flight=null,closed=false;
  try{
    channel=channelFactory?.(classSyncChannelName(namespace))||null;
    channel?.unref?.();
    if(channel)channel.onmessage=event=>{
      if(closed||event.data?.type!=='student-sync-completed')return;
      for(const listener of listeners){
        try{listener({...event.data,source:'broadcast'});}catch(error){console.warn('Student class sync listener:',error.message);}
      }
    };
  }catch{channel=null;}


  function extractSnapshot(raw){
    const courses=Object.values(raw.classes||{})
      .map(record=>normalizeLegacyAssignmentDates(record?.course))
      .filter(course=>course&&course.publication_state==='published');
    const assets=Array.isArray(raw.meta?.assets)?raw.meta.assets:[];
    return {courses,assets,lastSyncedAt:Number(raw.meta?.student_last_synced_at||0)};
  }

  async function syncUnlocked(local,{forceAssets}){
      if(closed)throw Error('Student class store closed');
      const localClasses=local.classes||{};
      const remoteRevisions=await transport.readRevisions();
      const remoteById=new Map(remoteRevisions.map(item=>[item.class_id,item]));
      let changed=false,missingClass=false;

      // Evict classes no longer returned (unenrollment, unpublish, or deletion).
      for(const localId of Object.keys(localClasses)){
        if(!remoteById.has(localId)){
          await db.updateClass(localId,()=>null);
          changed=true;
        }
      }

      // Download only classes whose student_revision or assignment_access_revision changed,
      // or that are not cached locally.
      for(const remote of remoteRevisions){
        const existing=localClasses[remote.class_id];
        const existingAccessRev=existing?.assignment_access_revision??0;
        const remoteAccessRev=remote.assignment_access_revision??0;
        if(existing&&existing.revision===remote.revision&&existingAccessRev===remoteAccessRev&&existing.active===remote.active&&existing.course){
          continue;
        }
        const downloaded=await transport.readClass(remote.class_id);
        if(!downloaded){
          missingClass=true;
          if(existing){
            await db.updateClass(remote.class_id,()=>null);
            changed=true;
          }
          continue;
        }
        await db.updateClass(remote.class_id,()=>({
          class_id:downloaded.class_id,
          revision:downloaded.revision,
          assignment_access_revision:downloaded.assignment_access_revision??remoteAccessRev,
          active:downloaded.active,
          updated_at:remote.updated_at??null,
          course:downloaded.course
        }));
        changed=true;
      }

      // Class content changes do not invalidate independent asset metadata,
      // unless assignment access or class asset revisions changed.
      const assetsRevisionKey=classAssetKey(remoteRevisions);
      const cachedKey=local.meta?.assets_revision_key;
      const prevAssets=Array.isArray(local.meta?.assets)?local.meta.assets:[];
      const hasCachedAssets=Array.isArray(local.meta?.assets)&&cachedKey===assetsRevisionKey;
      let assets=prevAssets;
      let assetsChanged=false;
      if(forceAssets||missingClass||!hasCachedAssets){
        try{
          const downloaded=await transport.readAssets();
          // Store the actual snapshot key, not the earlier revision-check key.
          await db.updateMeta(meta=>({...meta,assets:downloaded.assets,assets_revision_key:downloaded.revisionKey}));
          assetsChanged=JSON.stringify(downloaded.assets)!==JSON.stringify(assets);
          assets=downloaded.assets;
        }catch(error){
          // A known class-access change may revoke cached metadata. Discard
          // the stale collection if the newly authorized refresh failed.
          if(missingClass||!sameClassAssetScope(cachedKey,assetsRevisionKey)){
            assetsChanged=assets.length>0;
            assets=[];
            await db.updateMeta(meta=>({...meta,assets:[],assets_revision_key:null}));
          }
          console.warn('Student asset metadata refresh deferred:',error.message);
        }
      }
      const nextAssetIds=new Set(assets.map(a=>a?.id).filter(Boolean));
      const removedAssetIds=[...new Set(prevAssets.map(a=>a?.id).filter(id=>id&&!nextAssetIds.has(id)))];
      if(removedAssetIds.length>0&&typeof onRemovedAssets==='function'){
        await Promise.resolve(onRemovedAssets(removedAssetIds))
          .catch(error=>console.warn('Student media eviction:',error?.message||error));
      }

      const syncedAt=now();
      await db.updateMeta(meta=>({...meta,student_last_synced_at:syncedAt,
        student_sync_generation:Number(meta.student_sync_generation||0)+1}));
      const next=extractSnapshot(await db.readAll());
      const event={type:'student-sync-completed',changed:changed||assetsChanged,syncedAt};
      try{if(!closed)channel?.postMessage(event);}catch{}
      return {...next,assets,removedAssetIds,changed:changed||assetsChanged,synced:true};
  }

  return {
    async hydrate(){return extractSnapshot(await db.readAll());},
    subscribe(listener){
      listeners.add(listener);
      return ()=>listeners.delete(listener);
    },
    sync({forceAssets=false,maxAgeMs=0}={}){
      if(closed)return Promise.reject(Error('Student class store closed'));
      if(flight)return flight;
      const run=(async()=>{
        const before=await db.readAll();
        return withSyncLock(lockName,lockManager,async()=>{
          if(closed)throw Error('Student class store closed');
          const local=await db.readAll();
          const last=Number(local.meta?.student_last_synced_at||0);
          const peerFinished=local.meta?.student_sync_generation!==before.meta?.student_sync_generation;
          if(!forceAssets&&(peerFinished||(maxAgeMs>0&&last>0&&now()-last<maxAgeMs))){
            return {...extractSnapshot(local),changed:false,synced:true,reused:true};
          }
          return syncUnlocked(local,{forceAssets});
        });
      })();
      flight=run;
      void run.then(()=>{if(flight===run)flight=null;},()=>{if(flight===run)flight=null;});
      return run;
    },
    async matchesSyncRevisions(remoteClasses,ownAssetsRevision){
      if(!Array.isArray(remoteClasses)||!validRevision(ownAssetsRevision))return false;
      const local=await db.readAll();
      const localClasses=local.classes||{};
      if(Object.keys(localClasses).length!==remoteClasses.length)return false;
      for(const remote of remoteClasses){
        if(typeof remote?.class_id!=='string'||!validRevision(remote.revision))return false;
        const existing=localClasses[remote.class_id];
        const active=remote.active===0?0:1;
        const remoteAccessRev=validRevision(remote.assignment_access_revision)?remote.assignment_access_revision:0;
        const existingAccessRev=existing?.assignment_access_revision??0;
        if(!existing||existing.revision!==remote.revision||existingAccessRev!==remoteAccessRev||existing.active!==active||!existing.course)return false;
      }
      const normalized=remoteClasses.map(item=>({
        class_id:item.class_id,
        assets_revision:item.assets_revision,
        assignment_access_revision:validRevision(item.assignment_access_revision)?item.assignment_access_revision:0
      }));
      normalized.own_assets_revision=ownAssetsRevision;
      try{
        return Array.isArray(local.meta?.assets)&&local.meta?.assets_revision_key===classAssetKey(normalized);
      }catch{
        return false;
      }
    },
    close(){
      if(closed)return;
      closed=true;listeners.clear();channel?.close?.();
      if(flight)void flight.then(()=>db.close?.(),()=>db.close?.());
      else db.close?.();
    }
  };
}
