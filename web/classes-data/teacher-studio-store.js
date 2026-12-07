// Local-first per-class IndexedDB store and sync client for Teacher Studio (class_blobs).
// Queries published classes (student_data IS NOT NULL) and downloads teacher_data blobs
// so quiz answer keys (correct_choice) and teacher fields are available client-side.
import {createIndexedClassStorage} from './workspace-store.js';
import {MAX_PART_SIZE,readBounded} from '../../shared/classes-data/workspace-binary-limits.js';

const API_PREFIX='/api/classes-data';
const validRevision=value=>Number.isSafeInteger(value)&&value>=0;

function decodeTeacherClassInWorker(bytes){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./workspace-compression-worker.js',import.meta.url),{type:'module'});
    const finish=(fn,value)=>{worker.terminate();fn(value);};
    worker.onmessage=({data})=>data.error
      ?finish(reject,Object.assign(Error(data.error.message),{code:data.error.code}))
      :finish(resolve,data.result);
    worker.onerror=()=>finish(reject,Error('Teacher class decompression worker failed'));
    worker.onmessageerror=()=>finish(reject,Error('Invalid decompression worker response'));
    try{worker.postMessage({operation:'decodeClass',bytes},[bytes.buffer]);}
    catch(error){finish(reject,error);}
  });
}

export function createTeacherBlobTransport({fetchImpl=globalThis.fetch,decode=decodeTeacherClassInWorker}={}){
  return {
    async readRevisions(){
      const res=await fetchImpl(API_PREFIX+'/teacher/classes/revisions?published=1',{credentials:'same-origin',cache:'no-store'});
      if(!res.ok){
        const body=await res.json().catch(()=>({}));
        throw Object.assign(Error(body?.error?.message||'Teacher class revision check failed'),body?.error||{},{status:res.status});
      }
      const data=await res.json();
      if(!Array.isArray(data?.classes))throw Error('Invalid teacher class revision response');
      return data.classes.map(item=>{
        if(typeof item?.class_id!=='string'||!validRevision(item.revision))throw Error('Invalid teacher class revision entry');
        return {
          class_id:item.class_id,
          active:item.active===0?0:1,
          revision:item.revision,
          student_revision:validRevision(item.student_revision)?item.student_revision:0,
          updated_at:item.updated_at??null,
          member_count:validRevision(item.member_count)?item.member_count:0
        };
      });
    },
    async readClass(classId){
      const res=await fetchImpl(API_PREFIX+'/teacher/classes/'+encodeURIComponent(classId),{credentials:'same-origin',cache:'no-store'});
      if(res.status===404)return null;
      if(!res.ok){
        const body=await res.json().catch(()=>({}));
        throw Object.assign(Error(body?.error?.message||'Teacher class download failed'),body?.error||{},{status:res.status});
      }
      const revision=Number(res.headers.get('X-Class-Revision'));
      const active=Number(res.headers.get('X-Class-Active')??'1');
      const student_revision=Number(res.headers.get('X-Student-Revision')??'0');
      if(!res.headers.has('X-Class-Revision')||!validRevision(revision)||revision<1)throw Error('Invalid teacher class revision');
      const bytes=await readBounded(res.body,MAX_PART_SIZE);
      const course=await decode(bytes);
      if(course.id!==classId)throw Error('Downloaded teacher class ID mismatch');
      return {
        class_id:classId,
        active:active===0?0:1,
        revision,
        student_revision:validRevision(student_revision)?student_revision:0,
        course:{...course,revision}
      };
    },
    async readAssets(){
      const res=await fetchImpl(API_PREFIX+'/teacher/assets',{credentials:'same-origin',cache:'no-store'});
      if(!res.ok){
        const body=await res.json().catch(()=>({}));
        throw Object.assign(Error(body?.error?.message||'Teacher asset metadata failed'),body?.error||{},{status:res.status});
      }
      const data=await res.json();
      return Array.isArray(data?.assets)?data.assets:[];
    }
  };
}

export function createTeacherStudioStore({
  accountId,
  origin=globalThis.location?.origin||'http://localhost',
  storage,
  transport=createTeacherBlobTransport()
}){
  const db=storage||createIndexedClassStorage(
    {environment:'teacher-studio',origin,accountId:String(accountId),fixture:'class-blobs',schema:1}
  );

  function extractSnapshot(raw){
    const courses=[];
    const memberCounts=new Map();
    for(const record of Object.values(raw.classes||{})){
      if(record?.course&&record.course.publication_state==='published'){
        courses.push(record.course);
        memberCounts.set(record.course.id,Number(record.member_count||0));
      }
    }
    const assets=Array.isArray(raw.meta?.assets)?raw.meta.assets:[];
    return {courses,assets,memberCounts};
  }

  return {
    async hydrate(){
      return extractSnapshot(await db.readAll());
    },

    async sync(){
      const local=await db.readAll();
      const localClasses=local.classes||{};
      const remoteRevisions=await transport.readRevisions();
      const remoteById=new Map(remoteRevisions.map(item=>[item.class_id,item]));
      let changed=false;

      // Evict classes no longer published or deleted.
      for(const localId of Object.keys(localClasses)){
        if(!remoteById.has(localId)){
          await db.updateClass(localId,()=>null);
          changed=true;
        }
      }

      // Download only classes whose teacher_revision changed or are not cached locally.
      for(const remote of remoteRevisions){
        const existing=localClasses[remote.class_id];
        if(existing&&existing.revision===remote.revision&&existing.active===remote.active&&existing.course){
          if((existing.member_count??0)!==(remote.member_count??0)||(existing.updated_at??null)!==(remote.updated_at??null)){
            await db.updateClass(remote.class_id,cur=>cur?{...cur,member_count:remote.member_count??0,updated_at:remote.updated_at??null}:cur);
            changed=true;
          }
          continue;
        }
        const downloaded=await transport.readClass(remote.class_id);
        if(!downloaded||downloaded.course.publication_state!=='published'){
          if(existing){
            await db.updateClass(remote.class_id,()=>null);
            changed=true;
          }
          continue;
        }
        await db.updateClass(remote.class_id,()=>({
          class_id:downloaded.class_id,
          revision:downloaded.revision,
          student_revision:downloaded.student_revision??remote.student_revision??0,
          active:downloaded.active,
          updated_at:remote.updated_at??null,
          member_count:remote.member_count??0,
          course:downloaded.course
        }));
        changed=true;
      }

      // Refresh indexed asset metadata for published teacher classes.
      let assets=Array.isArray(local.meta?.assets)?local.meta.assets:[];
      try{
        assets=await transport.readAssets();
        await db.updateMeta(meta=>({...meta,assets}));
      }catch(error){
        // Keep previously cached asset metadata if asset metadata lookup fails transiently.
        console.warn('Teacher asset metadata refresh deferred:',error.message);
      }

      const next=extractSnapshot(await db.readAll());
      return {...next,assets,changed,synced:true};
    },

    close(){
      db.close?.();
    }
  };
}
