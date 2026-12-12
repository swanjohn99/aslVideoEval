// Imported archives are independent of disposable live-media caches. The
// original encrypted file and its validated index are committed atomically.
export function createClassArchiveStore({accountId,indexedDB=globalThis.indexedDB}={}){
  if(typeof accountId!=='string'||!accountId||!indexedDB)throw Error('Sign in to use local archives.');
  let opening;
  function open(){
    if(opening)return opening;
    opening=new Promise((resolve,reject)=>{
      const request=indexedDB.open('clipresponse-class-archives',1);
      request.onupgradeneeded=()=>{
        const db=request.result;
        const store=db.createObjectStore('archives',{keyPath:['owner','id']});
        store.createIndex('owner','owner');
      };
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error||Error('Archive storage could not open.'));
      request.onblocked=()=>reject(Error('Close other ClipResponse tabs and retry.'));
    }).catch(error=>{opening=null;throw error;});
    return opening;
  }
  async function transaction(mode,operation){
    const db=await open();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('archives',mode),store=tx.objectStore('archives');
      let result;
      const req=operation(store);
      req.onsuccess=()=>{result=req.result;};
      tx.oncomplete=()=>resolve(result);
      tx.onerror=tx.onabort=()=>reject(tx.error||req.error||Error('Could not save archive on this device.'));
    });
  }
  const owned=row=>row?.owner===accountId&&row.manifest?.owner_id===accountId;
  return {
    async save({file,key,manifest,media,envelope,completion}){
      if(!(file instanceof Blob)||manifest?.owner_id!==accountId||!key||!Array.isArray(media)||
        !envelope?.signature||!completion)throw Error('Invalid or unverified archive.');
      const id=envelope.signature;
      await transaction('readwrite',store=>store.put({owner:accountId,id,file,key,manifest,media,completion,
        imported_at:Date.now(),size:file.size}));
      return id;
    },
    async list(){
      const rows=await transaction('readonly',store=>store.index('owner').getAll(accountId));
      return rows.filter(owned).map(row=>({id:row.id,classId:row.manifest.course.id,title:row.manifest.course.title,
        createdAt:row.manifest.created_at,importedAt:row.imported_at,size:row.size})).sort((a,b)=>b.createdAt-a.createdAt);
    },
    async get(id){
      const row=await transaction('readonly',store=>store.get([accountId,id]));
      if(!owned(row))throw Error('Archive not found for this account.');
      return row;
    },
    async remove(id){await transaction('readwrite',store=>store.delete([accountId,id]));}
  };
}
