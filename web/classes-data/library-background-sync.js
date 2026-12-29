import {createActiveAppSession} from '../active-app-session.js';
import {createClassesAdapter} from './classes-adapter.js';
import {teacherClassNamespace,namespaceKey,createClassStore} from './workspace-store.js';
import {createPreviewTransport,prepareClassSave} from './preview-transport.js';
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
