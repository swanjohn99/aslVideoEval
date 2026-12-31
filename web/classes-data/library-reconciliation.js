import {reportActivity} from '../background-activity.js';
import {INSTRUCTIONAL_LIBRARY_TYPES} from '../../shared/classes-data/library-model.js';
import {hasClassEnded} from '../../shared/classes-data/class-projection.js';
import {createLibraryWorkspace,createLibraryTransport} from './library-workspace.js';
import {prepareLibrarySync} from './assignment-splits.js';
import {inWorker,readParticipation} from './preview-transport.js';

export function hasLibraryReferences(node){
  if(!node||typeof node!=='object')return false;
  if(node.annotations?.some(a=>a.responseLibraryId))return true;
  if(node.reuse_mode!=='copy'&&node.source?.mode!=='copy'&&(node.library_id||node.source_chain?.length))return true;
  return (node.units||node.items||[]).some(hasLibraryReferences);
}

async function readSavedType(accountId,type,manifest){
  const ws=createLibraryWorkspace({accountId,type,canWrite:()=>false});
  try{
    const entries=manifest.entries.filter(row=>row.library_type===type);
    return await ws.refresh({manifest:{...manifest,entries}});
  }finally{
    ws.close();
  }
}

async function readSavedLibraries(accountId,revision){
  const libraries=new Map();
  const manifest=await createLibraryTransport().manifest();
  if(manifest.library_revision<revision)throw Error('The Library is still synchronizing. Refresh to retry.');
  const types=manifest.entries.some(row=>row.library_type==='response')
    ?[...INSTRUCTIONAL_LIBRARY_TYPES,'response']:INSTRUCTIONAL_LIBRARY_TYPES;
  const batches=await Promise.all(types.map(type=>readSavedType(accountId,type,manifest)));
  for(const entries of batches){
    for(const entry of entries){
      libraries.set(entry.id,entry);
    }
  }
  return libraries;
}

const effectiveRevision=(meta,revision)=>Math.max(Number.isSafeInteger(meta?.library_revision)&&meta.library_revision>=0?meta.library_revision:-1,revision);

// Called only by the Classes editor-lock holder, using its existing class controller.
async function reconcileSingleClass(id,record,{targetRevision,deferred,warnings,meta,activity,accountId,controller,canWrite,libraries,participation,now}){
  const report=(status,message)=>globalThis.indexedDB&&reportActivity(accountId,{
    id:'library-sync:'+id,title:'Library updates · '+record.working.title,status,message});
  if(record.dirty||record.outbox){
    deferred[id]=targetRevision;
    warnings[id]=record.outbox?.proposed?'Waiting for the class save to finish.':'Save or discard class changes to apply Library updates.';
    await report('waiting',warnings[id]);
    return {retry:false,accessChanged:false,record};
  }
  let count=0;
  const outcome=await controller.editAndCommitClass(id,async current=>{
    if(!canWrite())throw Error('Classes editor lock was lost.');
    if(!current||current.dirty||current.outbox||current.serial!==record.serial){deferred[id]=targetRevision;return {course:current?.working||record.working,unchanged:true};}
    const started=new Set(Object.entries(activity[id]||{}).filter(([,v])=>v.students_started>0).map(([key])=>key));
    const input={course:current.working,librariesById:libraries,startedAssignmentIds:started,now};
    const mutation=typeof Worker==='function'?await inWorker({operation:'prepareLibrarySync',input}):
      await prepareLibrarySync(input,participation);
    if(!canWrite())throw Error('Classes editor lock was lost.');
    count=mutation.sync_ops.length;
    if(!mutation.unchanged)await report('processing','Saving class changes…');
    delete deferred[id];
    return mutation;
  },{cleanOnly:true}).catch(error=>{deferred[id]=targetRevision;return {error};});
  let retry=false,accessChanged=false;
  if(outcome.error){
    if(['SPLIT_CONFLICT','WORKSPACE_CHANGED','ASSIGNMENT_LOCKED'].includes(outcome.error.code))retry=true;
    deferred[id]=targetRevision;warnings[id]=outcome.error.message;
    await report(outcome.error.status>=500||outcome.error.status===409?'waiting':'error',outcome.error.message+' Refresh to retry.');
  }else if(outcome.status==='saved'||meta.library_deferred?.[id]!=null&&deferred[id]==null){
    if(count)accessChanged=true;
    await report('success',count?count+' assignment updates saved.':'Class is up to date.');
  }
  return {retry,accessChanged,record:outcome.record||record};
}

export async function reconcileLibraryChanges({revision,meta,records,activity={},accountId,controller,setMeta,canWrite=()=>true,loadLibraries=null,participation=readParticipation,now=Date.now()}){
  if(!Number.isSafeInteger(revision)||revision<0||!canWrite())return;
  const targetRevision=effectiveRevision(meta,revision);
  const deferred={...(meta.library_deferred||{})},warnings={};
  for(const id of Object.keys(deferred))if(!records[id])delete deferred[id];
  if(revision<=(meta.last_checked_library_revision??meta.library_revision??-1)&&!Object.keys(deferred).length)return;
  const eligible=record=>record.active!==0&&record.working&&!record.marked_for_deletion&&
    hasLibraryReferences(record.working)&&!hasClassEnded(record.working,now);
  if(!Object.values(records).some(eligible)){
    await setMeta({library_revision:targetRevision,library_deferred:{},library_warnings:{}});
    return;
  }
  let retry=false,accessChanged=false;
  const libraries=loadLibraries?await loadLibraries():await readSavedLibraries(accountId,targetRevision);
  for(const [id,record] of Object.entries(records)){
    if(!canWrite())throw Error('Classes editor lock was lost.');
    if(!eligible(record)){delete deferred[id];continue;}
    const res=await reconcileSingleClass(id,record,{targetRevision,deferred,warnings,meta,activity,accountId,controller,canWrite,libraries,participation,now});
    if(res.retry)retry=true;
    if(res.accessChanged)accessChanged=true;
    records[id]=res.record;
  }
  if(!canWrite())throw Error('Classes editor lock was lost.');
  await setMeta({library_revision:targetRevision,library_deferred:deferred,library_warnings:warnings});
  return {deferred,retry,accessChanged};
}
