// Browser-only durable per-class store. No network or application startup side effects.
// Each class is stored under its own key in IndexedDB objectStore 'classes',
// so editing or syncing one class never rewrites other classes.

const copy=value=>structuredClone(value);
function normalizeClassRecord(record){
  if(record&&typeof record==='object'){
    if(!Array.isArray(record.awaiting_participation_verification)){
      record.awaiting_participation_verification=[];
    }
  }
  return record;
}

export function workspaceError(code,message){
  return Object.assign(new Error(message),{code});
}

export function namespaceKey(namespace){
  const fields=['environment','origin','accountId','fixture','schema'];
  const values=fields.map(key=>namespace[key]);
  if(values.some(v=>(typeof v!=='string'&&typeof v!=='number')||!String(v).trim()))
    throw workspaceError('INVALID_NAMESPACE','An authenticated, fully scoped workspace is required.');
  return JSON.stringify(values.map(String));
}

/** @param {{accountId: string | number, origin?: string}} options */
export function teacherClassNamespace({accountId,origin=globalThis.location?.origin||'http://localhost'}={}){
  // Scoped storage epoch for canonical Comment/Annotation class records.
  return {environment:'staging-classes2',origin,accountId:String(accountId),fixture:'basic',schema:5};
}

export function classSyncChannelName(namespace){
  return 'clipresponse:classes-data:sync:'+namespaceKey(namespace);
}

const emptyMeta=()=>({organizer_preferences:{}});

export function createMemoryClassStorage(){
  const classes=new Map();
  let meta=emptyMeta();
  return {
    async readMeta(){return copy(meta);},
    async readClass(id){return classes.has(id)?copy(classes.get(id)):null;},
    async readAll(reconcile=null){
      const out={};
      for(const [id,rec] of classes.entries())out[id]=copy(rec);
      const snapshot={classes:out,meta:copy(meta)};
      if(reconcile){
        const changed=reconcile(snapshot);
        for(const id of changed)if(out[id])classes.set(id,copy(out[id]));else classes.delete(id);
        meta=copy(snapshot.meta);
      }
      return snapshot;
    },
    async updateClass(classId,change){
      const current=classes.has(classId)?copy(classes.get(classId)):null;
      const next=change(current);
      if(next===null){classes.delete(classId);return null;}
      const stored=copy(next);
      classes.set(classId,stored);
      return copy(stored);
    },
    async updateMeta(change){
      meta=copy(change(copy(meta)));
      return copy(meta);
    },
    close(){}
  };
}

export function createIndexedClassStorage(namespace,indexedDB=globalThis.indexedDB,{recordStore='classes'}={}){
  const name='clipresponse:classes-data:v2:'+namespaceKey(namespace);
  let opening,closed=false;
  function open(){
    if(closed)return Promise.reject(workspaceError('CLOSED','Workspace closed.'));
    if(!indexedDB)return Promise.reject(workspaceError('STORAGE_UNAVAILABLE','IndexedDB is unavailable.'));
    if(!opening)opening=new Promise((resolve,reject)=>{
      // Invalidate the retired response collection before offline jobs can replay.
      const feedback=recordStore==='libraryEntries'&&namespace.fixture==='library-response';
      const request=indexedDB.open(name,feedback?2:1);
      request.onupgradeneeded=event=>{
        const db=request.result;
        if(feedback&&event.oldVersion===1){
          const scan=request.transaction.objectStore(recordStore).openCursor();
          scan.onsuccess=()=>{
            const row=scan.result;
            if(!row)return;
            if(!String(row.key).startsWith('l2-'))row.delete();
            row.continue();
          };
        }
        if(!db.objectStoreNames.contains(recordStore))db.createObjectStore(recordStore);
        if(!db.objectStoreNames.contains('meta'))db.createObjectStore('meta');
      };
      request.onerror=()=>reject(request.error);
      request.onblocked=()=>reject(workspaceError('STORAGE_BLOCKED','Workspace storage is blocked.'));
      request.onsuccess=()=>{
        const db=request.result;
        if(closed){db.close();reject(workspaceError('CLOSED','Workspace closed.'));return;}
        db.onversionchange=()=>db.close();
        resolve(db);
      };
    }).catch(error=>{opening=null;throw error;});
    return opening;
  }

  async function readAll(reconcile=null){
    const db=await open();
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    return new Promise((resolve,reject)=>{
      const tx=db.transaction([recordStore,'meta'],reconcile?'readwrite':'readonly');
      const classStore=tx.objectStore(recordStore),metaStore=tx.objectStore('meta');
      const classes=Object.create(null);
      let meta=emptyMeta(),failure;
      tx.oncomplete=()=>resolve({classes,meta});
      tx.onabort=()=>reject(failure||tx.error||workspaceError('STORAGE_ABORTED','Workspace storage aborted.'));
      tx.onerror=()=>{};
      // Queue metadata first so reconciliation can run synchronously in the
      // final cursor event, while the transaction still owns both stores.
      const metaReq=metaStore.get('meta');
      metaReq.onsuccess=()=>{if(metaReq.result)meta=metaReq.result;};
      const cursorReq=classStore.openCursor();
      cursorReq.onsuccess=()=>{
        const cursor=cursorReq.result;
        if(cursor){classes[cursor.key]=cursor.value;cursor.continue();return;}
        if(!reconcile)return;
        try{
          if(closed)throw workspaceError('CLOSED','Workspace closed.');
          const changed=reconcile({classes,meta});
          for(const id of changed){
            if(classes[id])classStore.put(classes[id],id);
            else classStore.delete(id);
          }
          metaStore.put(meta,'meta');
        }catch(error){failure=error;tx.abort();}
      };
    });
  }

  async function readMeta(){
    const db=await open();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('meta','readonly'),request=tx.objectStore('meta').get('meta');
      tx.oncomplete=()=>resolve(request.result||emptyMeta());
      tx.onabort=()=>reject(tx.error||workspaceError('STORAGE_ABORTED','Workspace storage aborted.'));
    });
  }

  async function readClass(classId){
    const db=await open();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(recordStore,'readonly'),req=tx.objectStore(recordStore).get(classId);
      tx.oncomplete=()=>resolve(req.result==null?null:req.result);
      tx.onabort=()=>reject(tx.error||workspaceError('STORAGE_ABORTED','Workspace storage aborted.'));
    });
  }

  async function updateClass(classId,change){
    const db=await open();
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(recordStore,'readwrite'),store=tx.objectStore(recordStore);
      let result=null,failure;
      tx.oncomplete=()=>resolve(result===null?null:result);
      tx.onabort=()=>reject(failure||tx.error||workspaceError('STORAGE_ABORTED','Workspace storage aborted.'));
      tx.onerror=()=>{};
      const req=store.get(classId);
      req.onsuccess=()=>{
        try{
          if(closed)throw workspaceError('CLOSED','Workspace closed.');
          const current=req.result??null;
          result=change(current);
          if(result===null)store.delete(classId);
          else store.put(result,classId);
        }catch(error){failure=error;tx.abort();}
      };
    });
  }

  async function updateMeta(change){
    const db=await open();
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('meta','readwrite'),store=tx.objectStore('meta');
      let result,failure;
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(failure||tx.error||workspaceError('STORAGE_ABORTED','Workspace storage aborted.'));
      tx.onerror=()=>{};
      const req=store.get('meta');
      req.onsuccess=()=>{
        try{
          if(closed)throw workspaceError('CLOSED','Workspace closed.');
          result=change(req.result??emptyMeta());
          store.put(result,'meta');
        }catch(error){failure=error;tx.abort();}
      };
    });
  }

  return {
    readAll,
    readMeta,
    readClass,
    updateClass,
    updateMeta,
    close(){closed=true;opening?.then(db=>db.close(),()=>{});}
  };
}

export function createClassStore(namespace,{storage=createIndexedClassStorage(namespace,globalThis.indexedDB)}={}){
  namespaceKey(namespace);
  let closed=false;
  const check=()=>{if(closed)throw workspaceError('CLOSED','Workspace closed.');};

  const hydrate=async()=>{
    check();const data=await storage.readAll();check();
    for(const record of Object.values(data.classes||{}))normalizeClassRecord(record);
    return data;
  };

  const readMeta=async()=>{
    check();
    const meta=typeof storage.readMeta==='function'
      ?await storage.readMeta()
      :(await storage.readAll()).meta??emptyMeta();
    check();
    return meta;
  };

  const readClass=async classId=>{
    check();
    const raw=typeof storage.readClass==='function'
      ?await storage.readClass(classId)
      :(await storage.readAll()).classes?.[classId]??null;
    check();
    return raw?normalizeClassRecord(raw):null;
  };

  const mutateClass=async(classId,fn,serial)=>{
    check();
    const result=await storage.updateClass(classId,current=>{
      check();
      if(serial!==undefined&&((current?.serial??0)!==serial))
        throw workspaceError('LOCAL_CHANGED','Local class changed.');
      const next=fn(normalizeClassRecord(current));
      if(next===null)return null;
      normalizeClassRecord(next);
      next.serial=(current?.serial??0)+1;
      return next;
    });
    check();
    return result===null?null:result;
  };

  function snapshotMetadata(cur,count,updatedAt){
    return {
      member_count:Number.isSafeInteger(count)&&count>=0?count:(cur?.member_count??0),
      updated_at:updatedAt!==undefined?updatedAt:(cur?.updated_at??null)
    };
  }
  const cleanClassRecord=(classId,course,{revision=0,active=1,student_revision=0,member_count=undefined,updated_at=undefined}={},cur=null)=>{
    if(!course||course.id!==classId||!Number.isSafeInteger(revision)||revision<1)
      throw workspaceError('INVALID_SNAPSHOT','Invalid class snapshot.');
    const working={...copy(course),revision};
    return {
      class_id:classId,
      working,
      saved:copy(working),
      revision,
      active:active===0?0:1,
      student_revision:Number.isSafeInteger(student_revision)?student_revision:0,
      ...snapshotMetadata(cur,member_count,updated_at),
      dirty:false,
      marked_for_deletion:false,
      outbox:null,
      awaiting_participation_verification:[],
      last_server_save:cur?.last_server_save||null,
      serial:cur?.serial??0
    };
  };

  return {
    hydrate,
    readMeta,
    readClass,
    installCleanClass:(classId,course,meta={},serial)=>mutateClass(classId,cur=>{
      if(cur&&(cur.dirty||cur.outbox))throw workspaceError('LOCAL_CHANGED','Unsaved class changes retained.');
      return cleanClassRecord(classId,course,meta,cur);
    },serial),

    removeCleanClass:(classId,serial)=>mutateClass(classId,cur=>{
      if(!cur)return null;
      if(cur.dirty||cur.outbox)throw workspaceError('LOCAL_CHANGED','Unsaved class changes retained.');
      return null;
    },serial),

    discardAndInstallClass:(classId,course,meta={},serial)=>mutateClass(classId,cur=>{
      if(cur?.outbox&&!['conflict','rejected'].includes(cur.outbox.status))
        throw workspaceError('SAVE_PENDING','Retry the unconfirmed save first.');
      if(course===null)return null;
      return cleanClassRecord(classId,course,{revision:0,...meta},cur);
    },serial),

    createClass:(classId,course)=>mutateClass(classId,cur=>{
      if(cur)throw workspaceError('ID_COLLISION','Class ID already exists; refusing to overwrite existing class.');
      if(!course||course.id!==classId)throw workspaceError('INVALID_EDIT','Invalid class identity.');
      return {
        class_id:classId,
        working:{...copy(course),revision:0},
        saved:null,
        revision:0,
        active:1,
        student_revision:0,
        member_count:0,
        updated_at:null,
        dirty:true,
        marked_for_deletion:false,
        outbox:null,
        awaiting_participation_verification:[],
        last_server_save:null,
        serial:0
      };
    }),

    editClass:(classId,course,serial,options={})=>mutateClass(classId,cur=>{
      if(cur?.outbox)throw workspaceError('SAVE_PENDING','Finish or discard the pending save for this class.');
      if(!course||course.id!==classId)throw workspaceError('INVALID_EDIT','Invalid class identity.');
      const baseRevision=cur?.revision??0;
      const awaiting=options?.awaitingParticipationVerification!==undefined
        ? [...new Set((options.awaitingParticipationVerification||[]).map(String).filter(Boolean))]
        : [...(cur?.awaiting_participation_verification||[])];
      return {
        class_id:classId,
        working:{...copy(course),revision:baseRevision},
        saved:cur?.saved?copy(cur.saved):null,
        revision:baseRevision,
        active:cur?.active??1,
        student_revision:cur?.student_revision??0,
        member_count:cur?.member_count??0,
        updated_at:cur?.updated_at??null,
        dirty:true,
        marked_for_deletion:false,
        outbox:null,
        awaiting_participation_verification:awaiting,
        last_server_save:cur?.last_server_save||null,
        serial:cur?.serial??0
      };
    },serial),

    markClassForDeletion:(classId,serial)=>mutateClass(classId,cur=>{
      if(!cur)return null;
      if(cur.outbox)throw workspaceError('SAVE_PENDING','Finish or discard the pending save for this class.');
      // Unsaved new class: discard locally without contacting server.
      if(!cur.saved&&cur.revision===0)return null;
      return {
        ...cur,
        working:null,
        dirty:true,
        marked_for_deletion:true,
        outbox:null
      };
    },serial),

    // Freeze a browser-generated update in one transaction. Keep the committed
    // view visible until the server has accepted the accompanying ACLs.
    freezeLibrarySync:(classId,course,request,serial,releaseId)=>mutateClass(classId,cur=>{
      if(!cur||cur.dirty||cur.outbox||cur.revision!==request.base_revision)
        throw workspaceError('LOCAL_CHANGED','The class changed during Library synchronization.');
      cur.outbox={request:copy(request),proposed:copy(course),status:'pending',release_id:releaseId};
      return cur;
    },serial),

    stagePendingLibrarySync:(classId,course,syncOps,serial,releaseId)=>mutateClass(classId,cur=>{
      if(!cur||cur.dirty||cur.outbox)
        throw workspaceError('LOCAL_CHANGED','The class changed while staging media.');
      cur.outbox={
        request:null,
        proposed:copy(course),
        sync_ops:copy(syncOps||[]),
        status:'pending-media',
        pending_media:true,
        failure:null,
        release_id:releaseId||null
      };
      return cur;
    },serial),

    updatePendingLibrarySync:(classId,course,serial)=>mutateClass(classId,cur=>{
      if(!cur?.outbox?.pending_media||['conflict','rejected'].includes(cur.outbox.status))
        throw workspaceError('LOCAL_CHANGED','Staged Library/split update is no longer current.');
      cur.outbox={
        ...cur.outbox,
        proposed:copy(course)
      };
      return cur;
    },serial),

    finalizePendingLibrarySync:(classId,course,request,serial,releaseId)=>mutateClass(classId,cur=>{
      if(!cur?.outbox?.pending_media)
        throw workspaceError('LOCAL_CHANGED','Staged Library/split update is no longer current.');
      validateFrozenSave(request,classId,cur);
      cur.outbox={
        request:copy(request),
        proposed:copy(course),
        sync_ops:cur.outbox.sync_ops?copy(cur.outbox.sync_ops):[],
        status:'pending',
        pending_media:false,
        deferred_split:true,
        failure:null,
        release_id:releaseId||null
      };
      return cur;
    },serial),

    markPendingSyncConflict:(classId,failure,serial)=>mutateClass(classId,cur=>{
      if(!cur?.outbox?.pending_media)
        throw workspaceError('LOCAL_CHANGED','Staged Library/split update is no longer current.');
      cur.outbox={
        ...cur.outbox,
        status:'conflict',
        failure:failure?copy(failure):{code:'SPLIT_CONFLICT',message:'Student participation changed.'}
      };
      return cur;
    },serial),

    freezeClassSave:async(classId,prepare,{releaseId=null}={})=>{
      check();
      const cur=typeof storage.readClass==='function'
        ?await storage.readClass(classId)
        :(await storage.readAll()).classes?.[classId]??null;
      if(!cur||cur.outbox||!cur.dirty)return cur?copy(cur):null;
      const request=await prepare(copy(cur));
      validateFrozenSave(request,classId,cur);
      return mutateClass(classId,next=>{
        if(!next||next.outbox||!next.dirty)return next;
        next.outbox={request:copy(request),status:'pending',failure:null,release_id:releaseId||null};
        return next;
      },cur.serial);
    },

    discardOutbox:(classId,serial)=>mutateClass(classId,cur=>{
      if(!cur||!cur.outbox)return cur;
      cur.dirty=!cur.outbox.proposed;
      cur.outbox=null;
      return cur;
    },serial),

    markClassOutbox:(classId,saveId,status,failure,serial)=>mutateClass(classId,cur=>{
      if(!cur||cur.outbox?.request.save_id!==saveId)
        throw workspaceError('LOCAL_CHANGED','Save no longer current.');
      cur.outbox.status=status;
      cur.outbox.failure=failure?copy(failure):null;
      return cur;
    },serial),

    setClassVerificationConflict:(classId,failure,serial)=>mutateClass(classId,cur=>{
      if(!cur)throw workspaceError('NOT_FOUND','Class no longer exists.');
      cur.outbox={
        request:{
          class_id:classId,
          base_revision:cur.revision,
          save_id:'verification-conflict:'+classId,
          action:'save'
        },
        status:'conflict',
        failure:failure?copy(failure):{code:'ASSIGNMENT_LOCKED',message:'Student participation changed.'},
        release_id:null,
        verification_conflict:true
      };
      return cur;
    },serial),

    acknowledgeClassSave:(classId,receipt,serial)=>mutateClass(classId,cur=>{
      const req=cur?.outbox?.request;
      if(!req||receipt.save_id!==req.save_id||receipt.revision!==req.base_revision+1)
        throw workspaceError('INVALID_RECEIPT','Save acknowledgment does not match request.');
      if(receipt.deleted||req.action==='delete')return null;
      const working={...copy(cur.outbox.proposed||cur.working),revision:receipt.revision};
      return {
        class_id:classId,
        working,
        saved:copy(working),
        revision:receipt.revision,
        active:receipt.active===0?0:1,
        student_revision:Number.isSafeInteger(receipt.student_revision)?receipt.student_revision:cur.student_revision,
        member_count:cur.member_count??0,
        updated_at:cur.updated_at??null,
        dirty:false,
        marked_for_deletion:false,
        outbox:null,
        awaiting_participation_verification:[],
        last_server_save:{save_id:receipt.save_id,committed_revision:receipt.revision,accepted_at:Date.now()},
        serial:cur.serial
      };
    },serial),

    updateClassMeta:async(classId,{member_count,updated_at}={})=>{
      check();
      const result=await storage.updateClass(classId,cur=>{
        if(!cur)return null;
        return {
          ...cur,
          ...(member_count!==undefined?{member_count:Number.isSafeInteger(member_count)&&member_count>=0?member_count:(cur.member_count??0)}:{}),
          ...(updated_at!==undefined?{updated_at}:{})
        };
      });
      check();
      return result===null?null:result;
    },

    releaseRejectedClass:(classId,serial)=>mutateClass(classId,cur=>{
      if(!cur||cur.outbox?.status!=='rejected')throw workspaceError('SAVE_PENDING','Cannot release this save.');
      cur.outbox=null;
      if(cur.marked_for_deletion&&cur.saved){
        cur.working=copy(cur.saved);
        cur.marked_for_deletion=false;
        cur.dirty=false;
      }
      return cur;
    },serial),

    setOrganizerPreferences:async(view,value)=>{
      check();
      const result=await storage.updateMeta(m=>{
        m.organizer_preferences={...(m.organizer_preferences||{}),[view]:copy(value)};
        return m;
      });
      check();
      return result;
    },

    setAssets:async(assets,revisionOrOptions)=>{
      check();
      const result=await storage.updateMeta(m=>{
        m.assets=Array.isArray(assets)?copy(assets):[];
        if(typeof revisionOrOptions==='string'){
          m.assets_revision_key=revisionOrOptions;
        }else if(revisionOrOptions&&typeof revisionOrOptions==='object'){
          if(Number.isSafeInteger(revisionOrOptions.revision)&&revisionOrOptions.revision>=0){
            m.assets_revision=revisionOrOptions.revision;
          }
          if(typeof revisionOrOptions.revisionKey==='string'){
            m.assets_revision_key=revisionOrOptions.revisionKey;
          }
        }
        return m;
      });
      check();
      return result;
    },

    setSyncMeta:async(patch={})=>{
      check();
      const result=await storage.updateMeta(m=>{
        if(Number.isSafeInteger(patch.library_revision)&&patch.library_revision>=0){
          m.library_revision=patch.library_revision;
          m.last_checked_library_revision=patch.library_revision;
        }
        if(patch.library_warnings)m.library_warnings=copy(patch.library_warnings);
        if(patch.library_deferred)m.library_deferred=copy(patch.library_deferred);
        if(patch.assets_revision!==undefined&&Number.isSafeInteger(patch.assets_revision)&&patch.assets_revision>=0){
          m.assets_revision=patch.assets_revision;
        }
        if(typeof patch.assets_revision_key==='string'){
          m.assets_revision_key=patch.assets_revision_key;
        }
        if(patch.inactive_classes_revision!==undefined&&Number.isSafeInteger(patch.inactive_classes_revision)&&patch.inactive_classes_revision>=0){
          m.inactive_classes_revision=patch.inactive_classes_revision;
        }
        if(patch.activity_by_class!==undefined&&patch.activity_by_class&&typeof patch.activity_by_class==='object'){
          m.activity_by_class=copy(patch.activity_by_class);
        }
        if(patch.assignment_access_by_class!==undefined&&patch.assignment_access_by_class&&typeof patch.assignment_access_by_class==='object'){
          m.assignment_access_by_class=copy(patch.assignment_access_by_class);
        }
        if(patch.operational_metadata&&Number.isSafeInteger(patch.operational_metadata.revision)){
          const previous=m.operational_metadata;
          if(!previous||patch.operational_metadata.revision>=previous.revision){
            m.operational_metadata=copy(patch.operational_metadata);
          }
        }
        if(patch.last_synced_at!==undefined&&Number.isFinite(patch.last_synced_at)&&patch.last_synced_at>=0){
          m.last_synced_at=Number(patch.last_synced_at);
        }
        return m;
      });
      check();
      return result;
    },

    close(){closed=true;storage.close?.();}
  };
}

function validateFrozenSave(request,classId,cur) {
  const validSavePayload=request?.action==='save'&&
    (request.active===0||request.active===1)&&
    request.teacher_bytes instanceof Uint8Array&&request.teacher_bytes.byteLength>0&&
    (request.student_bytes===null||(request.student_bytes instanceof Uint8Array&&request.student_bytes.byteLength>0));
  if(!request||!request.save_id||request.class_id!==classId||request.base_revision!==cur.revision||
    (request.action==='save'&&!validSavePayload)||
    (request.action!=='save'&&request.action!=='delete'))
    throw workspaceError('INVALID_SAVE','Invalid frozen class save.');
}
