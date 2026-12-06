import {definitionRevision} from '../../shared/classes-data/model.js';
import {createMemoryWorkspaceStorage,createWorkspaceStore,namespaceKey,workspaceError} from './workspace-store.js';
import {createActiveAppSession} from '../active-app-session.js';
import {renderWorkspace,applyCommand,isInactiveClass,organizerData,searchWorkspace} from './render-model.js';

const emptyWorkspace=accountId=>({schema_version:1,teacher_id:String(accountId),revision:0,classes:[]});
const cleanPayload=ws=>({schema_version:ws.schema_version,teacher_id:ws.teacher_id,revision:ws.revision,classes:Array.isArray(ws.classes)?ws.classes:[]});

export function createClassesAdapter({
  namespace,
  store,
  inactiveStore,
  transport,
  prepareSave,
  gate=createActiveAppSession({prefix:'clipresponse:classes2:'}),
  dashboard={},
  onChange=()=>{},
  onError=()=>{},
  online=()=>globalThis.navigator?.onLine!==false,
  now=()=>Date.now()
}){
  const archiveStore=inactiveStore||createWorkspaceStore(namespace,{
    recordKey:'inactive',
    ...(globalThis.indexedDB?{}:{storage:createMemoryWorkspaceStorage()})
  });
  let state=null,inactiveState=null,editable=false,closed=false,status='idle',queue=Promise.resolve();
  const owns=()=>!closed&&editable&&gate.snapshot().active;
  const requireEdit=()=>{if(!owns())throw workspaceError('READ_ONLY','This tab is read-only.');};
  const serial=fn=>{
    const task=queue.then(()=>{if(closed)throw workspaceError('CLOSED','Workspace closed.');return fn();});
    queue=task.catch(()=>{});return task.catch(e=>{if(!closed)onError(e);throw e;});
  };
  const inactiveSnapshot=()=>inactiveState?.saved||inactiveState?.working||null;
  function snapshot(){
    const activeBox=state?.outbox||null, archiveBox=inactiveState?.outbox||null;
    const pendingBox=activeBox||archiveBox;
    const canDiscardActive=!activeBox||['conflict','rejected'].includes(activeBox.status);
    const canDiscardArchive=!archiveBox||['conflict','rejected'].includes(archiveBox.status);
    return {
      status,
      editable:owns()&&!activeBox&&!archiveBox,
      readOnly:!owns(),
      dirty:!!state?.meta.dirty||!!inactiveState?.meta.dirty,
      pending:!!pendingBox,
      canDiscard:owns()&&!!state?.working&&canDiscardActive&&canDiscardArchive,
      lastServerSave:state?.meta.last_server_save||null,
      conflict:activeBox?.status==='conflict'?activeBox.failure:archiveBox?.status==='conflict'?archiveBox.failure:null,
      inactiveRevision:inactiveSnapshot()?.revision??0,
      dashboard:state?.working?renderWorkspace(state.working,dashboard,inactiveSnapshot(),now()):null
    };
  }
  function publish(next){status=next;const result=snapshot();if(!closed)onChange(result);return result;}
  async function hydrateLocal(){
    const [localActive,localInactive]=await Promise.all([store.hydrate(),archiveStore.hydrate()]);
    if(owns()){
      state=localActive;
      inactiveState=localInactive;
    }else{
      state=localActive.saved?{working:localActive.saved,saved:localActive.saved,outbox:null,meta:{dirty:false}}:null;
      inactiveState=localInactive.saved?{working:localInactive.saved,saved:localInactive.saved,outbox:null,meta:{dirty:false}}:null;
    }
  }
  async function commitInactiveTransfer(newlyInactive){
    const commitArchiveBox=async()=>{
      const box=inactiveState.outbox;
      if(!box)return 'done';
      try{
        const receipt=await transport.commit(box.request,0);
        requireEdit();
        inactiveState=await archiveStore.acknowledge(receipt,inactiveState.meta.serial);
        return 'done';
      }catch(e){
        requireEdit();
        if(e.code==='WORKSPACE_CHANGED'){
          inactiveState=await archiveStore.markOutbox(box.request.save_id,'conflict',{code:e.code,message:e.message},inactiveState.meta.serial);
          return 'conflict';
        }
        const next=[400,413,415,422].includes(e.status)?'rejected':'pending';
        inactiveState=await archiveStore.markOutbox(box.request.save_id,next,{code:e.code,message:e.message},inactiveState.meta.serial);
        onError(e);
        return 'failed';
      }
    };
    const reloadRemoteInactive=async()=>{
      const fresh=await transport.readWorkspace(0);
      requireEdit();
      inactiveState=await archiveStore.discardAndInstall(fresh,inactiveState.meta.serial);
    };
    if(inactiveState?.outbox){
      if(inactiveState.outbox.status==='rejected')return false;
      const outcome=await commitArchiveBox();
      if(outcome==='failed')return false;
      if(outcome==='conflict'){
        try{await reloadRemoteInactive();}
        catch(e){onError(e);return false;}
      }
    }
    if(!inactiveState?.saved){
      try{
        const fresh=await transport.readWorkspace(0);
        requireEdit();
        inactiveState=await archiveStore.installClean(fresh,inactiveState.meta.serial);
      }catch(e){onError(e);return false;}
    }
    for(let attempt=0;attempt<2;attempt++){
      const existingIds=new Set((inactiveState.saved?.classes||[]).map(c=>c.id));
      const missing=newlyInactive.filter(c=>!existingIds.has(c.id));
      if(!missing.length)return true;
      const merged={
        schema_version:1,
        teacher_id:String(namespace.accountId),
        revision:inactiveState.saved.revision,
        classes:[...(inactiveState.saved.classes||[]),...missing]
      };
      inactiveState=await archiveStore.stageWorking(merged,inactiveState.meta.serial,{dirty:true});
      inactiveState=await archiveStore.freezeSave(prepareSave);
      const outcome=await commitArchiveBox();
      if(outcome==='done')return true;
      if(outcome==='failed')return false;
      if(attempt===0){
        try{await reloadRemoteInactive();}
        catch(e){onError(e);return false;}
      }else{
        onError(workspaceError('WORKSPACE_CHANGED',inactiveState.outbox?.failure?.message||'Inactive workspace changed during archival.'));
        return false;
      }
    }
    return false;
  }
  async function commitActiveOutbox(){
    const box=state.outbox;
    if(!box)return publish('clean');
    if(['conflict','rejected'].includes(box.status))return publish(box.status);
    if(!online())return publish('pending-offline');
    publish('sending');
    try{
      const receipt=await transport.commit(box.request,1);
      requireEdit();
      state=await store.acknowledge(receipt,state.meta.serial);
      return publish('saved');
    }catch(e){
      requireEdit();
      const next=e.code==='WORKSPACE_CHANGED'?'conflict':[400,413,415,422].includes(e.status)?'rejected':'pending';
      state=await store.markOutbox(box.request.save_id,next,{code:e.code,message:e.message},state.meta.serial);
      onError(e);
      return publish(next);
    }
  }
  async function saveInternal(){
    requireEdit();
    const newlyInactive=(state?.working?.classes||[]).filter(c=>isInactiveClass(c,now()));
    const hasInactivePending=Boolean(inactiveState?.outbox);
    const hasActiveWork=Boolean(state?.meta.dirty||state?.outbox);
    if(!hasActiveWork&&!hasInactivePending&&!newlyInactive.length)return publish('clean');
    if(newlyInactive.length||hasInactivePending){
      if(!online())return publish('pending-offline');
      publish('sending');
      // Always persist inactive classes to active=0 and wait for server acknowledgement
      // BEFORE removing them from the active workspace.
      const ok=await commitInactiveTransfer(newlyInactive);
      if(!ok)return publish(inactiveState?.outbox?.status||'pending');
      const archivedIds=new Set((inactiveState?.saved?.classes||[]).map(c=>c.id));
      const remaining=(state.working.classes||[]).filter(c=>!archivedIds.has(c.id));
      if(!state.outbox&&remaining.length!==(state.working.classes||[]).length){
        state=await store.stageWorking({...cleanPayload(state.working),classes:remaining},state.meta.serial,{dirty:true});
      }
    }
    if(!state.outbox){
      if(!state.meta.dirty)return publish('saved');
      if(state.working?.archive_catalog||state.working?.archive_catalog_revision){
        state=await store.stageWorking(cleanPayload(state.working),state.meta.serial,{dirty:true});
      }
      state=await store.freezeSave(prepareSave);
    }
    return commitActiveOutbox();
  }
  async function fresh({beforeFresh}={}){
    if(owns()){
      await hydrateLocal();
      // Preserve dirty/pending local workspaces with zero network requests.
      if(state.meta.dirty||state.outbox||inactiveState.outbox){
        return publish(state.outbox?.status||inactiveState.outbox?.status||'dirty');
      }
    }
    if(!online()){
      return publish(state?.working?(owns()?'offline':'read-only'):'offline');
    }
    if(beforeFresh){
      const proceed=await beforeFresh();
      if(proceed===false||closed)return snapshot();
    }
    try{
      if(typeof transport.readRevisions==='function'){
        const revisions=await transport.readRevisions();
        if(closed)throw workspaceError('CLOSED','Workspace closed.');
        if(!state?.saved||state.saved.revision!==revisions.active.revision){
          const ws=revisions.active.revision===0?emptyWorkspace(namespace.accountId):await transport.readWorkspace(1);
          if(closed)throw workspaceError('CLOSED','Workspace closed.');
          if(owns())state=await store.installClean(ws,state.meta.serial);
          else state={working:ws,saved:ws,outbox:null,meta:{dirty:false}};
        }
        if(!inactiveState?.saved||inactiveState.saved.revision!==revisions.inactive.revision){
          const ws=revisions.inactive.revision===0?emptyWorkspace(namespace.accountId):await transport.readWorkspace(0);
          if(closed)throw workspaceError('CLOSED','Workspace closed.');
          if(owns())inactiveState=await archiveStore.installClean(ws,inactiveState.meta.serial);
          else inactiveState={working:ws,saved:ws,outbox:null,meta:{dirty:false}};
        }
      }else{
        const ws=await transport.readWorkspace(1);
        if(closed)throw workspaceError('CLOSED','Workspace closed.');
        if(owns())state=await store.installClean(ws,state.meta.serial);
        else state={working:ws,saved:ws,outbox:null,meta:{dirty:false}};
      }
      if(owns()&&(state?.working?.classes||[]).some(c=>isInactiveClass(c,now()))){
        await saveInternal();
        if(state.outbox||inactiveState.outbox)return snapshot();
      }
      return publish(owns()?'clean':'read-only');
    }catch(e){
      if(state?.working&&!closed){onError(e);return publish(owns()?'offline':'read-only');}
      throw e;
    }
  }
  async function load(options={}){return serial(async()=>{
    editable=await gate.acquire(namespaceKey(namespace));
    if(closed){gate.release();return;}
    await hydrateLocal();
    if(state?.working){
      publish(owns()?(state.outbox?.status||inactiveState?.outbox?.status||(state.meta.dirty?'dirty':'cached')):'read-only');
    }
    return fresh(options);
  });}
  async function edit(command){return serial(async()=>{
    requireEdit();
    if(!state?.working||state.outbox||inactiveState?.outbox)throw workspaceError('SAVE_PENDING','Finish the pending save.');
    const {workspace}=applyCommand(state.working,command,{now,inactiveClasses:inactiveSnapshot()?.classes||[]});
    for(const c of workspace.classes)for(const u of c.units)for(const item of u.items)if(item.type==='assignment')item.definition_revision=await definitionRevision(item);
    requireEdit();
    state=await store.edit(workspace,state.meta.serial);
    return publish('dirty');
  });}
  async function save(){return serial(saveInternal);}
  async function discardAndReload(){return serial(async()=>{
    requireEdit();
    if((state.outbox&&!['conflict','rejected'].includes(state.outbox.status))||(inactiveState?.outbox&&!['conflict','rejected'].includes(inactiveState.outbox.status))){
      throw workspaceError('SAVE_PENDING','Retry the unconfirmed save first.');
    }
    // Download complete server snapshot FIRST; failure leaves local draft intact.
    const ws=await transport.readWorkspace(1);
    let nextInactive=null;
    if(typeof transport.readRevisions==='function'){
      const revisions=await transport.readRevisions();
      if(!inactiveState?.saved||inactiveState.saved.revision!==revisions.inactive.revision||inactiveState.outbox){
        nextInactive=revisions.inactive.revision===0?emptyWorkspace(namespace.accountId):await transport.readWorkspace(0);
      }
    }
    requireEdit();
    state=await store.discardAndInstall(ws,state.meta.serial);
    if(nextInactive)inactiveState=await archiveStore.discardAndInstall(nextInactive,inactiveState.meta.serial);
    return publish('clean');
  });}
  async function correctRejected(){return serial(async()=>{
    requireEdit();
    if(state.outbox?.status==='rejected')state=await store.releaseRejected(state.meta.serial);
    if(inactiveState?.outbox?.status==='rejected')inactiveState=await archiveStore.releaseRejected(inactiveState.meta.serial);
    return publish('dirty');
  });}
  return {
    load,edit,save,refresh:(options={})=>serial(()=>fresh(options)),discardAndReload,correctRejected,snapshot,
    organizer:(view='teaching')=>organizerData(snapshot().dashboard?.classes_teaching||[],state?.meta.organizer_preferences?.[view],view),
    search:(query,periods)=>searchWorkspace(snapshot().dashboard?.classes_teaching||[],query,periods),
    setOrganizerPreferences:(view,value)=>serial(async()=>{requireEdit();state=await store.setOrganizerPreferences(view,value,state.meta.serial);return snapshot();}),
    close(){closed=true;editable=false;gate.release();store.close();archiveStore.close();}
  };
}
