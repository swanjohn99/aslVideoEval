// Local-first per-class IndexedDB store and sync client for Teacher Studio (class_blobs).
// Queries teacher classes (including drafts) and downloads teacher_data blobs
// so quiz answer keys (correct_choice) and teacher fields are available client-side,
// and supports saving in-place lesson/assignment edits directly from Studio.
import {createIndexedClassStorage} from './workspace-store.js';
import {MAX_PART_SIZE,readBounded} from '../../shared/classes-data/workspace-binary-limits.js';
import {definitionRevision} from '../../shared/classes-data/model.js';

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

function encodeTeacherClassInWorker(course,now=Date.now()){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./workspace-compression-worker.js',import.meta.url),{type:'module'});
    const finish=(fn,value)=>{worker.terminate();fn(value);};
    worker.onmessage=({data})=>data.error
      ?finish(reject,Object.assign(Error(data.error.message),{code:data.error.code}))
      :finish(resolve,data.result);
    worker.onerror=()=>finish(reject,Error('Teacher class compression worker failed'));
    worker.onmessageerror=()=>finish(reject,Error('Invalid compression worker response'));
    try{worker.postMessage({operation:'encodeClass',course,now});}
    catch(error){finish(reject,error);}
  });
}

export function createTeacherBlobTransport({
  fetchImpl=globalThis.fetch,
  decode=decodeTeacherClassInWorker,
  encode=encodeTeacherClassInWorker
}={}){
  return {
    encode,
    async readRevisions(){
      const res=await fetchImpl(API_PREFIX+'/teacher/classes/revisions',{credentials:'same-origin',cache:'no-store'});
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
    async commitClass(req){
      const path=API_PREFIX+'/teacher/classes/'+encodeURIComponent(req.class_id);
      const studentLen=req.student_bytes?req.student_bytes.byteLength:0;
      const assetIds=Array.isArray(req.student_asset_ids)&&req.student_asset_ids.length?req.student_asset_ids:null;
      const assetBytes=assetIds?new TextEncoder().encode(JSON.stringify(assetIds)):null;
      const parts=[req.teacher_bytes];
      if(studentLen)parts.push(req.student_bytes);
      if(assetBytes)parts.push(assetBytes);
      const res=await fetchImpl(path,{
        method:'POST',
        credentials:'same-origin',
        cache:'no-store',
        headers:{
          'Content-Type':'application/octet-stream',
          'X-Base-Revision':String(req.base_revision),
          'X-Save-Id':req.save_id,
          'X-Class-Active':String(req.active===0?0:1),
          'X-Teacher-Byte-Length':String(req.teacher_bytes.byteLength),
          'X-Student-Byte-Length':String(studentLen),
          ...(assetBytes?{'X-Student-Assets-Byte-Length':String(assetBytes.byteLength)}:{})
        },
        body:new Blob(parts)
      });
      if(!res.ok){
        const body=await res.json().catch(()=>({}));
        throw Object.assign(Error(body?.error?.message||'Could not save class changes'),body?.error||{},{status:res.status});
      }
      return res.json();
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
  transport=createTeacherBlobTransport(),
  encode
}){
  const db=storage||createIndexedClassStorage(
    {environment:'teacher-studio',origin,accountId:String(accountId),fixture:'class-blobs',schema:1}
  );
  const encodeCourse=encode||transport.encode||encodeTeacherClassInWorker;

  function extractSnapshot(raw){
    const courses=[];
    const memberCounts=new Map();
    for(const record of Object.values(raw.classes||{})){
      if(record?.course){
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

      // Evict classes deleted remotely.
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

    async saveItemContent(classId,itemId,patch={},now=Date.now()){
      if(!transport.commitClass){
        throw Object.assign(Error('Saving class changes is unavailable in this environment.'),{code:'UNSUPPORTED'});
      }
      const local=await db.readAll();
      const record=local.classes?.[classId];
      if(!record?.course){
        throw Object.assign(Error('Class is not loaded locally. Refresh and try again.'),{code:'NOT_FOUND'});
      }
      if(record.course.ends_at!==null&&record.course.ends_at!==undefined&&now>=Number(record.course.ends_at)){
        throw Object.assign(Error('Ended classes are read-only and cannot be edited.'),{code:'READ_ONLY'});
      }

      const updatedCourse=structuredClone(record.course);
      let updatedItem=null;
      for(const unit of updatedCourse.units||[]){
        for(const item of unit.items||[]){
          if(item.id!==itemId)continue;
          const linkMode=item.source?.mode||item.reuse_mode||null;
          const isLinkedLibrary=linkMode==='link'||(linkMode!=='copy'&&Boolean(item.library_id));
          if(isLinkedLibrary&&(patch.title!==undefined||patch.description!==undefined||patch.asset_id!==undefined)){
            throw Object.assign(Error('Linked library items cannot be edited from a class in Studio; edit the original in the Library.'),{code:'READ_ONLY'});
          }
          if(patch.title!==undefined){
            const title=String(patch.title||'').trim();
            if(!title)throw Object.assign(Error('Title is required.'),{code:'INVALID_REQUEST'});
            item.title=title;
          }
          if(patch.description!==undefined){
            item.description=patch.description;
          }
          if(patch.asset_id!==undefined){
            item.asset_id=patch.asset_id||null;
          }
          if(patch.publication_state==='draft'||patch.publication_state==='published'){
            item.publication_state=patch.publication_state;
            // Per business-rules.md: publishing initializes starts_at only if unset.
            if(patch.publication_state==='published'&&(item.starts_at===null||item.starts_at===undefined)){
              item.starts_at=now;
            }
          }
          if(item.type==='assignment'){
            item.definition_revision=await definitionRevision(item);
          }
          updatedItem=item;
          break;
        }
        if(updatedItem)break;
      }
      if(!updatedItem){
        throw Object.assign(Error('Lesson or assignment not found in this class.'),{code:'NOT_FOUND'});
      }

      const encoded=await encodeCourse(updatedCourse,now);
      const receipt=await transport.commitClass({
        class_id:classId,
        base_revision:record.revision,
        save_id:crypto.randomUUID(),
        action:'save',
        active:encoded.active,
        teacher_bytes:encoded.teacher_bytes,
        student_bytes:encoded.student_bytes,
        student_asset_ids:encoded.student_asset_ids||[]
      });
      const nextRevision=validRevision(receipt?.revision)?receipt.revision:record.revision+1;
      const nextStudentRev=validRevision(receipt?.student_revision)?receipt.student_revision:(record.student_revision??0);
      const savedCourse={...updatedCourse,revision:nextRevision};
      await db.updateClass(classId,cur=>({
        ...(cur||record),
        class_id:classId,
        revision:nextRevision,
        student_revision:nextStudentRev,
        active:encoded.active,
        updated_at:now,
        course:savedCourse
      }));
      return {course:savedCourse,item:updatedItem,revision:nextRevision,student_revision:nextStudentRev};
    },

    close(){
      db.close?.();
    }
  };
}
