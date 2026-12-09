// Account-scoped RPC facade. DOM and UI state never cross this boundary.
export async function createWorkerUploadManager({accountId,protocolVersion,onChange,onError,WorkerClass=globalThis.Worker}){
  if(!WorkerClass)throw Error('Web Workers unavailable');
  const worker=new WorkerClass(new URL('./media-sync-worker.js',import.meta.url),{type:'module'});
  let sequence=0,closed=false,stopping=false;
  const pending=new Map();
  function fail(error){
    if(closed)return;
    closed=true;
    for(const {reject} of pending.values())reject(error);
    pending.clear();worker.terminate();
    if(!stopping)onError?.(error);
  }
  worker.onmessage=({data})=>{
    if(data.type==='job'){if(!stopping)onChange?.(data.job);return;}
    const call=pending.get(data.id);
    if(!call)return;
    pending.delete(data.id);
    if(data.error)call.reject(Object.assign(Error(data.error.message),data.error));
    else call.resolve(data.result);
  };
  worker.onerror=event=>fail(Error(event.message||'Media synchronization worker stopped'));
  worker.onmessageerror=()=>fail(Error('Invalid media worker message'));
  function rpc(method,...args){
    if(closed||stopping)return Promise.reject(Error('Media synchronization worker closed; reload to resume saved jobs.'));
    const id=++sequence;
    return new Promise((resolve,reject)=>{
      pending.set(id,{resolve,reject});
      try{worker.postMessage({id,method,args});}catch(error){pending.delete(id);reject(error);}
    });
  }
  let timer;
  try{
    await Promise.race([rpc('init',{accountId,protocolVersion}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Media worker initialization timed out')),10000);})]);
  }catch(error){fail(error);throw error;}finally{clearTimeout(timer);}
  const manager=Object.fromEntries(['enqueue','acceptMedia','retry','discard','awaitSynced','pumpQueue','ensureWorkflow','retryComment'].map(method=>[method,(...args)=>rpc(method,...args)]));
  manager.supportsCommentPublication=true;
  manager.start=()=>{void rpc('start').catch(fail);};
  manager.wake=()=>{void rpc('wake').catch(fail);};
  manager.setOnline=value=>{void rpc('setOnline',value).catch(fail);};
  manager.stop=()=>{
    if(closed||stopping)return;
    const result=rpc('stop');stopping=true;
    const timeout=setTimeout(()=>fail(Error('Media worker stopped')),1000);
    return result.catch(()=>{}).finally(()=>{clearTimeout(timeout);fail(Error('Media worker stopped'));});
  };
  return manager;
}
