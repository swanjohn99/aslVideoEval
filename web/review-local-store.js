// One complete feedback document per teacher/video in IndexedDB.
// This store never merges sections, text, or clips. D1 is compared only when
// a selected tile is explicitly opened by the teacher.
const DB_NAME='clipresponse-review-documents-v1';
const STORE='reviews';
const copy=value=>structuredClone(value);
const keyFor=(owner,item)=>[owner,item.generic?'inbox':'submission',item.id,item.asset_id].join(':');
const initial=(owner,item)=>({
  key:keyFor(owner,item),owner,kind:item.generic?'inbox':'submission',id:item.id,assetId:item.asset_id,
  document:{feedback:[]},updatedAtMs:0,serverUpdatedAtMs:0,serverRevision:Number(item.review_edit_revision)||0,
  firstDone:false,needsStart:false,needsSave:false,needsPublish:false,needsCheck:false
});
const time=value=>Number.isSafeInteger(Number(value)) && Number(value)>=0 ? Number(value):0;
export function chooseReviewWinner(local,remote) {
  if (!local)return 'cloud';
  if (!remote)return 'local';
  return time(remote.review_updated_at_ms)>time(local.updatedAtMs)?'cloud':'local';
}
export function createLocalReviewStore({indexedDB=globalThis.indexedDB,accountId,now=Date.now,dbName=DB_NAME}={}) {
  if(!accountId)throw new TypeError('Teacher identity is required.');
  if(!indexedDB)throw new Error('IndexedDB is required for offline review edits.');
  let opened;
  const open=()=>opened ||=new Promise((resolve,reject)=>{
    const request=indexedDB.open(dbName,1);
    request.onupgradeneeded=()=>{
      if(!request.result.objectStoreNames.contains(STORE))
        request.result.createObjectStore(STORE,{keyPath:'key'});
    };
    request.onsuccess=()=>{request.result.onversionchange=()=>request.result.close();resolve(request.result);};
    request.onerror=()=>reject(request.error||new Error('Could not open local reviews'));
    request.onblocked=()=>reject(new Error('Close older Studio tabs and retry.'));
  });
  async function read(item) {
    const db=await open();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(STORE,'readonly');
      const request=tx.objectStore(STORE).get(keyFor(accountId,item));
      request.onsuccess=()=>resolve(request.result||null);
      request.onerror=()=>reject(request.error);
    });
  }
  async function mutate(item,fn) {
    const db=await open();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction(STORE,'readwrite');
      const store=tx.objectStore(STORE);
      let result=null;
      const request=store.get(keyFor(accountId,item));
      request.onsuccess=()=>{
        try {
          const old=request.result||initial(accountId,item);
          const next=fn(copy(old));
          result=next===undefined?old:next;
          if(result)store.put(result);
        }catch(error){try{tx.abort();}catch{} reject(error);}
      };
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(tx.error||new Error('Local review transaction aborted'));
      tx.onerror=()=>{};
    });
  }
  async function localDone(item,document) {
    return mutate(item,row=>{
      const incoming=copy(document);
      const changed=JSON.stringify(row.document)!==JSON.stringify(incoming) || !row.firstDone;
      if(changed)row.updatedAtMs=Math.max(time(now()),row.updatedAtMs+1);
      row.document=incoming;
      if(!row.firstDone)row.needsStart=true;
      row.firstDone=true;
      // Done is *only* a local commit, not an implicit cloud Save.
      return row;
    });
  }
  async function acceptCloud(item,remote) {
    return mutate(item,row=>{
      if(row.updatedAtMs && chooseReviewWinner(row,remote)==='local')return row;
      row.document=copy(remote.review||{feedback:[]});
      row.updatedAtMs=time(remote.review_updated_at_ms);
      row.serverRevision=Number(remote.review_edit_revision)||0;
      row.serverUpdatedAtMs=time(remote.review_updated_at_ms);
      row.firstDone=!!remote.review_edit_revision || !!remote.review?.feedback?.length;
      row.needsStart=false;
      row.needsSave=false;
      row.needsPublish=false;
      row.needsCheck=false;
      return row;
    });
  }
  const queueCheck=item=>mutate(item,row=>({...row,needsCheck:true}));
  const acknowledgeCheck=item=>mutate(item,row=>({...row,needsCheck:false}));
  const queueSave=item=>mutate(item,row=>({...row,needsSave:true}));
  const queuePublish=item=>mutate(item,row=>({...row,needsSave:true,needsPublish:true,
    publishRequestId:row.publishRequestId||crypto.randomUUID()}));
  const acknowledgeStart=item=>mutate(item,row=>({...row,needsStart:false}));
  const acknowledgeSave=(item,sentTimestamp,editRevision)=>mutate(item,row=>{
    row.serverRevision=Number(editRevision)||row.serverRevision;
    // Destructive Save may intentionally replace a newer D1 copy with a locally
    // edited older-clock document. Its authoritative server clock is the sent one.
    row.serverUpdatedAtMs=sentTimestamp;
    // A response for an old snapshot never clears a newer local edit.
    if(row.updatedAtMs===sentTimestamp)row.needsSave=false;
    return row;
  });
  const acknowledgePublish=item=>mutate(item,row=>({...row,needsPublish:false,publishRequestId:null}));
  const pending=async()=>{
    const db=await open();
    const rows=await new Promise((resolve,reject)=>{
      const req=db.transaction(STORE,'readonly').objectStore(STORE).getAll();
      req.onsuccess=()=>resolve(req.result||[]);
      req.onerror=()=>reject(req.error);
    });
    return rows.filter(r=>r.owner===accountId&&(r.needsStart||r.needsSave||r.needsPublish||r.needsCheck));
  };
  return {read,localDone,acceptCloud,queueCheck,acknowledgeCheck,queueSave,queuePublish,acknowledgeStart,acknowledgeSave,acknowledgePublish,pending};
}
