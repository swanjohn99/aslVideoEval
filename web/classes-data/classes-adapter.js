import {definitionRevision} from '../../shared/classes-data/model.js';
import {namespaceKey,workspaceError} from './workspace-store.js';
import {createActiveAppSession} from '../active-app-session.js';
import {renderWorkspace,findEntity,applyCommand,organizerData,searchWorkspace} from './render-model.js';

export function createClassesAdapter({namespace,store,transport,prepareSave,gate=createActiveAppSession({prefix:'clipresponse:classes2:'}),dashboard={},onChange=()=>{},onError=()=>{},online=()=>globalThis.navigator?.onLine!==false}){
  let state=null,editable=false,closed=false,status='idle',queue=Promise.resolve();
  const owns=()=>!closed&&editable&&gate.snapshot().active;
  const requireEdit=()=>{if(!owns())throw workspaceError('READ_ONLY','This tab is read-only.');};
  const serial=fn=>{
    const task=queue.then(()=>{if(closed)throw workspaceError('CLOSED','Workspace closed.');return fn();});
    queue=task.catch(()=>{});return task.catch(e=>{if(!closed)onError(e);throw e;});
  };
  function snapshot(){
    return {status,editable:owns()&&!state?.outbox,readOnly:!owns(),dirty:!!state?.meta.dirty,pending:!!state?.outbox,
      canDiscard:owns()&&!!state?.working&&(!state.outbox||['conflict','rejected'].includes(state.outbox.status)),
      lastServerSave:state?.meta.last_server_save||null,conflict:state?.outbox?.status==='conflict'?state.outbox.failure:null,
      dashboard:state?.working?renderWorkspace(state.working,dashboard):null};
  }
  function publish(next){status=next;const result=snapshot();if(!closed)onChange(result);return result;}
  async function fresh(){
    if(owns()){
      state=await store.hydrate();
      // Do not issue a workspace GET while editing or after a pending save.
      if(state.meta.dirty||state.outbox)return publish(state.outbox?.status||'dirty');
    }
    try{
      const ws=await transport.readWorkspace();
      if(closed)throw workspaceError('CLOSED','Workspace closed.');
      if(owns())state=await store.installClean(ws,state.meta.serial);
      else state={working:ws,meta:{dirty:false}};
      return publish(owns()?'clean':'read-only');
    }catch(e){if(state?.working&&!closed){onError(e);return publish('offline');}throw e;}
  }
  async function load(){return serial(async()=>{
    editable=await gate.acquire(namespaceKey(namespace));
    if(closed){gate.release();return;}
    const local=await store.hydrate();
    state=owns()?local:local.saved?{working:local.saved,meta:{dirty:false}}:null;
    if(state?.working)publish(owns()?(state.outbox?.status||(state.meta.dirty?'dirty':'cached')):'read-only');
    return fresh();
  });}
  async function edit(command){return serial(async()=>{
    requireEdit();if(!state?.working||state.outbox)throw workspaceError('SAVE_PENDING','Finish the pending save.');
    if(command.target_id&&!findEntity(state.working,command.target_id))throw workspaceError('TARGET_DELETED','This item no longer exists.');
    const {workspace}=applyCommand(state.working,command);
    for(const c of workspace.classes)for(const u of c.units)for(const item of u.items)if(item.type==='assignment')item.definition_revision=await definitionRevision(item);
    requireEdit();state=await store.edit(workspace,state.meta.serial);return publish('dirty');
  });}
  async function save(){return serial(async()=>{
    requireEdit();
    if(!state?.meta.dirty&&!state?.outbox)return publish('clean');
    if(!state.outbox)state=await store.freezeSave(prepareSave);
    const box=state.outbox;
    if(!box)return publish('clean');
    if(['conflict','rejected'].includes(box.status))return publish(box.status);
    if(!online())return publish('pending-offline');
    publish('sending');
    try{
      const receipt=await transport.commit(box.request);
      requireEdit();state=await store.acknowledge(receipt,state.meta.serial);return publish('saved');
    }catch(e){
      requireEdit();
      const next=e.code==='WORKSPACE_CHANGED'?'conflict':[400,413,415,422].includes(e.status)?'rejected':'pending';
      state=await store.markOutbox(box.request.save_id,next,{code:e.code,message:e.message},state.meta.serial);
      onError(e);return publish(next);
    }
  });}
  async function discardAndReload(){return serial(async()=>{
    requireEdit();
    if(state.outbox&&!['conflict','rejected'].includes(state.outbox.status))throw workspaceError('SAVE_PENDING','Retry the unconfirmed save first.');
    const ws=await transport.readWorkspace();requireEdit();
    state=await store.discardAndInstall(ws,state.meta.serial);return publish('clean');
  });}
  async function correctRejected(){return serial(async()=>{requireEdit();state=await store.releaseRejected(state.meta.serial);return publish('dirty');});}
  return {load,edit,save,refresh:()=>serial(fresh),discardAndReload,correctRejected,snapshot,
    organizer:(view='teaching')=>organizerData(snapshot().dashboard?.classes_teaching||[],state?.meta.organizer_preferences?.[view],view),
    search:(query,periods)=>searchWorkspace(snapshot().dashboard?.classes_teaching||[],query,periods),
    setOrganizerPreferences:(view,value)=>serial(async()=>{requireEdit();state=await store.setOrganizerPreferences(view,value,state.meta.serial);return snapshot();}),
    close(){closed=true;editable=false;gate.release();store.close();}
  };
}
