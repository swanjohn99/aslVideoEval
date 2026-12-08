import {definitionRevision} from '../../shared/classes-data/model.js';
import {filterTeacherStudioClasses,isInactiveClass} from '../../shared/classes-data/class-projection.js';
import {createClassStore,createMemoryClassStorage,namespaceKey,classSyncChannelName,workspaceError} from './workspace-store.js';
import {createActiveAppSession} from '../active-app-session.js';
import {renderWorkspace,applyCommand,organizerData,searchWorkspace} from './render-model.js';
import {RELEASE_ID} from '../release-id.js';

export function createClassesAdapter({
  namespace,
  store,
  transport,
  prepareSave,
  autosave=true,
  releaseId=RELEASE_ID,
  gate=createActiveAppSession({prefix:'clipresponse:classes2:'}),
  dashboard={},
  onChange=()=>{},
  onError=()=>{},
  online=()=>globalThis.navigator?.onLine!==false,
  now=()=>Date.now()
}){
  const classStore=store||createClassStore(namespace,{
    ...(globalThis.indexedDB?{}:{storage:createMemoryClassStorage()})
  });
  let records={},meta={organizer_preferences:{}},hydrated=false,editable=false,closed=false,status='idle',queue=Promise.resolve();
  const sendingClasses=new Set();
  const memberCounts=new Map();
  const reprocessAfterRelease=new Set();
  const activeReleaseId=typeof releaseId==='string'&&releaseId?releaseId:null;
  const isStaleOutbox=outbox=>Boolean(activeReleaseId&&outbox&&outbox.release_id!==activeReleaseId);
  let syncChannel=null;
  try{
    if(typeof globalThis.BroadcastChannel==='function'){
      syncChannel=new globalThis.BroadcastChannel(classSyncChannelName(namespace));
      syncChannel.unref?.();
      syncChannel.onmessage=event=>{
        if(closed||!hydrated)return;
        if(event?.data?.type==='class-updated'){
          void serial(async()=>{
            await hydrateLocal();
            publish();
          }).catch(()=>{});
        }
      };
    }
  }catch{syncChannel=null;}
  const notifyClassUpdated=classId=>{
    try{syncChannel?.postMessage({type:'class-updated',classId});}catch{}
  };

  const owns=()=>!closed&&editable&&gate.snapshot().active;
  const requireEdit=()=>{if(!owns())throw workspaceError('READ_ONLY','This tab is read-only.');};
  const serial=fn=>{
    const task=queue.then(()=>{if(closed)throw workspaceError('CLOSED','Workspace closed.');return fn();});
    queue=task.catch(()=>{});
    return task.catch(e=>{if(!closed)onError(e);throw e;});
  };

  function visibleClasses(useSavedOnly=false){
    const active=[],inactive=[];
    for(const rec of Object.values(records)){
      if(useSavedOnly){
        if(!rec.saved)continue;
        if(rec.active===0||isInactiveClass(rec.saved,now()))inactive.push(rec.saved);
        else active.push(rec.saved);
      }else{
        if(rec.marked_for_deletion||!rec.working)continue;
        if(rec.active===0||isInactiveClass(rec.working,now()))inactive.push(rec.working);
        else active.push(rec.working);
      }
    }
    return {active,inactive};
  }

  function buildClassStates(){
    const states={};
    for(const [id,rec] of Object.entries(records)){
      const box=rec.outbox;
      const sending=sendingClasses.has(id);
      const conflict=box?.status==='conflict'?box.failure:null;
      const rejected=box?.status==='rejected'?box.failure:null;
      const pending=Boolean(box&&!conflict&&!rejected);
      const classStatus=sending?'sending':conflict?'conflict':rejected?'rejected':pending?(online()?'pending':'pending-offline'):rec.dirty?(online()?'dirty':'pending-offline'):'clean';
      const canDiscard=owns()&&(rec.dirty||Boolean(box))&&(!box||['conflict','rejected'].includes(box.status));
      states[id]={
        class_id:id,
        status:classStatus,
        dirty:Boolean(rec.dirty),
        pending,
        sending,
        marked_for_deletion:Boolean(rec.marked_for_deletion),
        conflict,
        rejected,
        canDiscard,
        revision:rec.revision,
        active:rec.active,
        memberCount:memberCounts.get(id)??0,
        lastServerSave:rec.last_server_save||null
      };
    }
    return states;
  }

  function snapshot(){
    const classStates=buildClassStates();
    const stateList=Object.values(classStates);
    const dirtyCount=stateList.filter(s=>s.dirty||s.pending).length;
    const conflictList=stateList.filter(s=>s.conflict);
    const rejectedList=stateList.filter(s=>s.rejected);
    const pendingList=stateList.filter(s=>s.pending||s.sending);
    const saveableCount=stateList.filter(s=>(s.dirty||s.pending)&&!s.conflict&&!s.rejected).length;
    const canDiscard=owns()&&stateList.some(s=>s.canDiscard);
    let lastServerSave=null;
    for(const s of stateList){
      if(s.lastServerSave&&(!lastServerSave||s.lastServerSave.accepted_at>lastServerSave.accepted_at)){
        lastServerSave=s.lastServerSave;
      }
    }
    const useSavedOnly=!owns();
    const {active,inactive}=visibleClasses(useSavedOnly);
    const rendered=hydrated?renderWorkspace(
      {schema_version:1,teacher_id:String(namespace.accountId),revision:0,classes:active},
      dashboard,
      {schema_version:1,teacher_id:String(namespace.accountId),revision:0,classes:inactive},
      now()
    ):null;
    const savedAll=Object.values(records).map(r=>r.saved).filter(Boolean);
    return {
      status,
      editable:owns(),
      readOnly:!owns(),
      dirty:dirtyCount>0,
      dirtyCount,
      saveableCount,
      pending:pendingList.length>0,
      sending:sendingClasses.size>0,
      canDiscard,
      lastServerSave,
      conflict:conflictList[0]?.conflict||null,
      conflictCount:conflictList.length,
      rejectedCount:rejectedList.length,
      classStates,
      dashboard:rendered,
      studioClasses:filterTeacherStudioClasses(savedAll)
    };
  }

  function deriveOverallStatus(fallback='clean'){
    if(!owns())return 'read-only';
    if(sendingClasses.size>0)return 'sending';
    const list=Object.values(records);
    if(list.some(r=>r.outbox?.status==='conflict'))return 'conflict';
    if(list.some(r=>r.outbox?.status==='rejected'))return 'rejected';
    if(list.some(r=>r.outbox&&!['conflict','rejected'].includes(r.outbox.status)))return online()?'pending':'pending-offline';
    if(list.some(r=>r.dirty))return online()?'dirty':'pending-offline';
    return fallback;
  }

  function publish(next){
    status=next??deriveOverallStatus();
    const result=snapshot();
    if(!closed)onChange(result);
    return result;
  }

  async function hydrateLocal(){
    const data=await classStore.hydrate();
    meta=data.meta||{organizer_preferences:{}};
    if(owns()){
      records=data.classes||{};
      for(const [id,rec] of Object.entries(records)){
        if(isStaleOutbox(rec.outbox)&&typeof classStore.discardOutbox==='function'){
          const wasPending=!['conflict','rejected'].includes(rec.outbox.status);
          records[id]=await classStore.discardOutbox(id,rec.serial);
          if(wasPending)reprocessAfterRelease.add(id);
        }
      }
    }else{
      const readOnlyRecords={};
      for(const [id,rec] of Object.entries(data.classes||{})){
        if(rec.saved){
          readOnlyRecords[id]={...rec,working:rec.saved,dirty:false,marked_for_deletion:false,outbox:null};
        }
      }
      records=readOnlyRecords;
    }
    hydrated=true;
  }

  function findClassIdForTarget(targetId){
    if(!targetId)return null;
    if(records[targetId])return targetId;
    for(const [id,rec] of Object.entries(records)){
      const c=rec.working;
      if(!c)continue;
      if(c.id===targetId)return id;
      for(const u of c.units||[]){
        if(u.id===targetId)return id;
        for(const item of u.items||[])if(item.id===targetId)return id;
      }
    }
    return null;
  }

  async function commitClassInternal(classId){
    requireEdit();
    let rec=records[classId];
    if(!rec)return 'clean';
    if(isStaleOutbox(rec.outbox)&&typeof classStore.discardOutbox==='function'){
      rec=await classStore.discardOutbox(classId,rec.serial);
      records[classId]=rec;
    }
    if(rec.outbox&&['conflict','rejected'].includes(rec.outbox.status))return rec.outbox.status;
    if(!rec.dirty&&!rec.outbox)return 'clean';
    if(!online())return 'pending-offline';

    if(!rec.outbox){
      const prepareWithCurrentCode=async current=>{
        if(current.working&&!current.marked_for_deletion){
          for(const u of current.working.units||[]){
            for(const item of u.items||[]){
              if(item.type==='assignment')item.definition_revision=await definitionRevision(item);
            }
          }
        }
        return prepareSave(current);
      };
      rec=await classStore.freezeClassSave(classId,prepareWithCurrentCode,{releaseId:activeReleaseId});
      if(!rec)return 'clean';
      records[classId]=rec;
    }
    const box=rec.outbox;
    if(!box)return 'clean';

    sendingClasses.add(classId);
    publish('sending');
    try{
      const receipt=await transport.commitClass(box.request);
      requireEdit();
      const updated=await classStore.acknowledgeClassSave(classId,receipt,rec.serial);
      if(updated===null)delete records[classId];
      else records[classId]=updated;
      reprocessAfterRelease.delete(classId);
      sendingClasses.delete(classId);
      notifyClassUpdated(classId);
      return 'saved';
    }catch(e){
      sendingClasses.delete(classId);
      requireEdit();
      const nextStatus=e.code==='WORKSPACE_CHANGED'?'conflict':[400,413,415,422].includes(e.status)?'rejected':'pending';
      records[classId]=await classStore.markClassOutbox(classId,box.request.save_id,nextStatus,{code:e.code,message:e.message},rec.serial);
      onError(e);
      return nextStatus;
    }
  }

  async function saveInternal(targetClassId){
    requireEdit();
    const ids=targetClassId
      ?[targetClassId]
      :Object.keys(records).filter(id=>{
        const r=records[id];
        return (r.dirty||r.outbox)&&!['conflict','rejected'].includes(r.outbox?.status);
      });
    if(!ids.length)return publish(deriveOverallStatus('clean'));
    if(!online())return publish('pending-offline');
    let anySaved=false;
    for(const id of ids){
      const outcome=await commitClassInternal(id);
      if(outcome==='saved')anySaved=true;
    }
    return publish(deriveOverallStatus(anySaved?'saved':'clean'));
  }

  async function fresh({beforeFresh}={}){
    if(owns())await hydrateLocal();
    if(!online()){
      return publish(hydrated?(owns()?deriveOverallStatus('offline'):'read-only'):'offline');
    }
    if(beforeFresh){
      const proceed=await beforeFresh();
      if(proceed===false||closed)return snapshot();
    }
    try{
      const remoteList=await transport.readRevisions();
      if(closed)throw workspaceError('CLOSED','Workspace closed.');
      const remoteIds=new Set(remoteList.map(r=>r.class_id));

      // Remove clean local classes that were deleted on the server.
      for(const [id,rec] of Object.entries(records)){
        if(!remoteIds.has(id)&&!rec.dirty&&!rec.outbox){
          if(owns())await classStore.removeCleanClass(id,rec.serial);
          delete records[id];
          memberCounts.delete(id);
        }
      }

      // Download only clean classes whose revision changed (or new remote classes).
      // Dirty / outbox classes are preserved untouched.
      for(const item of remoteList){
        if(Number.isSafeInteger(item.member_count)&&item.member_count>=0){
          memberCounts.set(item.class_id,item.member_count);
        }
        const local=records[item.class_id];
        if(local&&(local.dirty||local.outbox))continue;
        if(!local||local.revision!==item.revision||local.active!==item.active){
          const fetched=await transport.readClass(item.class_id);
          if(closed)throw workspaceError('CLOSED','Workspace closed.');
          if(!fetched)continue;
          if(owns()){
            records[item.class_id]=await classStore.installCleanClass(item.class_id,fetched.course,{
              revision:fetched.revision,
              active:fetched.active,
              student_revision:fetched.student_revision
            },local?.serial);
          }else{
            records[item.class_id]={
              class_id:item.class_id,
              working:fetched.course,
              saved:fetched.course,
              revision:fetched.revision,
              active:fetched.active,
              student_revision:fetched.student_revision,
              dirty:false,
              marked_for_deletion:false,
              outbox:null,
              last_server_save:null,
              serial:0
            };
          }
        }
      }

      // If any clean class became inactive by clock progression while stored as active=1,
      // flip it to active=0 cleanly on save if online and editable.
      if(owns()&&autosave){
        for(const [id,rec] of Object.entries(records)){
          if(!rec.dirty&&!rec.outbox&&rec.active===1&&rec.working&&isInactiveClass(rec.working,now())){
            records[id]=await classStore.editClass(id,rec.working,rec.serial);
            await commitClassInternal(id);
          }
        }
        if(reprocessAfterRelease.size){
          const ids=[...reprocessAfterRelease];
          reprocessAfterRelease.clear();
          for(const id of ids){
            if(records[id]?.dirty&&!records[id]?.outbox){
              await commitClassInternal(id);
            }
          }
        }
      }

      return publish(deriveOverallStatus('clean'));
    }catch(e){
      if(hydrated&&!closed){onError(e);return publish(owns()?deriveOverallStatus('offline'):'read-only');}
      throw e;
    }
  }

  async function load(options={}){return serial(async()=>{
    editable=await gate.acquire(namespaceKey(namespace));
    if(closed){gate.release();return;}
    await hydrateLocal();
    publish(owns()?deriveOverallStatus('cached'):'read-only');
    return fresh(options);
  });}

  async function edit(command){return serial(async()=>{
    requireEdit();
    if(!hydrated)throw workspaceError('INVALID_STATE','Workspace is not loaded.');

    const {active,inactive}=visibleClasses(false);
    const isClassCreate=command.type==='create'&&command.kind==='class';
    const isClassCopy=command.type==='copy';
    const targetClassId=isClassCreate?null:findClassIdForTarget(command.target_id);
    const isClassDelete=command.type==='delete'&&targetClassId&&command.target_id===targetClassId;

    if(!isClassCreate&&!isClassCopy&&targetClassId){
      const targetRec=records[targetClassId];
      if(targetRec?.outbox)throw workspaceError('SAVE_PENDING','Finish or discard the pending save for this class.');
    }

    if(isClassDelete){
      const targetRec=records[targetClassId];
      const next=await classStore.markClassForDeletion(targetClassId,targetRec.serial);
      if(next===null){
        delete records[targetClassId];
        return publish(deriveOverallStatus('clean'));
      }
      records[targetClassId]=next;
      publish(deriveOverallStatus('dirty'));
      if(autosave&&online()){
        await commitClassInternal(targetClassId);
        return publish(deriveOverallStatus('saved'));
      }
      return snapshot();
    }

    const existingIds=new Set(Object.keys(records));
    const currentWorkspace={schema_version:1,teacher_id:String(namespace.accountId),revision:0,classes:active};
    const {workspace:nextWorkspace}=applyCommand(currentWorkspace,command,{now,inactiveClasses:inactive});

    let affectedClass=null;
    if(isClassCreate||isClassCopy){
      affectedClass=nextWorkspace.classes.find(c=>!existingIds.has(c.id));
    }else if(targetClassId){
      affectedClass=nextWorkspace.classes.find(c=>c.id===targetClassId);
    }
    if(!affectedClass)throw workspaceError('INVALID_EDIT','Could not determine modified class.');

    for(const u of affectedClass.units||[]){
      for(const item of u.items||[]){
        if(item.type==='assignment')item.definition_revision=await definitionRevision(item);
      }
    }

    requireEdit();
    const prevRec=records[affectedClass.id];
    records[affectedClass.id]=await classStore.editClass(affectedClass.id,affectedClass,prevRec?.serial);
    publish(deriveOverallStatus('dirty'));

    if(autosave&&online()){
      await commitClassInternal(affectedClass.id);
      return publish(deriveOverallStatus('saved'));
    }
    return snapshot();
  });}

  async function save(classId){return serial(()=>saveInternal(classId));}

  async function discardAndReload(classId){return serial(async()=>{
    requireEdit();
    const ids=classId
      ?[classId]
      :Object.keys(records).filter(id=>records[id].dirty||records[id].outbox);
    if(!ids.length)return fresh();

    for(const id of ids){
      const rec=records[id];
      if(!rec)continue;
      if(rec.outbox&&!['conflict','rejected'].includes(rec.outbox.status)){
        throw workspaceError('SAVE_PENDING','Retry the unconfirmed save first.');
      }
      if(!rec.saved&&rec.revision===0){
        // Unsaved new class: remove locally without server call.
        await classStore.discardAndInstallClass(id,null,{},rec.serial);
        delete records[id];
        continue;
      }
      // Download latest from server FIRST; failure leaves local draft intact.
      const fetched=await transport.readClass(id);
      requireEdit();
      if(!fetched){
        await classStore.discardAndInstallClass(id,null,{},rec.serial);
        delete records[id];
      }else{
        records[id]=await classStore.discardAndInstallClass(id,fetched.course,{
          revision:fetched.revision,
          active:fetched.active,
          student_revision:fetched.student_revision
        },rec.serial);
      }
    }
    return publish(deriveOverallStatus('clean'));
  });}

  async function correctRejected(classId){return serial(async()=>{
    requireEdit();
    const ids=classId
      ?[classId]
      :Object.keys(records).filter(id=>records[id].outbox?.status==='rejected');
    for(const id of ids){
      const rec=records[id];
      if(rec?.outbox?.status==='rejected'){
        records[id]=await classStore.releaseRejectedClass(id,rec.serial);
      }
    }
    return publish(deriveOverallStatus('dirty'));
  });}

  async function readInvitation(classId){
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    if(!transport.readInvitation)throw workspaceError('UNSUPPORTED','Invitations are unavailable.');
    return transport.readInvitation(classId);
  }

  async function loadMembers(classId){
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    if(!transport.readMembers)throw workspaceError('UNSUPPORTED','Student list is unavailable.');
    const result=await transport.readMembers(classId);
    const members=Array.isArray(result?.members)?result.members:[];
    memberCounts.set(classId,members.length);
    publish();
    return members;
  }

  async function removeMembers(classId,membershipIds){
    requireEdit();
    if(!transport.removeMembers)throw workspaceError('UNSUPPORTED','Student removal is unavailable.');
    const result=await transport.removeMembers(classId,membershipIds);
    const members=Array.isArray(result?.members)?result.members:[];
    memberCounts.set(classId,members.length);
    publish();
    return {removed:Number(result?.removed||0),members};
  }

  return {
    load,
    refresh:options=>serial(()=>fresh(options)),
    edit,
    save,
    discardAndReload,
    correctRejected,
    readInvitation,
    loadMembers,
    removeMembers,
    snapshot,
    organizer:(view='teaching')=>organizerData(snapshot().dashboard?.classes_teaching||[],meta.organizer_preferences?.[view]||null,view),
    setOrganizerPreferences:(view,value)=>serial(async()=>{
      requireEdit();
      meta=await classStore.setOrganizerPreferences(view,value);
      return snapshot();
    }),
    search:(query,periods)=>searchWorkspace(snapshot().dashboard?.classes_teaching||[],query,periods),
    close(){closed=true;try{syncChannel?.close();}catch{}syncChannel=null;gate.release();classStore.close?.();}
  };
}
