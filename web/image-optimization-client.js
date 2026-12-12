import {isAttachmentImage,imageFailure,rejectUnsupportedAnimation} from './image-optimization.js';

// Callers retain the original; no storage or upload side effects here.
export async function prepareAttachmentImage(file,{signal,WorkerClass=globalThis.Worker}={}){
  if(!(file instanceof File)||!file.size)throw imageFailure('IMAGE_INVALID','Choose a nonempty file.');
  const cancelled=()=>imageFailure('IMAGE_CANCELLED','Picture preparation was cancelled.');
  if(signal?.aborted)throw cancelled();
  if(!isAttachmentImage(file)){
    await rejectUnsupportedAnimation(file);
    if(signal?.aborted)throw cancelled();
    return {file,notices:[]};
  }
  if(!WorkerClass)throw imageFailure('IMAGE_WORKER_UNAVAILABLE','This browser cannot prepare pictures in the background.');
  let worker;
  try{worker=new WorkerClass(new URL('./image-optimization-worker.js',import.meta.url),{type:'module'});}
  catch{throw imageFailure('IMAGE_WORKER_UNAVAILABLE','Could not start the picture preparation worker.');}
  return new Promise((resolve,reject)=>{
    let settled=false;
    const finish=(error,result)=>{
      if(settled)return;
      settled=true;
      signal?.removeEventListener('abort',abort);
      worker.terminate();
      if(error)reject(error);else resolve(result);
    };
    const abort=()=>finish(cancelled());
    worker.onmessage=({data})=>{
      if(data?.error)return finish(imageFailure(data.error.code,data.error.message));
      if(!(data?.result?.file instanceof File)||!Array.isArray(data.result.notices))
        return finish(imageFailure('IMAGE_WORKER_FAILED','Invalid picture preparation result.'));
      finish(null,data.result);
    };
    worker.onerror=()=>finish(imageFailure('IMAGE_WORKER_FAILED','Picture preparation worker stopped. Try again.'));
    worker.onmessageerror=()=>finish(imageFailure('IMAGE_WORKER_FAILED','Could not read the prepared picture.'));
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted)return abort();
    try{worker.postMessage({file});}
    catch{finish(imageFailure('IMAGE_WORKER_FAILED','Could not send the picture for preparation.'));}
  });
}
