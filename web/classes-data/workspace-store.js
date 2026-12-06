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
// A pending save with an unknown outcome must be resolved before discarding.
export const canDiscardOutbox = box => !box || box.status==='conflict' ||
  (box.status==='rejected' && box.failure?.code!=='SAVE_ID_REUSED');
const empty = () => ({
  server_base:null, working:null, journal:[], outbox:null, archive_cache:{},
  meta:{generation:0, serial:0, dirty:false, needs_freshness_check:false}
});

// One record is deliberately used: all six logical stores commit together.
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

export function createWorkspaceStore(namespace, {storage=createIndexedWorkspaceStorage(namespace), now=()=>Date.now()}={}) {
  namespaceKey(namespace);
  let closed=false;
  const check=()=>{if(closed)throw workspaceError('CLOSED','Workspace closed.');};
  async function read(){check();const result=await storage.read();check();return copy(result||empty());}
  async function update(fn, serial) {
    check();
    const result=await storage.update(current=>{
      check();
      const state=copy(current||empty());
      if(serial!==undefined && serial!==state.meta.serial)throw workspaceError('LOCAL_CHANGED','Local workspace changed.');
      fn(state);
      state.meta.serial++;
      return state;
    });
    check();return copy(result);
  }
  const writable=state=>{
    if(state.outbox)throw workspaceError('SAVE_PENDING','Finish or resolve the pending save first.');
    if(!state.working)throw workspaceError('NOT_LOADED','Workspace has not been loaded.');
  };
  const install=(state,snapshot,head)=>{
    if(!snapshot || snapshot.teacher_id!==String(namespace.accountId) || snapshot.revision!==head.revision)
      throw workspaceError('INVALID_SNAPSHOT','Snapshot does not match the authenticated account and head.');
    state.server_base={snapshot:copy(snapshot),head:copy(head)};
    state.working=copy(snapshot);state.journal=[];state.archive_cache={};
    state.meta.dirty=false;state.meta.needs_freshness_check=false;state.meta.generation++;
    delete state.meta.review;
  };
  return {
    hydrate:read,
    async installClean(snapshot,head,serial){
      return update(state=>{
        if(state.meta.dirty||state.outbox)throw workspaceError('LOCAL_CHANGED','Unsaved workspace retained.');
        install(state,snapshot,head);
      },serial);
    },
    async edit(mutator, journal, serial){
      return update(state=>{
        writable(state);
        const next=mutator(copy(state.working));
        if(!next || next.teacher_id!==state.working.teacher_id || next.revision!==state.working.revision)
          throw workspaceError('INVALID_EDIT','Edit cannot change workspace identity or base revision.');
        state.working=copy(next);
        state.meta.dirty=true;state.meta.generation++;
        state.journal.push({generation:state.meta.generation,at:now(),...copy(journal)});
      },serial);
    },
    async freezeSave(prepare, {reviewed_revision=null}={}){
      const state=await read();
      if(state.outbox)return state;
      if(!state.meta.dirty)return state;
      if(state.meta.review && reviewed_revision!==state.meta.review.revision)
        throw workspaceError('REVIEW_REQUIRED','Explicitly confirm the reviewed revision.');
      const frozen=await prepare(copy(state.working),{
        base_revision:state.server_base.head.revision,reviewed_revision,
        actions:state.journal.flatMap(entry=>entry.actions||[])
      });
      const request=frozen?.request;
      if(!request?.save_id||request.save_id===state.meta.review?.previous_save_id||!request?.request_hash||!(request.protocol_version===2?Array.isArray(request.parts)&&request.parts.length>0:request.root_descriptor)||
        request.base_revision!==state.server_base.head.revision||request.reviewed_revision!==reviewed_revision)
        throw workspaceError('INVALID_SAVE','Encoder returned an invalid frozen command.');
      return update(next=>{
        writable(next);
        next.outbox={...copy(frozen),generation:next.meta.generation,status:'frozen'};
      },state.meta.serial);
    },
    async markOutbox(saveId,status,extra={},serial){
      return update(state=>{
        if(state.outbox?.request.save_id!==saveId)throw workspaceError('LOCAL_CHANGED','Save no longer current.');
        state.outbox={...state.outbox,...copy(extra),status};
        if(status==='acknowledgment-pending'&&extra.receipt){
          const {accepted_at,committed_revision,save_id}=extra.receipt;
          state.meta.last_server_save={accepted_at,committed_revision,save_id};
        }
      },serial);
    },
    async acknowledge(receipt,snapshot,head,serial){
      return update(state=>{
        const box=state.outbox;
        if(!box||box.request.save_id!==receipt.save_id||box.request.request_hash!==receipt.request_hash||
          box.generation!==state.meta.generation||head.revision<receipt.committed_revision)
          throw workspaceError('STALE_RECEIPT','Receipt does not acknowledge the current generation.');
        install(state,snapshot,head);
        state.outbox=null;state.meta.needs_freshness_check=true;
        const {accepted_at,committed_revision,save_id}=receipt;
        state.meta.last_server_save={accepted_at,committed_revision,save_id};
      },serial);
    },
    async rejectForReview(saveId,reviewedRevision,serial){
      return update(state=>{
        if(state.outbox?.request.save_id!==saveId||state.outbox.status!=='conflict'||
          state.outbox.conflict?.current_revision!==reviewedRevision)
          throw workspaceError('REVIEW_REQUIRED','Review the current saved revision before retrying.');
        state.meta.review={revision:reviewedRevision,previous_save_id:saveId,conflict:copy(state.outbox.conflict)};
        state.outbox=null;
      },serial);
    },
    async releaseRejected(saveId,serial){
      return update(state=>{
        if(state.outbox?.request.save_id!==saveId||state.outbox.status!=='rejected'||state.outbox.failure?.code==='SAVE_ID_REUSED')
          throw workspaceError('SAVE_PENDING','This save cannot safely be released.');
        state.outbox=null;
      },serial);
    },
    async verifyFresh(serial){
      return update(state=>{state.meta.needs_freshness_check=false;},serial);
    },
    async setOrganizerPreferences(view,value,serial){
      if(!['teaching','participating'].includes(view))throw workspaceError('INVALID_EDIT','Invalid organizer view.');
      return update(state=>{state.meta.organizer_preferences={...state.meta.organizer_preferences,[view]:copy(value)};},serial);
    },
    async cacheArchive(key,value,serial){
      return update(state=>{state.archive_cache[key]=copy(value);},serial);
    },
    async discardAndInstall(snapshot,head,serial){
      return update(state=>{
        if(!canDiscardOutbox(state.outbox))throw workspaceError('SAVE_PENDING','Resolve the pending save before discarding changes.');
        install(state,snapshot,head);
        state.outbox=null;
      },serial);
    },
    async discard(serial){
      return update(state=>{
        writable(state);
        install(state,state.server_base.snapshot,state.server_base.head);
        state.meta.needs_freshness_check=true;
      },serial);
    },
    close(){closed=true;storage.close?.();}
  };
}
