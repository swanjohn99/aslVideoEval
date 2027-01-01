import {createActiveAppSession} from '../active-app-session.js';
import {createClassesAdapter} from './classes-adapter.js';
import {teacherClassNamespace,namespaceKey,createClassStore} from './workspace-store.js';
import {createPreviewTransport,prepareClassSave} from './preview-transport.js';
import {createLibraryWorkspace,libraryLockPrefix} from './library-workspace.js';
import {createLibraryMediaResolver} from './library-pending-media.js';
import {loadLibraryAuthoringTarget,saveLibraryAuthoringPatch} from './library-authoring-source.js';
import {pendingInstructionSources,recoverInstructionMediaIntents} from './instructional-media-sync.js';
import {LIBRARY_TYPES} from '../../shared/classes-data/library-model.js';
import {createRecovery} from '../studio-startup.js';
import {studioConnectivity} from '../studio-connectivity.js';
import {libraryWritesAvailable} from '../background-activity.js';

let running=null;
let queued=null;
const observed=new Map();
// The same editor gate prevents a background tab from racing foreground Classes drafts.
export function syncLibraryClasses(accountId,{revision=null,classRevisionKey=null}={}){
  if(Number.isSafeInteger(revision)&&observed.get(String(accountId))===JSON.stringify([revision,classRevisionKey]))return Promise.resolve();
  if(running){
    queued={accountId,revision,classRevisionKey};
    return running.then(()=>{
      if(!queued)return undefined;
      const next=queued;
      queued=null;
      return syncLibraryClasses(next.accountId,{revision:next.revision,classRevisionKey:next.classRevisionKey});
    });
  }
  if(!accountId||!globalThis.indexedDB||globalThis.navigator?.onLine===false)return Promise.resolve();
  running=(async()=>{
    const namespace=teacherClassNamespace({accountId});
    const gate=createActiveAppSession({prefix:'clipresponse:classes2:'});
    if(!await gate.acquire(namespaceKey(namespace)))return;
    const store=createClassStore(namespace);
    const adapter=createClassesAdapter({namespace,store,gate,background:true,transport:createPreviewTransport(),prepareSave:prepareClassSave});
    try{
      await adapter.load();
      const meta=await store.readMeta();
      if(Number.isSafeInteger(revision)&&meta.library_revision>=revision&&!Object.keys(meta.library_deferred||{}).length)observed.set(String(accountId),JSON.stringify([revision,classRevisionKey]));
      return meta.library_warnings;
    }finally{adapter.close();gate.release();}
  })().finally(()=>{running=null;});
  return running;
}

export async function recoverLibraryInstructions(storage,workspace,type){
  if(type==='response'||workspace.isReadOnly())return;
  const active=()=>!workspace.isReadOnly()&&storage.user?.id===accountId;
  const accountId=storage.user?.id;
  for(const source of await pendingInstructionSources(storage,type)){
    const target={accountId,workspace,entryId:source.documentId,nodeId:source.nodeId};
    try{
      let {node}=await loadLibraryAuthoringTarget({...target,canEdit:active});
      await recoverInstructionMediaIntents({storage,source,getItem:()=>node,isActive:active,
        applyPatch:async patch=>{
          const result=await saveLibraryAuthoringPatch({...target,patch,isActive:active,backgroundCommit:true});
          node=result.item;
        }});
    }catch(error){console.warn('Library instruction retained for review:',error.message);}
  }
}

// Studio may be the only surface reopened after a restart. Borrow the
// existing editor locks for recovery only, without downloading any catalog.
export function mountInstructionRecovery(storage,win=globalThis.window){
  const owner=storage.user,accountId=owner.id;
  let closed=false;
  const active=()=>!closed&&storage.user===owner&&!studioConnectivity.isOffline();
  const authorize=async()=>active()&&await libraryWritesAvailable()&&active();
  const tasks=['classes',...LIBRARY_TYPES].map(type=>createRecovery(async()=>{
    if(!active())return;
    const classes=type==='classes';
    const gate=createActiveAppSession({prefix:classes?'clipresponse:classes2:':libraryLockPrefix(type)});
    const namespace=teacherClassNamespace({accountId});
    if(!await gate.acquire(classes?namespaceKey(namespace):accountId))return;
    let workspace;
    try{
      if(!active())return;
      workspace=classes?createClassesAdapter({namespace,gate,background:true,autosave:false,mediaStorage:storage,
        online:active,transport:createPreviewTransport(),prepareSave:prepareClassSave})
        :createLibraryWorkspace({accountId,type,authorize,mediaSession:storage.mediaSession,
          resolveMedia:createLibraryMediaResolver({storage}),canWrite:()=>active()&&gate.snapshot().active});
      if(!classes)await recoverLibraryInstructions(storage,workspace,type);
      await workspace.recover();
    }finally{workspace?.close();gate.release();}
  }));
  const wake=()=>{for(const run of tasks)void run().catch(error=>console.warn('Instruction sync deferred:',error.message));};
  win.addEventListener('still-studio-online',wake);
  win.addEventListener('still-media-synced',wake);
  wake();
  return ()=>{
    closed=true;
    win.removeEventListener('still-studio-online',wake);
    win.removeEventListener('still-media-synced',wake);
  };
}
