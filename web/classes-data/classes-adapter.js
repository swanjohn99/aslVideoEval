import {definitionRevision} from '../../shared/classes-data/model.js';
import {validatePreferenceCommand} from '../../shared/classes-data/contracts.js';
import {namespaceKey, workspaceError, canDiscardOutbox} from './workspace-store.js';
import {createActiveAppSession} from '../active-app-session.js';
import {renderWorkspace, findEntity, applyCommand, organizerData, searchWorkspace} from './render-model.js';

const clone=structuredClone;
const codeOf=error=>error?.code||error?.error?.code;
const conflictOf=error=>{
  const source=error?.error||{...error,message:error?.message,...error?.details};
  return Object.fromEntries(['code','message','entity_ids','current_revision','retryable','generation_id','observed_head','comparison','descriptor'].filter(key=>source[key]!==undefined).map(key=>[key,clone(source[key])]));
};
const headOf=value=>value.head||value;
const isConflict=error=>['WORKSPACE_CHANGED','STATE_CHANGED'].includes(codeOf(error));
const inaccessible=error=>['FORBIDDEN','UNAUTHORIZED'].includes(codeOf(error))||[401,403].includes(error?.status);

// Transport is injected by the integration owner. prepareSave is the shared
// codec bridge; it returns {request:CommitRequest,chunks:[{descriptor,gzip}]}.
// Every network method uses the already-authenticated actor, never body IDs.
// readWorkspace(head) must decode a complete, pinned logical snapshot.
export function createClassesAdapter({
  namespace, store, transport, prepareSave,
  gate=createActiveAppSession({prefix:'clipresponse:classes-data:workspace:v1:'}),
  comparisonGeneration=null, dashboard={}, openTab=()=>{}, onChange=()=>{}, onError=()=>{},
  online=()=>globalThis.navigator?.onLine!==false
}){
  let closed=false, epoch=0, editable=false, comparison=null, observed=null, busy=Promise.resolve();
  let state=null, status='idle';
  const key=namespaceKey(namespace);
  const alive=token=>{if(closed||token!==epoch)throw workspaceError('STALE_SESSION','Workspace session ended.');};
  const serial=fn=>{
    const token=epoch;
    const task=busy.then(()=>{alive(token);return fn(token);});
    busy=task.catch(()=>{});
    return task;
  };
  const call=async(token,fn)=>{alive(token);const result=await fn();alive(token);return result;};
  const owns=()=>editable&&!comparisonGeneration&&gate.snapshot().active;
  const requireEdit=()=>{if(!owns())throw workspaceError('READ_ONLY','This Classes tab is read-only.');};
  const publish=(nextStatus, next=state)=>{
    state=next;status=nextStatus;
    const result=snapshot();onChange(result);return result;
  };
  function snapshot(){
    const source=comparisonGeneration?comparison:state?.working;
    return {status,editable:owns()&&!state?.outbox,readOnly:!owns(),dirty:!!state?.meta.dirty,
      pending:!!state?.outbox,canDiscard:owns()&&!!state?.working&&canDiscardOutbox(state.outbox),baseRevision:state?.server_base?.head?.revision??null,needs_freshness_check:!!state?.meta.needs_freshness_check,
      serverConfirmed:!!state?.outbox?.receipt,
      lastServerSave:clone(state?.meta?.last_server_save||null),
      conflict:clone(state?.outbox?.conflict||state?.meta?.review?.conflict||null),observed:clone(observed),
      dashboard:source?renderWorkspace(source,dashboard):null};
  }
  const report=error=>{if(!closed)onError(error);throw error;};
  async function currentHead(token){
    const head=headOf(await call(token,()=>transport.readManifest()));
    if(!Number.isSafeInteger(head.revision)||head.revision<0||!head.generation_id)throw workspaceError('INVALID_HEAD','Invalid workspace head.');
    observed=clone(head);return head;
  }
  async function fresh(token,{allowOffline=false}={}){
    try{
      if(owns()&&transport.strictRevision){
        state=await call(token,()=>store.hydrate());
        if(state.meta.dirty||state.outbox)return publish(state.outbox?.status||'dirty');
      }
      const head=await currentHead(token);
      if(!owns()){
        if(!state?.server_base||state.server_base.head.generation_id!==head.generation_id||state.meta.dirty){
          const remote=await call(token,()=>transport.readWorkspace(head));
          if(remote.teacher_id!==String(namespace.accountId)||remote.revision!==head.revision)throw workspaceError('INVALID_SNAPSHOT','Invalid snapshot.');
          state={working:remote,server_base:{head},meta:{dirty:false}};
        }
        return publish('read-only');
      }
      state=await call(token,()=>store.hydrate());
      if(state.meta.dirty||state.outbox)return publish(state.outbox?.status||'dirty');
      if(state.server_base?.head.generation_id!==head.generation_id){
        const remote=await call(token,()=>transport.readWorkspace(head));
        state=await call(token,()=>store.installClean(remote,head,state.meta.serial));
      }else if(state.meta.needs_freshness_check){
        state=await call(token,()=>store.verifyFresh(state.meta.serial));
      }
      return publish('clean');
    }catch(error){
      alive(token);
      if(inaccessible(error)){editable=false;gate.release();state=null;publish('access-denied');throw error;}
      if(allowOffline&&state?.working){onError(error);return publish('offline');}
      throw error;
    }
  }
  async function load(){
    return serial(async token=>{
      if(comparisonGeneration){
        const pinned=headOf(await call(token,()=>transport.readGeneration(comparisonGeneration)));
        if(pinned.generation_id!==comparisonGeneration)throw workspaceError('INVALID_GENERATION','Comparison generation changed.');
        comparison=await call(token,()=>transport.readWorkspace(pinned));
        if(comparison.teacher_id!==String(namespace.accountId)||comparison.revision!==pinned.revision)
          throw workspaceError('INVALID_SNAPSHOT','Invalid comparison snapshot.');
        observed=clone(pinned);return publish('comparison');
      }
      // release() fences any late Web Lock callback in the shared gate.
      const acquired=await gate.acquire(key);
      if(closed||epoch!==token){gate.release();alive(token);}
      editable=acquired;
      state=await call(token,()=>store.hydrate());
      // Secondary tabs must not display the editable tab's unsaved draft.
      if(!owns()&&state.server_base)state={working:state.server_base.snapshot,server_base:state.server_base,meta:{dirty:false}};
      if(!owns()&&!state.server_base)state=null;
      if(state?.working)publish(owns()?(state.outbox?.status||(state.meta.dirty?'dirty':'cached')):'read-only');
      if(owns()&&state?.outbox&&online())return recover(token);
      return fresh(token,{allowOffline:true});
    }).catch(report);
  }
  async function edit(command){
    return serial(async token=>{
      requireEdit();
      if(!state?.working)throw workspaceError('NOT_LOADED','Load Classes first.');
      if(state.outbox)throw workspaceError('SAVE_PENDING','Finish the pending save.');
      if(!state.meta.dirty&&state.meta.needs_freshness_check)await fresh(token,{allowOffline:true});
      requireEdit();
      if(command.target_id&&!findEntity(state.working,command.target_id))
        throw workspaceError('TARGET_DELETED','This item no longer exists in the saved workspace.');
      const action=applyCommand(state.working,command);
      for(const course of action.workspace.classes)for(const unit of course.units)for(const item of unit.items){
        if(item.type==='assignment')item.definition_revision=await definitionRevision(item);
      }
      alive(token);
      state=await call(token,()=>store.edit(()=>action.workspace,{command:clone(command),actions:action.actions},state.meta.serial));
      return publish('dirty');
    }).catch(report);
  }
  async function mark(token,box,next,extra={}){
    requireEdit();
    state=await call(token,()=>store.markOutbox(box.request.save_id,next,extra,state.meta.serial));
    return state.outbox;
  }
  async function finishReceipt(token,receipt){
    let box=state.outbox;
    if(receipt?.save_id!==box.request.save_id||receipt.request_hash!==box.request.request_hash||
      !Number.isSafeInteger(receipt.accepted_at)||receipt.accepted_at<0||
      !Number.isSafeInteger(receipt.committed_revision)||receipt.committed_revision<(box.request.reviewed_revision??box.request.base_revision)||
      typeof receipt.generation_id!=='string'||!receipt.generation_id)
      throw workspaceError('INVALID_RECEIPT','Receipt does not match frozen request.');
    const binary=box.request.protocol_version===2;
    if(binary&&(receipt.committed_revision!==box.request.base_revision+1||
      receipt.generation_id!==box.request.save_id))
      throw workspaceError('INVALID_RECEIPT','Binary receipt revision or generation does not match.');
    box=await mark(token,box,'acknowledgment-pending',{receipt});
    // Commit confirmation is independent of fetching the current browser snapshot.
    publish('acknowledgment-pending');
    try{
      if(binary){
        // The v2 server stores our exact frozen bytes. A matching receipt is
        // sufficient to install our locally retained snapshot without downloading it.
        const head={binary_v2:true,revision:receipt.committed_revision,generation_id:receipt.generation_id,
          manifest_root_id:receipt.generation_id,archive_catalog_revision:state.working.archive_catalog_revision,
          activity_epoch:0,policy_epoch:0};
        const latest={...state.working,revision:head.revision};
        requireEdit();
        state=await call(token,()=>store.acknowledge(receipt,latest,head,state.meta.serial));
        observed=clone(head);
        return publish('saved');
      }
      const head=await currentHead(token);
      if(head.revision<receipt.committed_revision)throw workspaceError('INVALID_HEAD','Head predates the receipt.');
      const latest=await call(token,()=>transport.readWorkspace(head));
      requireEdit();
      state=await call(token,()=>store.acknowledge(receipt,latest,head,state.meta.serial));
      return publish('saved');
    }catch(error){
      alive(token);
      if(inaccessible(error)){editable=false;gate.release();state=null;publish('access-denied');throw error;}
      onError(error);
      return publish('acknowledgment-pending');
    }
  }
  async function recover(token){
    requireEdit();
    let box=state.outbox;
    if(!box)return publish(state.meta.dirty?'dirty':'clean');
    if(box.receipt)return finishReceipt(token,box.receipt);
    if(box.status==='conflict')return publish('conflict');
    if(box.status==='rejected')return publish('rejected');
    if(!online())return publish('pending-offline');
    try{
      // Always look up the frozen ID before any possibly repeated mutation.
      const lookup=await call(token,()=>transport.readSave(box.request.save_id,box.request.protocol_version));
      const receipt=lookup?.receipt||(lookup?.committed_revision!==undefined?lookup:null);
      if(receipt)return finishReceipt(token,receipt);
      const staged=new Set(lookup?.staged_chunk_ids||[]);
      box=await mark(token,box,'sending');
      publish('sending');
      for(const chunk of box.chunks||[]){
        requireEdit();
        if(!staged.has(chunk.descriptor?.chunk_id??chunk.chunk_id))await call(token,()=>transport.stageChunk(box.request.save_id,clone(chunk)));
      }
      requireEdit();
      const accepted=await call(token,()=>transport.commit(clone(box.request)));
      return finishReceipt(token,accepted.receipt||accepted);
    }catch(error){
      alive(token);requireEdit();
      if(inaccessible(error)){editable=false;gate.release();state=null;publish('access-denied');throw error;}
      if(isConflict(error)){
        await mark(token,box,'conflict',{conflict:clone(conflictOf(error))});
        return publish('conflict');
      }
      if(['INVALID_DOCUMENT','INVALID_SCHEDULE','PROTECTED_DELETION','SAVE_ID_REUSED','CHUNK_TOO_LARGE'].includes(codeOf(error))){
        await mark(token,box,'rejected',{failure:{code:codeOf(error),message:error.message}});
        onError(error);return publish('rejected');
      }
      await mark(token,box,'unknown');onError(error);return publish('pending');
    }
  }
  async function save(){
    return serial(async token=>{
      requireEdit();
      if(state.meta.review&&!state.outbox)throw workspaceError('REVIEW_REQUIRED','Explicitly save against the reviewed revision.');
      if(!state.outbox&&state.meta.dirty){
        state=await call(token,()=>store.freezeSave(prepareSave));
      }
      return recover(token);
    }).catch(report);
  }
  async function openComparison(){
    return serial(async token=>{
      const conflict=state?.outbox?.conflict||state?.meta?.review?.conflict;
      const generation=conflict?.generation_id||conflict?.observed_head?.generation_id||conflict?.comparison?.generation_id||conflict?.descriptor?.generation_id;
      if(!generation)throw workspaceError('NO_COMPARISON','No immutable comparison generation supplied.');
      const pinned=headOf(await call(token,()=>transport.readGeneration(generation)));
      if(pinned.generation_id!==generation||pinned.revision!==conflict.current_revision)
        throw workspaceError('INVALID_GENERATION','Comparison revision does not match.');
      openTab('/classes2?comparison='+encodeURIComponent(generation),{noopener:true});
      return {generation_id:generation,revision:pinned.revision};
    }).catch(report);
  }
  async function beginReview(reviewedRevision){
    return serial(async token=>{
      requireEdit();
      if(transport.strictRevision)throw workspaceError('REVIEW_REQUIRED','Discard and reload the current workspace before saving.');
      const box=state.outbox;
      if(!box||box.status!=='conflict'||box.conflict.current_revision!==reviewedRevision)
        throw workspaceError('REVIEW_REQUIRED','Review the observed revision.');
      state=await call(token,()=>store.rejectForReview(box.request.save_id,reviewedRevision,state.meta.serial));
      return publish('reviewing');
    }).catch(report);
  }
  async function saveAnyway(reviewedRevision){
    return serial(async token=>{
      requireEdit();
      if(transport.strictRevision)throw workspaceError('REVIEW_REQUIRED','Discard and reload the current workspace before saving.');
      if(state.outbox?.status==='conflict'){
        state=await call(token,()=>store.rejectForReview(state.outbox.request.save_id,reviewedRevision,state.meta.serial));
      }
      if(state.meta.review?.revision!==reviewedRevision)throw workspaceError('REVIEW_REQUIRED','Review the observed revision.');
      state=await call(token,()=>store.freezeSave(prepareSave,{reviewed_revision:reviewedRevision}));
      return recover(token);
    }).catch(report);
  }
  async function correctRejected(){
    return serial(async token=>{
      requireEdit();
      state=await call(token,()=>store.releaseRejected(state.outbox?.request.save_id,state.meta.serial));
      return publish('dirty');
    }).catch(report);
  }
  async function setOrganizerPreferences(view,value){
    return serial(async token=>{
      requireEdit();
      const data=organizerData(snapshot().dashboard?.classes_teaching||[],value,view);
      state=await call(token,()=>store.setOrganizerPreferences(view,data.selection,state.meta.serial));
      return clone(data.selection);
    }).catch(report);
  }
  async function studentPreferences(command){
    return serial(async token=>{
      requireEdit();
      validatePreferenceCommand(command);
      return call(token,()=>transport.writeStudentPreferences(clone(command)));
    }).catch(report);
  }
  async function readArchive(classId){
    return serial(async token=>{
      const head=comparisonGeneration?observed:state?.server_base?.head;
      if(!head)throw workspaceError('NOT_LOADED','Workspace has not loaded.');
      const key=JSON.stringify([head.generation_id,classId]);
      if(state?.archive_cache?.[key])return clone(state.archive_cache[key]);
      const result=await call(token,()=>transport.readArchive(head,classId));
      if(result.id!==classId)throw workspaceError('INVALID_SNAPSHOT','Archive identity changed.');
      if(owns())state=await call(token,()=>store.cacheArchive(key,result,state.meta.serial));
      return clone(result);
    }).catch(report);
  }
  async function refresh(){
    return serial(async token=>{
      if(comparisonGeneration)return snapshot(); // immutable comparison
      if(owns()&&state?.outbox&&state.outbox.status!=='conflict'&&state.outbox.status!=='rejected'){
        if(online())return recover(token);
      }
      return fresh(token,{allowOffline:true});
    }).catch(report);
  }
  async function discardAndReload(){
    return serial(async token=>{
      requireEdit();
      state=await call(token,()=>store.hydrate());
      if(!canDiscardOutbox(state.outbox))throw workspaceError('SAVE_PENDING','Resolve the pending save before discarding changes.');
      if(!online())throw workspaceError('OFFLINE','Connect to the server before discarding changes.');
      const expectedSerial=state.meta.serial;
      const head=await currentHead(token);
      const remote=await call(token,()=>transport.readWorkspace(head));
      requireEdit();
      state=await call(token,()=>store.discardAndInstall(remote,head,expectedSerial));
      return publish('clean');
    }).catch(report);
  }
  function close(){
    closed=true;epoch++;editable=false;gate.release();store.close();state=null;comparison=null;observed=null;
  }
  return {load,edit,save,refresh,discardAndReload,openComparison,beginReview,saveAnyway,correctRejected,readArchive,studentPreferences,setOrganizerPreferences,close,snapshot,
    search:(query,periods)=>searchWorkspace(snapshot().dashboard?.classes_teaching||[],query,periods),
    organizer:(view='teaching')=>organizerData(snapshot().dashboard?.classes_teaching||[],state?.meta?.organizer_preferences?.[view],view),
    async execute(command){await edit(command);return save();}
  };
}
