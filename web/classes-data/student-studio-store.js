// Local-first per-class IndexedDB store and sync client for Student Studio (class_blobs).
// Reuses the Classes2 per-class IndexedDB storage and browser Web Worker gunzip.
import {createIndexedClassStorage} from './workspace-store.js';
import {MAX_PART_SIZE,readBounded} from '../../shared/classes-data/workspace-binary-limits.js';

const API_PREFIX='/api/classes-data';
const validRevision=value=>Number.isSafeInteger(value)&&value>=0;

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
          updated_at:item.updated_at??null
        };
      });
      if(typeof data.assets_revision_key==='string')list.assets_revision_key=data.assets_revision_key;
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
      const active=Number(res.headers.get('X-Class-Active')??'1');
      if(!res.headers.has('X-Student-Revision')||!validRevision(revision)||revision<1)throw Error('Invalid student class revision');
      const bytes=await readBounded(res.body,MAX_PART_SIZE);
      const course=await decode(bytes);
      if(course.id!==classId)throw Error('Downloaded student class ID mismatch');
      return {class_id:classId,active:active===0?0:1,revision,course};
    },
    async readAssets(){
      const res=await fetchImpl(API_PREFIX+'/student/assets',{credentials:'same-origin',cache:'no-store'});
      if(!res.ok){
        const body=await res.json().catch(()=>({}));
        throw Object.assign(Error(body?.error?.message||'Student asset metadata failed'),body?.error||{},{status:res.status});
      }
      const data=await res.json();
      if(!Array.isArray(data?.assets))throw Error('Invalid student asset metadata');
      return data.assets;
    }
  };
}

export function createStudentStudioStore({
  accountId,
  origin=globalThis.location?.origin||'http://localhost',
  storage,
  transport=createStudentBlobTransport()
}){
  const db=storage||createIndexedClassStorage(
    {environment:'student-studio',origin,accountId:String(accountId),fixture:'class-blobs',schema:1}
  );

  function extractSnapshot(raw){
    const courses=Object.values(raw.classes||{})
      .map(record=>record?.course)
      .filter(course=>course&&course.publication_state==='published');
    const assets=Array.isArray(raw.meta?.assets)?raw.meta.assets:[];
    return {courses,assets};
  }

  return {
    async hydrate(){
      return extractSnapshot(await db.readAll());
    },

    async sync({forceAssets=false}={}){
      const local=await db.readAll();
      const localClasses=local.classes||{};
      const remoteRevisions=await transport.readRevisions();
      const remoteById=new Map(remoteRevisions.map(item=>[item.class_id,item]));
      let changed=false;

      // Evict classes no longer returned (unenrollment, unpublish, or deletion).
      for(const localId of Object.keys(localClasses)){
        if(!remoteById.has(localId)){
          await db.updateClass(localId,()=>null);
          changed=true;
        }
      }

      // Download only classes whose student_revision changed or are not cached locally.
      for(const remote of remoteRevisions){
        const existing=localClasses[remote.class_id];
        if(existing&&existing.revision===remote.revision&&existing.active===remote.active&&existing.course){
          continue;
        }
        const downloaded=await transport.readClass(remote.class_id);
        if(!downloaded){
          if(existing){
            await db.updateClass(remote.class_id,()=>null);
            changed=true;
          }
          continue;
        }
        await db.updateClass(remote.class_id,()=>({
          class_id:downloaded.class_id,
          revision:downloaded.revision,
          active:downloaded.active,
          updated_at:remote.updated_at??null,
          course:downloaded.course
        }));
        changed=true;
      }

      // Refresh indexed asset metadata only on cold start or when enrolled class revisions changed.
      const classKey=remoteRevisions
        .map(item=>`${item.class_id}:${item.revision}:${item.active}`)
        .sort()
        .join('|');
      const assetsRevisionKey=typeof remoteRevisions.assets_revision_key==='string'
        ?JSON.stringify([classKey,remoteRevisions.assets_revision_key]):classKey;
      const hasCachedAssets=Array.isArray(local.meta?.assets)&&local.meta?.assets_revision_key===assetsRevisionKey;
      let assets=Array.isArray(local.meta?.assets)?local.meta.assets:[];
      if(forceAssets||changed||!hasCachedAssets){
        try{
          const downloaded=await transport.readAssets();
          await db.updateMeta(meta=>({...meta,assets:downloaded,assets_revision_key:assetsRevisionKey}));
          assets=downloaded;
        }catch(error){
          // Keep previously cached asset metadata if asset metadata lookup fails transiently.
          console.warn('Student asset metadata refresh deferred:',error.message);
        }
      }

      const next=extractSnapshot(await db.readAll());
      return {...next,assets,changed,synced:true};
    },

    close(){
      db.close?.();
    }
  };
}
