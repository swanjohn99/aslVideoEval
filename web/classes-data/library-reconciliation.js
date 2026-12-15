import {reportActivity} from '../background-activity.js';
import {LIBRARY_TYPES} from '../../shared/classes-data/library-model.js';
import {hasClassEnded} from '../../shared/classes-data/class-projection.js';
import {createLibraryWorkspace,createLibraryTransport} from './library-workspace.js';
import {prepareLibrarySync} from './assignment-splits.js';
import {inWorker,readParticipation} from './preview-transport.js';

export function hasLibraryReferences(node){
  if(!node||typeof node!=='object')return false;
  if(node.reuse_mode!=='copy'&&node.source?.mode!=='copy'&&(node.library_id||node.source_chain?.length))return true;
  return (node.units||node.items||[]).some(hasLibraryReferences);
}

// Called only by the Classes editor-lock holder, using its existing class controller.
export async function reconcileLibraryChanges({revision,meta,records,activity={},accountId,controller,setMeta,canWrite=()=>true,loadLibraries,participation=readParticipation,now=Date.now()}){
  if(!Number.isSafeInteger(revision)||revision<0||!canWrite())return;
  const deferred={...(meta.library_deferred||{})},warnings={};
  for(const id of Object.keys(deferred))if(!records[id])delete deferred[id];
  if(revision<=(meta.last_checked_library_revision??meta.library_revision??-1)&&!Object.keys(deferred).length)return;
  const eligible=record=>record.active!==0&&record.working&&!record.marked_for_deletion&&
    hasLibraryReferences(record.working)&&!hasClassEnded(record.working,now);
  if(!Object.values(records).some(eligible)){
    await setMeta({library_revision:revision,library_deferred:{},library_warnings:{}});
    return;
  }
  let retry=false,accessChanged=false;
  let libraries;
  if(loadLibraries)libraries=await loadLibraries();
  else{
    libraries=new Map();
    const transport=createLibraryTransport();
    const manifest=await transport.manifest();
    if(manifest.library_revision<revision)throw Error('The Library is still synchronizing. Refresh to retry.');
    for(const type of LIBRARY_TYPES){
      const ws=createLibraryWorkspace({accountId,type,canWrite});
      try{
        const entries=await ws.refresh({flush:false,manifest:{...manifest,entries:manifest.entries.filter(e=>e.library_type===type)}});
        const accepted=new Map(entries.map(e=>[e.id,e]));
        for(const rec of await ws.records()){
          // A Library draft is never propagated before server acknowledgment.
          if(rec.outbox){
            try{
              const remote=await transport.read(rec.id);
              const entry=await inWorker({operation:'decodeLibraryEntry',bytes:remote.bytes});
              libraries.set(rec.id,{...entry,revision:remote.revision});
            }catch(e){
              if(e.status!==404||manifest.entries.some(row=>row.entry_id===rec.id))throw e;
            }
          }else if(!rec.deleted){
            const entry=accepted.get(rec.id);
            if(!entry||entry.revision!==rec.revision)throw Error('Library changed during refresh. Retry.');
            libraries.set(rec.id,entry);
          }
        }
      }finally{ws.close();}
    }
  }
  for(const [id,record] of Object.entries(records)){
    if(!canWrite())throw Error('Classes editor lock was lost.');
    if(!eligible(record)){delete deferred[id];continue;}
    const report=(status,message)=>globalThis.indexedDB&&reportActivity(accountId,{
      id:'library-sync:'+id,title:'Library updates · '+record.working.title,status,message});
    if(record.dirty||record.outbox){
      deferred[id]=revision;
      warnings[id]=record.outbox?.proposed?'Waiting for the class save to finish.':'Save or discard class changes to apply Library updates.';
      await report('waiting',warnings[id]);
      continue;
    }
    let count=0;
    const outcome=await controller.editAndCommitClass(id,async current=>{
      if(!canWrite())throw Error('Classes editor lock was lost.');
      if(!current||current.dirty||current.outbox||current.serial!==record.serial){deferred[id]=revision;return {course:current?.working||record.working,unchanged:true};}
      const started=new Set(Object.entries(activity[id]||{}).filter(([,v])=>v.students_started>0).map(([key])=>key));
      const input={course:current.working,librariesById:libraries,startedAssignmentIds:started,now};
      const mutation=typeof Worker==='function'?await inWorker({operation:'prepareLibrarySync',input}):
        await prepareLibrarySync(input,participation);
      if(!canWrite())throw Error('Classes editor lock was lost.');
      count=mutation.sync_ops.length;
      if(!mutation.unchanged)await report('processing','Saving class changes…');
      delete deferred[id];
      return mutation;
    },{cleanOnly:true}).catch(error=>{deferred[id]=revision;return {error};});
    if(outcome.error){
      if(['SPLIT_CONFLICT','WORKSPACE_CHANGED','ASSIGNMENT_LOCKED'].includes(outcome.error.code))retry=true;
      deferred[id]=revision;warnings[id]=outcome.error.message;
      await report(outcome.error.status>=500||outcome.error.status===409?'waiting':'error',outcome.error.message+' Refresh to retry.');
    }else if(outcome.status==='saved'||meta.library_deferred?.[id]!=null&&deferred[id]==null){
      if(count)accessChanged=true;
      await report('success',count?count+' assignment updates saved.':'Class is up to date.');
    }
    if(outcome.record)records[id]=outcome.record;
  }
  if(!canWrite())throw Error('Classes editor lock was lost.');
  await setMeta({library_revision:revision,library_deferred:deferred,library_warnings:warnings});
  return {deferred,retry,accessChanged};
}
