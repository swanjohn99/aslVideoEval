import {LIBRARY_TYPES,reconcileClassAgainstLibraries} from '../../shared/classes-data/library-model.js';
import {hasClassEnded} from '../../shared/classes-data/class-projection.js';
import {createLibraryWorkspace,createLibraryTransport} from './library-workspace.js';
import {inWorker} from './preview-transport.js';

export function hasLibraryReferences(node){
  if(!node||typeof node!=='object')return false;
  if(node.reuse_mode!=='copy'&&node.source?.mode!=='copy'&&(node.library_id||node.source_chain?.length))return true;
  return (node.units||node.items||[]).some(hasLibraryReferences);
}

// Called only by the Classes editor-lock holder, using its existing class controller.
export async function reconcileLibraryChanges({revision,meta,records,activity={},accountId,controller,setMeta,canWrite=()=>true,loadLibraries,now=Date.now()}){
  if(!Number.isSafeInteger(revision)||revision<0||!canWrite())return;
  const deferred={...(meta.library_deferred||{})},warnings={};
  for(const id of Object.keys(deferred))if(!records[id])delete deferred[id];
  if(revision<=(meta.library_revision??-1)&&!Object.keys(deferred).length)return;
  let libraries;
  if(loadLibraries)libraries=await loadLibraries();
  else{
    libraries=new Map();
    const transport=createLibraryTransport();
    const manifest=await transport.manifest();
    for(const type of LIBRARY_TYPES){
      const ws=createLibraryWorkspace({accountId,type,canWrite});
      try{
        await ws.refresh({flush:false,manifest:{...manifest,entries:manifest.entries.filter(e=>e.library_type===type)}});
        for(const rec of await ws.records()){
          // A Library draft is never propagated before server acknowledgment.
          if(rec.outbox){
            try{
              const remote=await transport.read(rec.id);
              const entry=await inWorker({operation:'decodeLibraryEntry',bytes:remote.bytes});
              libraries.set(rec.id,{...entry,revision:remote.revision});
            }catch(e){if(e.status!==404)throw e;}
          }else if(!rec.deleted)libraries.set(rec.id,await ws.get(rec.id));
        }
      }finally{ws.close();}
    }
  }
  for(const [id,record] of Object.entries(records)){
    if(!canWrite())throw Error('Classes editor lock was lost.');
    if(record.active===0||!record.working||record.marked_for_deletion||!hasLibraryReferences(record.working)||hasClassEnded(record.working,now)){delete deferred[id];continue;}
    if(record.dirty||record.outbox){deferred[id]=revision;continue;}
    const outcome=await controller.editAndCommitClass(id,async current=>{
      if(!canWrite())throw Error('Classes editor lock was lost.');
      if(!current||current.dirty||current.outbox||current.serial!==record.serial){deferred[id]=revision;return {course:current?.working||record.working,unchanged:true};}
      const started=new Set(Object.entries(activity[id]||{}).filter(([,v])=>v.students_started>0).map(([key])=>key));
      const result=await reconcileClassAgainstLibraries({course:current.working,librariesById:libraries,startedAssignmentIds:started,now});
      if(result.blocked){deferred[id]=revision;throw Object.assign(Error('SCHEDULE_CONFLICT: '+result.warnings.join(' ')),{code:'SCHEDULE_CONFLICT'});}
      delete deferred[id];
      return {course:result.course,unchanged:!result.changed};
    }).catch(error=>{deferred[id]=revision;return {error};});
    if(outcome.error){deferred[id]=revision;warnings[id]=outcome.error.message;}
    if(outcome.record)records[id]=outcome.record;
  }
  if(!canWrite())throw Error('Classes editor lock was lost.');
  await setMeta({library_revision:revision,library_deferred:deferred,library_warnings:warnings});
  return {deferred};
}
