// Local-first per-class IndexedDB store and sync client for Teacher Studio (class_blobs).
// Queries teacher classes (including drafts) and downloads teacher_data blobs
// so quiz answer keys (correct_choice) and teacher fields are available client-side,
// and routes Studio instructional content saves through the shared class-blob controller
// (Edit -> IndexedDB -> Outbox -> D1 -> Acknowledge) with two-way tab sync.
import {createClassStore,createIndexedClassStorage,teacherClassNamespace,workspaceError} from './workspace-store.js';
import {createClassBlobController} from './class-blob-controller.js';
import {readTeacherRevisionScope} from './teacher-revision-sync.js';
import {MAX_PART_SIZE,readBounded} from '../../shared/classes-data/workspace-binary-limits.js';
import {definitionRevision} from '../../shared/classes-data/model.js';
import {RELEASE_ID} from '../release-id.js';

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
    async readRevisions({active}={}){
      const suffix=active===1?'?active=1':active===0?'?active=0':'';
      const res=await fetchImpl(API_PREFIX+'/teacher/classes/revisions'+suffix,{credentials:'same-origin',cache:'no-store'});
      if(!res.ok){
        const body=await res.json().catch(()=>({}));
        throw Object.assign(Error(body?.error?.message||'Teacher class revision check failed'),body?.error||{},{status:res.status});
      }
      const data=await res.json();
      if(!Array.isArray(data?.classes))throw Error('Invalid teacher class revision response');
      const list=data.classes.map(item=>{
        if(typeof item?.class_id!=='string'||!validRevision(item.revision))throw Error('Invalid teacher class revision entry');
        return {
          class_id:item.class_id,
          active:item.active===0?0:1,
          revision:item.revision,
          student_revision:validRevision(item.student_revision)?item.student_revision:0,
          updated_at:item.updated_at??null,
          member_count:validRevision(item.member_count)?item.member_count:0,
          ...(item.activity&&typeof item.activity==='object'?{activity:item.activity}:{})
        };
      });
      if(validRevision(data.library_revision))list.library_revision=data.library_revision;
      if(validRevision(data.assets_revision))list.assets_revision=data.assets_revision;
      if(validRevision(data.inactive_classes_revision))list.inactive_classes_revision=data.inactive_classes_revision;
      return list;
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
          ...(assetBytes?{'X-Student-Assets-Byte-Length':String(assetBytes.byteLength)}:{}),
          ...(req.student_asset_signature?{'X-Student-Assets-Signature':req.student_asset_signature}:{})
        },
        body:new Blob(parts)
      });
      if(!res.ok){
        const body=await res.json().catch(()=>({}));
        throw Object.assign(Error(body?.error?.message||'Could not save class changes'),body?.error||{},{status:res.status});
      }
      return res.json();
    },
    async readAssets({knownRevision=null}={}){
      const suffix=validRevision(knownRevision)?'?known_revision='+knownRevision:'';
      const res=await fetchImpl(API_PREFIX+'/teacher/assets'+suffix,{credentials:'same-origin',cache:'no-store'});
      if(!res.ok){
        const body=await res.json().catch(()=>({}));
        throw Object.assign(Error(body?.error?.message||'Teacher asset metadata failed'),body?.error||{},{status:res.status});
      }
      const data=await res.json();
      return {
        assets_revision:validRevision(data?.assets_revision)?data.assets_revision:null,
        unchanged:Boolean(data?.unchanged),
        assets:Array.isArray(data?.assets)?data.assets:[]
      };
    },
    async readActivity({activeOnly=false}={}){
      const suffix=activeOnly?'?active=1':'';
      const res=await fetchImpl(API_PREFIX+'/teacher/activity'+suffix,{credentials:'same-origin',cache:'no-store'});
      if(!res.ok){
        const body=await res.json().catch(()=>({}));
        throw Object.assign(Error(body?.error?.message||'Teacher assignment activity failed'),body?.error||{},{status:res.status});
      }
      const data=await res.json();
      return data?.classes&&typeof data.classes==='object'?data.classes:{};
    }
  };
}

export function createTeacherStudioStore({
  accountId,
  origin=globalThis.location?.origin||'http://localhost',
  namespace,
  storage,
  transport=createTeacherBlobTransport(),
  encode,
  releaseId=RELEASE_ID,
  online=()=>globalThis.navigator?.onLine!==false,
  onChange=null
}){
  const resolvedNamespace=namespace||teacherClassNamespace({accountId,origin});
  const classStore=createClassStore(resolvedNamespace,{
    storage:storage||createIndexedClassStorage(resolvedNamespace,globalThis.indexedDB)
  });
  const encodeCourse=encode||transport.encode||encodeTeacherClassInWorker;
  const prepareSave=async record=>{
    const base_revision=record.revision;
    const save_id=crypto.randomUUID();
    if(record.marked_for_deletion){
      return {class_id:record.class_id,base_revision,save_id,action:'delete'};
    }
    const {teacher_bytes,student_bytes,active,student_asset_ids,student_asset_signature}=await encodeCourse(record.working,Date.now());
    return {
      class_id:record.class_id,
      base_revision,
      save_id,
      action:'save',
      active,
      teacher_bytes,
      student_bytes,
      student_asset_ids:student_asset_ids||[],student_asset_signature
    };
  };

  const controller=createClassBlobController({
    namespace:resolvedNamespace,
    classStore,
    transport,
    prepareSave,
    releaseId,
    online,
    onUpdate:detail=>{
      if(typeof onChange==='function')onChange(detail);
    }
  });

  let activityByClass={};

  function normalizeAssetResponse(raw){
    if(Array.isArray(raw))return {ok:true,unchanged:false,assets:raw,assets_revision:null};
    if(raw&&typeof raw==='object'&&(raw.unchanged===true||Array.isArray(raw.assets))){
      return {
        ok:true,
        unchanged:Boolean(raw.unchanged),
        assets:Array.isArray(raw.assets)?raw.assets:[],
        assets_revision:validRevision(raw.assets_revision)?raw.assets_revision:null
      };
    }
    throw Error('Invalid teacher asset metadata response');
  }

  function recordCourse(record){
    if(!record||record.marked_for_deletion)return null;
    if(record.saved)return record.working||record.saved;
    return record.course||null;
  }

  function extractSnapshot(raw){
    const courses=[];
    const memberCounts=new Map();
    for(const record of Object.values(raw.classes||{})){
      const course=recordCourse(record);
      if(course){
        courses.push(course);
        memberCounts.set(course.id,Number(record.member_count||0));
      }
    }
    const assets=Array.isArray(raw.meta?.assets)?raw.meta.assets:[];
    if(raw.meta?.activity_by_class&&typeof raw.meta.activity_by_class==='object'){
      activityByClass=structuredClone(raw.meta.activity_by_class);
    }
    const lastSyncedAt=Number.isFinite(raw.meta?.last_synced_at)?Number(raw.meta.last_synced_at):0;
    return {courses,assets,memberCounts,activityByClass:structuredClone(activityByClass),lastSyncedAt};
  }

  return {
    namespace:resolvedNamespace,

    subscribe(listener){
      return controller.subscribe(listener);
    },

    async hydrate(){
      return extractSnapshot(await classStore.hydrate());
    },

    async readOperationalMetadata(){
      return (await classStore.hydrate()).meta?.operational_metadata??null;
    },

    async cacheOperationalMetadata(value){
      await classStore.setSyncMeta({operational_metadata:value});
    },

    async flushPending(options={}){
      return controller.flushPending(options);
    },

    async sync({activeOnly=false,forceAssets=false}={}){
      // Flush any previously queued outbox saves before pulling remote updates.
      if(online()&&transport.commitClass){
        const beforeSync=await classStore.hydrate();
        const pendingOutboxIds=Object.keys(beforeSync.classes||{}).filter(id=>{
          const rec=beforeSync.classes[id];
          return rec?.outbox?.status==='pending';
        });
        if(pendingOutboxIds.length){
          await controller.flushPending({classIds:pendingOutboxIds});
        }
      }

      const fetchAssets=knownRevision=>Promise.resolve()
        .then(()=>transport.readAssets(validRevision(knownRevision)?{knownRevision}:undefined))
        .then(normalizeAssetResponse)
        .catch(error=>{
          console.warn('Teacher asset metadata refresh deferred:',error.message);
          return {ok:false,unchanged:false,assets:null,assets_revision:null};
        });

      const local=await classStore.hydrate();
      const localClasses=local.classes||{};
      const cachedAssetsRev=validRevision(local.meta?.assets_revision)?local.meta.assets_revision:null;
      const hasCachedAssets=Array.isArray(local.meta?.assets)&&(cachedAssetsRev!==null||typeof local.meta?.assets_revision_key==='string');
      const cachedInactiveRev=validRevision(local.meta?.inactive_classes_revision)?local.meta.inactive_classes_revision:null;
      activityByClass=structuredClone(local.meta?.activity_by_class||{});
      let assetsPromise=(forceAssets||!hasCachedAssets)?fetchAssets(null):null;
      const {revisions:remoteRevisions,preserveInactive:preservedInactiveOnly}=await readTeacherRevisionScope(
        transport,{activeOnly,cachedInactiveRevision:cachedInactiveRev});
      const remoteAssetsRev=validRevision(remoteRevisions?.assets_revision)?remoteRevisions.assets_revision:null;
      const remoteInactiveRev=validRevision(remoteRevisions?.inactive_classes_revision)?remoteRevisions.inactive_classes_revision:null;
      const hasInlineActivity=remoteRevisions.length===0||remoteRevisions.every(item=>item.activity&&typeof item.activity==='object');
      let activityUpdated=false;
      if(hasInlineActivity){
        const nextActivity={};
        if(preservedInactiveOnly){
          for(const [cid,rec] of Object.entries(localClasses)){
            if(rec?.active===0&&activityByClass[cid])nextActivity[cid]=activityByClass[cid];
          }
        }
        for(const item of remoteRevisions){
          if(item.activity&&Object.keys(item.activity).length){
            nextActivity[item.class_id]=item.activity;
          }
        }
        activityByClass=nextActivity;
        activityUpdated=true;
      }else if(typeof transport.readActivity==='function'){
        try{
          const classes=await transport.readActivity(preservedInactiveOnly?{activeOnly:true}:undefined);
          if(classes&&typeof classes==='object'){
            if(preservedInactiveOnly){
              const nextActivity={};
              for(const [cid,rec] of Object.entries(localClasses)){
                if(rec?.active===0&&activityByClass[cid])nextActivity[cid]=activityByClass[cid];
              }
              for(const [cid,map] of Object.entries(classes)){
                nextActivity[cid]=map;
              }
              activityByClass=nextActivity;
            }else{
              activityByClass=classes;
            }
            activityUpdated=true;
          }
        }catch(error){
          console.warn('Teacher assignment activity refresh deferred:',error.message);
        }
      }

      const assetsRevisionKey=remoteRevisions
        .map(item=>`${item.class_id}:${item.revision}:${item.active}`)
        .sort()
        .join('|');
      const assetsChangedByServerRev=remoteAssetsRev!==null
        ?(cachedAssetsRev===null||remoteAssetsRev!==cachedAssetsRev)
        :(!hasCachedAssets||local.meta?.assets_revision_key!==assetsRevisionKey);
      if(!assetsPromise&&assetsChangedByServerRev){
        assetsPromise=fetchAssets(hasCachedAssets?cachedAssetsRev:null);
      }

      const remoteById=new Map(remoteRevisions.map(item=>[item.class_id,item]));
      let changed=false;

      // Evict only clean classes deleted remotely; preserve unsaved drafts/outboxes and
      // (when activeOnly matched cached inactive_classes_revision) cached inactive classes.
      for(const [localId,existing] of Object.entries(localClasses)){
        if(preservedInactiveOnly&&existing?.active===0)continue;
        if(!remoteById.has(localId)&&!existing?.dirty&&!existing?.outbox){
          await classStore.removeCleanClass(localId,existing?.serial);
          changed=true;
        }
      }

      // Download only clean classes whose teacher_revision changed or are not cached locally.
      const toDownload=[];
      for(const remote of remoteRevisions){
        const existing=localClasses[remote.class_id];
        if(existing&&(existing.dirty||existing.outbox)){
          if((existing.member_count??0)!==(remote.member_count??0)||(existing.updated_at??null)!==(remote.updated_at??null)){
            await classStore.updateClassMeta(remote.class_id,{
              member_count:remote.member_count??0,
              updated_at:remote.updated_at??null
            });
            changed=true;
          }
          continue;
        }
        const existingCourse=recordCourse(existing);
        if(existing&&existing.revision===remote.revision&&existing.active===remote.active&&existingCourse){
          if((existing.member_count??0)!==(remote.member_count??0)||(existing.updated_at??null)!==(remote.updated_at??null)){
            await classStore.updateClassMeta(remote.class_id,{
              member_count:remote.member_count??0,
              updated_at:remote.updated_at??null
            });
            changed=true;
          }
          continue;
        }
        toDownload.push({remote,existing});
      }

      if(toDownload.length){
        const concurrency=Math.min(4,toDownload.length);
        let cursor=0;
        const worker=async()=>{
          while(cursor<toDownload.length){
            const {remote,existing}=toDownload[cursor++];
            const downloaded=await transport.readClass(remote.class_id);
            if(!downloaded){
              if(existing&&!existing.dirty&&!existing.outbox){
                await classStore.removeCleanClass(remote.class_id,existing.serial);
                changed=true;
              }
              continue;
            }
            await classStore.installCleanClass(remote.class_id,downloaded.course,{
              revision:downloaded.revision,
              student_revision:downloaded.student_revision??remote.student_revision??0,
              active:downloaded.active,
              updated_at:remote.updated_at??null,
              member_count:remote.member_count??0
            },existing?.serial);
            changed=true;
          }
        };
        await Promise.all(Array.from({length:concurrency},worker));
      }

      if(assetsPromise){
        const assetResult=await assetsPromise;
        if(assetResult?.ok&&!assetResult.unchanged&&Array.isArray(assetResult.assets)){
          // Commit the response and its revision together. Never acknowledge a
          // failed fetch or write, including the legacy revision-key fallback.
          try{
            await classStore.setAssets(assetResult.assets,{
              revision:assetResult.assets_revision??undefined,
              ...(!preservedInactiveOnly?{revisionKey:assetsRevisionKey}:{})
            });
          }catch(error){console.warn('Teacher asset metadata save deferred:',error.message);}
        }
      }

      const syncedAt=Date.now();
      try{
        await classStore.setSyncMeta?.({
          ...(remoteInactiveRev!==null&&activityUpdated?{inactive_classes_revision:remoteInactiveRev}:{}),
          ...(activityUpdated?{activity_by_class:activityByClass}:{}),
          last_synced_at:syncedAt
        });
      }catch(error){console.warn('Teacher sync metadata save deferred:',error.message);}

      controller.notifySync?.({syncedAt,origin:'teacher-studio'});

      const next=extractSnapshot(await classStore.hydrate());
      return {...next,assets:next.assets,lastSyncedAt:syncedAt,changed,synced:true};
    },

    async saveItemContent(classId,itemId,patch={},now=Date.now()){
      if(!transport.commitClass){
        throw workspaceError('UNSUPPORTED','Saving class changes is unavailable in this environment.');
      }
      if(patch.title!==undefined||patch.publication_state!==undefined){
        throw workspaceError('READ_ONLY','Edit item titles and publication state in Classes.');
      }
      const outcome=await controller.editAndCommitClass(classId,async record=>{
        const baseCourse=recordCourse(record);
        if(patch.appendComment!==undefined&&record?.dirty){
          throw workspaceError('SAVE_PENDING','Save or discard pending Classes edits before publishing the video comment.');
        }
        if(!baseCourse){
          throw workspaceError('NOT_FOUND','Class is not loaded locally. Refresh and try again.');
        }
        if(baseCourse.ends_at!==null&&baseCourse.ends_at!==undefined&&now>=Number(baseCourse.ends_at)){
          throw workspaceError('READ_ONLY','Ended classes are read-only and cannot be edited.');
        }
        const updatedCourse=structuredClone(baseCourse);
        let updatedItem=null;
        for(const unit of updatedCourse.units||[]){
          for(const item of unit.items||[]){
            if(item.id!==itemId)continue;
            const linked=node=>node?.reuse_mode==='copy'||node?.source?.mode==='copy'?false:Boolean(node?.library_id||node?.reuse_mode==='link'||node?.source?.mode==='link');
            const isLinkedLibrary=linked(item)||linked(unit)||linked(updatedCourse);
            if(isLinkedLibrary&&(patch.description!==undefined||patch.asset_id!==undefined||patch.comments!==undefined||patch.appendComment!==undefined)){
              throw workspaceError('READ_ONLY','Linked library items cannot be edited from a class in Studio; edit the original in the Library.');
            }
            if(patch.description!==undefined){
              item.description=patch.description;
            }
            if(patch.asset_id!==undefined){
              if(item.asset_id&&item.asset_id!==(patch.asset_id||null))item.video_replaced_at=now;
              item.asset_id=patch.asset_id||null;
            }
            if(patch.comments!==undefined){
              if(!Array.isArray(patch.comments))throw workspaceError('INVALID_REQUEST','Study comments must be an array.');
              item.comments=structuredClone(patch.comments);
            }
            if(patch.appendComment!==undefined){
              const comment=patch.appendComment;
              if(!comment?.id)throw workspaceError('INVALID_REQUEST','Comment ID is required.');
              const current=Array.isArray(item.comments)?item.comments:[];
              if(current.some(c=>c.id===comment.id))return {course:baseCourse,result:{item},unchanged:true};
              item.comments=[...current,structuredClone(comment)];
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
          throw workspaceError('NOT_FOUND','Lesson or assignment not found in this class.');
        }
        return {course:updatedCourse,result:{item:updatedItem}};
      },{autosave:true});

      const savedRecord=outcome.record;
      const savedCourse=recordCourse(savedRecord);
      return {
        course:savedCourse,
        item:outcome.result.item,
        revision:savedRecord?.revision??0,
        student_revision:savedRecord?.student_revision??0,
        status:outcome.status,
        offline:Boolean(outcome.offline)
      };
    },

    async matchesSyncRevisions({classes:remoteClasses,assets_revision:remoteAssetsRev,inactive_classes_revision:remoteInactiveRev,activeOnly=false}={}){
      if(!Array.isArray(remoteClasses))return false;
      const local=await classStore.hydrate();
      const localClasses=local.classes||{};
      if(Object.values(localClasses).some(rec=>rec?.outbox?.status==='pending'))return false;
      const cachedAssetsRev=validRevision(local.meta?.assets_revision)?local.meta.assets_revision:null;
      const hasCachedAssets=Array.isArray(local.meta?.assets)&&(cachedAssetsRev!==null||typeof local.meta?.assets_revision_key==='string');
      if(!hasCachedAssets)return false;
      if(validRevision(remoteAssetsRev)&&cachedAssetsRev!==remoteAssetsRev)return false;
      const cachedInactiveRev=validRevision(local.meta?.inactive_classes_revision)?local.meta.inactive_classes_revision:null;
      const preservedInactiveOnly=Boolean(activeOnly&&cachedInactiveRev!==null&&validRevision(remoteInactiveRev)&&cachedInactiveRev===remoteInactiveRev);
      if(activeOnly&&!preservedInactiveOnly)return false;

      const remoteById=new Map(remoteClasses.map(item=>[item.class_id,item]));
      for(const [localId,existing] of Object.entries(localClasses)){
        if(preservedInactiveOnly&&existing?.active===0)continue;
        if(existing?.marked_for_deletion)continue;
        if(!remoteById.has(localId)&&!existing?.dirty&&!existing?.outbox)return false;
      }

      const localActivity=local.meta?.activity_by_class||{};
      for(const remote of remoteClasses){
        if(typeof remote?.class_id!=='string'||!validRevision(remote.revision))return false;
        const existing=localClasses[remote.class_id];
        if(existing&&(existing.dirty||existing.outbox)){
          if((existing.member_count??0)!==(remote.member_count??0)||(existing.updated_at??null)!==(remote.updated_at??null))return false;
        }else{
          const existingCourse=recordCourse(existing);
          const active=remote.active===0?0:1;
          if(!existing||existing.revision!==remote.revision||existing.active!==active||!existingCourse)return false;
          if((existing.member_count??0)!==(remote.member_count??0)||(existing.updated_at??null)!==(remote.updated_at??null))return false;
        }
        const remoteAct=remote.activity&&Object.keys(remote.activity).length?remote.activity:null;
        const cachedAct=localActivity[remote.class_id]&&Object.keys(localActivity[remote.class_id]).length?localActivity[remote.class_id]:null;
        if(JSON.stringify(remoteAct)!==JSON.stringify(cachedAct))return false;
      }
      return true;
    },

    close(){
      controller.close();
      classStore.close?.();
    }
  };
}
