// Browser-only durable workspace. No network or application startup side effects.
const copy = value => structuredClone(value);
export function workspaceError(code, message) {
  return Object.assign(new Error(message), {code});
}
export function namespaceKey(namespace) {
  const fields = ['environment','origin','accountId','fixture','schema'];
  const values = fields.map(key => namespace[key]);
  if (values.some(v => (typeof v !== 'string' && typeof v !== 'number') || !String(v).trim()))
    throw workspaceError('INVALID_NAMESPACE','An authenticated, fully scoped workspace is required.');
  return JSON.stringify(values.map(String));
}
const empty = () => ({
  server_base:null, working:null, journal:[], outbox:null, archive_cache:{},
  meta:{generation:0, serial:0, dirty:false, needs_freshness_check:false}
});

// One record is deliberately used: workspace and pending save commit together.
// IndexedDB transaction completion, not put success, is the durability boundary.
export function createIndexedWorkspaceStorage(namespace, indexedDB = globalThis.indexedDB) {
  const name = 'clipresponse:classes-data:' + namespaceKey(namespace);
  let opening, closed = false;
  function open() {
    if (closed) return Promise.reject(workspaceError('CLOSED','Workspace closed.'));
    if (!indexedDB) return Promise.reject(workspaceError('STORAGE_UNAVAILABLE','IndexedDB is unavailable.'));
    if (!opening) opening = new Promise((resolve,reject) => {
      const request = indexedDB.open(name,1);
      request.onupgradeneeded = () => request.result.createObjectStore('workspace');
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(workspaceError('STORAGE_BLOCKED','Workspace storage is blocked.'));
      request.onsuccess = () => {
        const db=request.result;
        if (closed) {db.close(); reject(workspaceError('CLOSED','Workspace closed.'));return;}
        db.onversionchange=()=>db.close();
        resolve(db);
      };
    }).catch(error=>{opening=null;throw error;});
    return opening;
  }
  async function transaction(mode, change) {
    const db=await open();
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('workspace',mode), store=tx.objectStore('workspace');
      let result, failure;
      tx.oncomplete=()=>resolve(copy(result));
      tx.onabort=()=>reject(failure||tx.error||workspaceError('STORAGE_ABORTED','Workspace storage aborted.'));
      tx.onerror=()=>{}; // transaction abort reports the failure
      const request=store.get('state');
      request.onsuccess=()=>{
        try {
          if(closed)throw workspaceError('CLOSED','Workspace closed.');
          const current=request.result||empty();
          result=change(current);
          if(mode==='readwrite')store.put(result,'state');
        } catch(error){failure=error;tx.abort();}
      };
    });
  }
  return {
    read:()=>transaction('readonly',v=>v),
    update:change=>transaction('readwrite',change),
    close(){closed=true;opening?.then(db=>db.close(),()=>{});}
  };
}

export function createWorkspaceStore(namespace,{storage=createIndexedWorkspaceStorage(namespace)}={}){
  namespaceKey(namespace);
  let closed=false;
  const check=()=>{if(closed)throw workspaceError('CLOSED','Workspace closed.');};
  const read=async()=>{check();const state=await storage.read();check();return copy(state||empty());};
  const update=async(fn,serial)=>{
    check();const result=await storage.update(current=>{
      check();const state=copy(current||empty());
      if(serial!==undefined&&state.meta.serial!==serial)throw workspaceError('LOCAL_CHANGED','Local workspace changed.');
      fn(state);state.meta.serial++;return state;
    });check();return copy(result);
  };
  const install=(state,ws)=>{
    if(ws.teacher_id!==String(namespace.accountId)||!Number.isSafeInteger(ws.revision))throw workspaceError('INVALID_SNAPSHOT','Invalid workspace identity.');
    state.working=copy(ws);state.saved=copy(ws);state.outbox=null;state.meta.dirty=false;
  };
  return {
    hydrate:read,
    installClean:(ws,serial)=>update(s=>{if(s.meta.dirty||s.outbox)throw workspaceError('LOCAL_CHANGED','Unsaved changes retained.');install(s,ws);},serial),
    discardAndInstall:(ws,serial)=>update(s=>{if(s.outbox&&!['conflict','rejected'].includes(s.outbox.status))throw workspaceError('SAVE_PENDING','Retry the unconfirmed save first.');install(s,ws);},serial),
    edit:(ws,serial)=>update(s=>{
      if(s.outbox||!s.working)throw workspaceError('SAVE_PENDING','Workspace is not editable.');
      if(ws.teacher_id!==s.working.teacher_id||ws.revision!==s.working.revision)throw workspaceError('INVALID_EDIT','Workspace identity changed.');
      s.working=copy(ws);s.meta.dirty=true;
    },serial),
    freezeSave:async prepare=>{
      const s=await read();if(s.outbox||!s.meta.dirty)return s;
      const request=await prepare(copy(s.working),{base_revision:s.saved.revision});
      if(!request.save_id||request.base_revision!==s.saved.revision||!request.parts?.length)throw workspaceError('INVALID_SAVE','Invalid frozen save.');
      return update(next=>{next.outbox={request:copy(request),status:'pending'};},s.meta.serial);
    },
    markOutbox:(id,status,failure,serial)=>update(s=>{
      if(s.outbox?.request.save_id!==id)throw workspaceError('LOCAL_CHANGED','Save no longer current.');
      s.outbox.status=status;s.outbox.failure=copy(failure);
    },serial),
    acknowledge:(receipt,serial)=>update(s=>{
      const request=s.outbox?.request;
      if(!request||receipt.save_id!==request.save_id||receipt.revision!==request.base_revision+1)throw workspaceError('INVALID_RECEIPT','Save acknowledgment does not match request.');
      install(s,{...s.working,revision:receipt.revision});
      s.meta.last_server_save={save_id:receipt.save_id,committed_revision:receipt.revision,accepted_at:Date.now()};
    },serial),
    releaseRejected:serial=>update(s=>{if(s.outbox?.status!=='rejected')throw workspaceError('SAVE_PENDING','Cannot release this save.');s.outbox=null;},serial),
    setOrganizerPreferences:(view,value,serial)=>update(s=>{s.meta.organizer_preferences={...s.meta.organizer_preferences,[view]:copy(value)};},serial),
    close(){closed=true;storage.close?.();}
  };
}
