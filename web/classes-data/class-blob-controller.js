// Shared local-first class-blob write controller used by both Classes and Teacher Studio.
// Enforces one pipeline for all class_blobs mutations:
//   Edit -> IndexedDB (working + dirty) -> Prepare outbox (freezeClassSave) -> Sync to D1 -> Acknowledge in IndexedDB
// Uses per-class Web Locks (with an in-process fallback) and a shared BroadcastChannel so
// Classes and Studio tabs stay strictly serialized and synchronized in both directions.
import {definitionRevision} from '../../shared/classes-data/model.js';
import {
  classSyncChannelName,
  namespaceKey,
  workspaceError
} from './workspace-store.js';
import {RELEASE_ID} from '../release-id.js';

const localClassLocks=new Map();

export function withClassLock(namespace,classId,fn){
  const lockName='clipresponse:class-blob:'+namespaceKey(namespace)+':'+String(classId);
  const runLocal=()=>{
    const prev=localClassLocks.get(lockName)||Promise.resolve();
    const next=prev.catch(()=>{}).then(fn);
    const cleanup=next.then(()=>{
      if(localClassLocks.get(lockName)===cleanup)localClassLocks.delete(lockName);
    },()=>{
      if(localClassLocks.get(lockName)===cleanup)localClassLocks.delete(lockName);
    });
    localClassLocks.set(lockName,cleanup);
    return next;
  };
  if(typeof globalThis.navigator?.locks?.request==='function'){
    return globalThis.navigator.locks.request(lockName,()=>runLocal());
  }
  return runLocal();
}

function normalizeCommitReceipt(receipt,request){
  const validRev=value=>Number.isSafeInteger(value)&&value>=0;
  const revision=validRev(receipt?.revision)
    ?receipt.revision
    :validRev(receipt?.committed_revision)
      ?receipt.committed_revision
      :request.base_revision+1;
  return {
    ...(receipt||{}),
    save_id:receipt?.save_id||request.save_id,
    revision,
    active:receipt?.active===0||receipt?.active===1
      ?receipt.active
      :(request.active===0?0:1),
    student_revision:validRev(receipt?.student_revision)?receipt.student_revision:undefined
  };
}

export function createClassBlobController({
  namespace,
  classStore,
  transport,
  prepareSave,
  releaseId=RELEASE_ID,
  online=()=>globalThis.navigator?.onLine!==false,
  onUpdate=()=>{},
  onError=()=>{}
}){
  const activeReleaseId=typeof releaseId==='string'&&releaseId?releaseId:null;
  const isStaleOutbox=outbox=>Boolean(activeReleaseId&&outbox&&outbox.release_id!==activeReleaseId);
  const listeners=new Set();
  if(typeof onUpdate==='function')listeners.add(onUpdate);
  let closed=false;
  let syncChannel=null;

  const emitUpdate=detail=>{
    if(closed)return;
    for(const listener of listeners){
      try{listener(detail);}catch{}
    }
  };

  try{
    if(typeof globalThis.BroadcastChannel==='function'){
      syncChannel=new globalThis.BroadcastChannel(classSyncChannelName(namespace));
      syncChannel.unref?.();
      syncChannel.onmessage=event=>{
        if(closed)return;
        if(event?.data?.type==='class-updated'){
          emitUpdate({
            type:'class-updated',
            classId:event.data.classId||null,
            reason:event.data.reason||'remote',
            source:'broadcast'
          });
        }else if(event?.data?.type==='sync-completed'){
          emitUpdate({
            type:'sync-completed',
            classId:null,
            reason:'sync-completed',
            syncedAt:Number(event.data.syncedAt||0),
            origin:event.data.origin||null,
            source:'broadcast'
          });
        }
      };
    }
  }catch{syncChannel=null;}

  const notify=(classId,reason='updated')=>{
    try{syncChannel?.postMessage({type:'class-updated',classId,reason});}catch{}
  };

  const notifySync=(detail={})=>{
    try{
      syncChannel?.postMessage({
        type:'sync-completed',
        syncedAt:Number(detail.syncedAt||Date.now()),
        origin:detail.origin||null
      });
    }catch{}
  };

  async function readRecord(classId){
    if(typeof classStore.readClass==='function')return classStore.readClass(classId);
    const data=await classStore.hydrate();
    return data.classes?.[classId]||null;
  }

  async function commitClassUnlocked(classId,{onSending,beforeCommit,afterCommit}={}){
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    let rec=await readRecord(classId);
    if(!rec)return {status:'clean',record:null};
    const rehashAll=isStaleOutbox(rec.outbox);
    if(rehashAll&&typeof classStore.discardOutbox==='function'){
      rec=await classStore.discardOutbox(classId,rec.serial);
    }
    if(rec.outbox&&['conflict','rejected'].includes(rec.outbox.status)){
      return {status:rec.outbox.status,record:rec};
    }
    if(!rec.dirty&&!rec.outbox)return {status:'clean',record:rec};
    if(!online())return {status:'pending-offline',record:rec};
    if(!transport?.commitClass){
      throw workspaceError('UNSUPPORTED','Saving class changes is unavailable in this environment.');
    }
    if(!prepareSave){
      throw workspaceError('UNSUPPORTED','Preparing class changes is unavailable in this environment.');
    }

    if(!rec.outbox){
      const prepareWithCurrentCode=async current=>{
        if(current.working&&!current.marked_for_deletion){
          for(const u of current.working.units||[]){
            for(const item of u.items||[]){
              if(item.type==='assignment'&&(rehashAll||!item.definition_revision)){
                item.definition_revision=await definitionRevision(item);
              }
            }
          }
        }
        return prepareSave(current);
      };
      rec=await classStore.freezeClassSave(classId,prepareWithCurrentCode,{releaseId:activeReleaseId});
      if(!rec)return {status:'clean',record:null};
    }
    const box=rec.outbox;
    if(!box)return {status:'clean',record:rec};

    onSending?.(classId,rec);
    beforeCommit?.(classId,rec);
    try{
      const rawReceipt=await transport.commitClass(box.request);
      afterCommit?.(classId,rec);
      const receipt=normalizeCommitReceipt(rawReceipt,box.request);
      const updated=await classStore.acknowledgeClassSave(classId,receipt,rec.serial);
      notify(classId,'saved');
      return {status:'saved',record:updated,receipt};
    }catch(error){
      if(box.proposed&&error.status>=400&&error.status<500){
        const restored=await classStore.discardOutbox(classId,rec.serial);
        return {status:'deferred',record:restored,error};
      }
      const nextStatus=error.code==='WORKSPACE_CHANGED'
        ?'conflict'
        :[400,413,415,422].includes(error.status)
          ?'rejected'
          :'pending';
      let marked=rec;
      try{
        marked=await classStore.markClassOutbox(
          classId,
          box.request.save_id,
          nextStatus,
          {code:error.code,message:error.message},
          rec.serial
        );
      }catch{}
      notify(classId,nextStatus);
      onError?.(error);
      return {status:nextStatus,record:marked,error};
    }
  }

  return {
    withClassLock:(classId,fn)=>withClassLock(namespace,classId,fn),

    subscribe(listener){
      if(typeof listener!=='function')return ()=>{};
      listeners.add(listener);
      return ()=>listeners.delete(listener);
    },

    notify,
    notifySync,

    commitClass(classId,options={}){
      return withClassLock(namespace,classId,()=>commitClassUnlocked(classId,options));
    },

    editAndCommitClass(classId,mutator,{autosave=true,cleanOnly=false}={}){
      return withClassLock(namespace,classId,async()=>{
        if(closed)throw workspaceError('CLOSED','Workspace closed.');
        let rec=await readRecord(classId);
        if(cleanOnly&&(rec?.dirty||rec?.outbox))throw workspaceError('LOCAL_CHANGED','Save or discard class changes before applying Library updates.');
        if(rec?.outbox){
          if(rec.outbox.status==='pending'&&online()&&transport?.commitClass&&prepareSave){
            const flushed=await commitClassUnlocked(classId);
            rec=flushed.record;
          }
          if(rec?.outbox){
            if(rec.outbox.status==='conflict'){
              throw workspaceError('WORKSPACE_CHANGED',rec.outbox.failure?.message||'This class changed elsewhere. Refresh before editing.');
            }
            throw workspaceError('SAVE_PENDING','Finish or discard the pending save for this class.');
          }
        }
        const mutation=await mutator(rec);
        if(!mutation||!mutation.course){
          throw workspaceError('INVALID_EDIT','Invalid class update.');
        }
        if(mutation.unchanged)return {status:'clean',record:rec,result:mutation.result};
        if(mutation.sync_ops){
          const request=await prepareSave({...rec,working:mutation.course});
          if(mutation.sync_ops.length)request.sync_ops=mutation.sync_ops;
          await classStore.freezeLibrarySync(classId,mutation.course,request,rec.serial,activeReleaseId);
          return commitClassUnlocked(classId);
        }
        const edited=await classStore.editClass(classId,mutation.course,rec?.serial);
        notify(classId,'edited');
        if(!autosave){
          return {status:'dirty',record:edited,result:mutation.result};
        }
        const committed=await commitClassUnlocked(classId);
        if(committed.status==='saved'){
          return {
            status:'saved',
            record:committed.record,
            receipt:committed.receipt,
            result:mutation.result
          };
        }
        if(committed.status==='pending-offline'||committed.status==='pending'){
          return {
            status:committed.status,
            record:committed.record,
            result:mutation.result,
            offline:true
          };
        }
        throw committed.error||workspaceError(
          committed.status==='conflict'?'WORKSPACE_CHANGED':'SAVE_REJECTED',
          'Could not save class changes.'
        );
      });
    },

    async flushPending({classIds}={}){
      if(closed||!online()||!transport?.commitClass||!prepareSave)return [];
      let targetIds;
      if(Array.isArray(classIds)){
        targetIds=classIds;
      }else{
        const local=await classStore.hydrate();
        targetIds=Object.keys(local.classes||{}).filter(id=>{
          const rec=local.classes[id];
          return rec&&(rec.dirty||rec.outbox)&&!['conflict','rejected'].includes(rec.outbox?.status);
        });
      }
      const outcomes=[];
      for(const classId of targetIds){
        if(closed)break;
        outcomes.push({classId,...(await withClassLock(namespace,classId,()=>commitClassUnlocked(classId)))});
      }
      return outcomes;
    },

    close(){
      closed=true;
      listeners.clear();
      try{syncChannel?.close();}catch{}
      syncChannel=null;
    }
  };
}
