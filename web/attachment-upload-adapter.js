// Account-scoped attachment preparation and synchronization. The existing media
// store owns queued bytes and terminal state; Activity is only a report.
import {ATTACHMENT_MAX_BYTES,IMAGE_MAX_BYTES,validAttachmentNode} from './rich-text-attachment.js';
import {createCloudflareMediaTransport} from './cloudflare-media-transport.js';
import {prepareAttachmentImage} from './image-optimization-client.js';
import {isAttachmentImage,rejectUnsupportedAnimation} from './image-optimization.js';
import {reportActivity} from './background-activity.js';
import {MEDIA_SYNC_EVENTS,dispatchMediaSyncEvent} from './local-media.js';

export function attachmentFailureKind(error){
  if(error?.code==='IMAGE_CANCELLED'||error?.name==='AbortError')return 'cancelled';
  if(error?.status===401)return 'authentication';
  if(error?.code==='LOCAL_ATTACHMENT_MISSING'||error?.code?.startsWith('IMAGE_')||
    (error?.status>=400&&error.status<500&&![408,425,429].includes(error.status)))return 'terminal';
  return 'retry';
}
const uploadError=(message,status,code)=>Object.assign(Error(message),{status,code});
export function createAttachmentUploadAdapter(storage,{prepareImage=prepareAttachmentImage,report=reportActivity,
  createTransport=createCloudflareMediaTransport,fetchImpl=(...args)=>fetch(...args)}={}){
  let session=null,owner=null,controller=null,running=null,timer=null,requested=false;
  let authPaused=new Set();
  // IDs whose save was cancelled after staging. Never cleared: IDs are random
  // and a scan that listed the record before it was discarded must skip it.
  const discarded=new Set();
  const active=(s,o)=>session===s&&owner===o&&storage.mediaSession===s&&String(storage.user?.id||'')===o;
  const changed=(detail=null)=>dispatchMediaSyncEvent(MEDIA_SYNC_EVENTS.CACHE_CHANGED,detail);
  // A reporter must never affect acceptance or scheduling, even if injected.
  const emit=async(o,event)=>{try{return await report(o,event)!==false;}catch{return false;}};
  const activity=(o,node,status,message)=>emit(o,{id:'attachment-upload:'+node.id,title:'Attachment: '+node.name,status,message});
  function stop(){
    clearTimeout(timer);timer=null;controller?.abort();
    globalThis.window?.removeEventListener('online',wake);
    session=null;owner=null;controller=null;running=null;requested=false;authPaused=new Set();
  }
  function start(s,o){
    stop();session=s;owner=String(o);controller=new AbortController();
    globalThis.window?.addEventListener('online',wake);wake();
  }
  function wake(){
    if(!session)return;
    if(running){requested=true;return;}
    requested=false;
    let retry=false;
    const s=session,o=owner,signal=controller.signal;
    const current=()=>active(s,o)&&!signal.aborted;
    clearTimeout(timer);timer=null;
    async function reportTerminal(node,failure){
      if(!current())return;
      const guidance=failure.code==='LOCAL_ATTACHMENT_MISSING'?' Select the original file again.':
        failure.status===426?' Reload the application before replacing this attachment.':
        ' Replace this attachment with a new copy. Your local file is kept.';
      if(await activity(o,node,'error',failure.message+guidance))
        await s.store.markAttachmentFailed(node.id,o,{...failure,reported:true});
    }
    async function fail(node,error){
      if(!current())return;
      const kind=attachmentFailureKind(error);
      if(kind==='cancelled')return;
      if(kind==='terminal'){
        const failure={code:error.code||'ATTACHMENT_REJECTED',message:String(error.message||'Attachment rejected.'),status:error.status||null};
        const record=await s.store.markAttachmentFailed(node.id,o,failure);
        if(current()&&record.kind==='attachment-upload')
          await reportTerminal(node,failure);
      }else if(kind==='authentication'){
        authPaused.add(node.id);
        await activity(o,node,'warning','Sign in again to resume this upload. Your file is saved locally.');
      }else{
        retry=true;
        await activity(o,node,'warning','Upload not completed. Will retry automatically when connected. Your file is saved locally.');
      }
    }
    async function preflightBatch(transport,batch){
      try{
        const result=await transport.preflightMedia({accountId:o,intents:batch.map(x=>x.intent),signal});
        if(!Array.isArray(result?.results)||result.results.length!==batch.length)
          throw Error('Invalid attachment preflight response.');
        return result;
      }catch(error){
        // A malformed batch response does not prove that every file is bad.
        // Isolate a permanent batch-level rejection to each file.
        if(attachmentFailureKind(error)==='terminal'&&batch.length>1){
          const results=[];
          for(const {intent} of batch){
            if(!current())return null;
            try{
              const single=await transport.preflightMedia({accountId:o,intents:[intent],signal});
              results.push(single?.results?.[0]||{status:'error',message:'Invalid preflight response.',httpStatus:503});
            }catch(e){results.push({status:'error',message:e.message,code:e.code,httpStatus:e.status});}
          }
          return {results};
        }
        for(const {node} of batch)await fail(node,error);
        return null;
      }
    }
    async function putAttachmentBlob(node,blob){
      const response=await fetchImpl('/api/attachments/upload/'+encodeURIComponent(node.id),{
        method:'PUT',credentials:'same-origin',signal,body:blob,
        headers:{'Content-Type':'application/octet-stream','X-Attachment-Owner':o,
          'X-Attachment-Name':encodeURIComponent(node.name),'X-Attachment-Size':String(node.size)}
      });
      if(!response.ok){
        let body;try{body=await response.json();}catch{}
        throw uploadError(typeof body?.error==='string'?body.error:'Attachment upload failed ('+response.status+').',response.status,body?.code);
      }
      const receipt=await response.json();
      if(receipt?.id!==node.id||receipt.ready!==true)throw Error('Invalid attachment upload acknowledgement.');
    }
    async function uploadItem(node,preflight){
      if(preflight?.status==='committed'&&preflight.id===node.id&&preflight.ready===true){
        await s.store.markAttachmentSynced(node.id,o);
        changed({kind:'attachment',accountId:o,attachmentId:node.id,status:'synced'});
        if(current())await activity(o,node,'success','Uploaded successfully.');
        return;
      }
      if(preflight?.status!=='upload_required')
        throw uploadError(preflight?.message||'Attachment preflight failed.',preflight?.httpStatus,preflight?.code);
      const blob=await s.store.readBlob(node.id,o);
      if(!current())return;
      if(!blob)throw uploadError('Local attachment bytes are missing.',null,'LOCAL_ATTACHMENT_MISSING');
      await activity(o,node,'processing','Uploading attachment.');
      if(!current()||discarded.has(node.id))return;
      await putAttachmentBlob(node,blob);
      if(!current()||discarded.has(node.id))return;
      await s.store.markAttachmentSynced(node.id,o);
      changed({kind:'attachment',accountId:o,attachmentId:node.id,status:'synced'});
      if(current())await activity(o,node,'success','Uploaded successfully.');
    }
    async function prepareBatch(slice){
      const batch=[];
      for(const record of slice){
        if(!current())return null;
        const node=record.metadata.attachment;
        if(discarded.has(node.id))continue;
        try{
          await activity(o,node,'processing','Preparing upload.');
          const blob=await s.store.readBlob(node.id,o);
          if(!blob)throw uploadError('Local attachment bytes are missing.',null,'LOCAL_ATTACHMENT_MISSING');
          const {digestAlg,digest,size}=await s.store.fingerprintMedia(node.id,o);
          batch.push({node,intent:{type:'attachment',id:node.id,filename:node.name,digestAlg,digest,size}});
        }catch(error){await fail(node,error);}
      }
      return batch;
    }
    const work=(async()=>{
      await s.ready;
      if(!current()||!s.store)return;
      const pending=(await s.store.listMedia(o)).filter(record=>record.kind==='attachment-upload'&&
        record.status!=='synced'&&validAttachmentNode(record.metadata?.attachment));
      // Recover an interrupted report after reload without resurrecting a
      // successfully reported (and possibly dismissed) terminal event.
      for(const record of pending){
        const failure=record.metadata?.attachmentFailure;
        if(failure&&!failure.reported&&current())await reportTerminal(record.metadata.attachment,failure);
      }
      const records=pending.filter(record=>!record.metadata?.attachmentFailure&&!authPaused.has(record.id)&&!discarded.has(record.id));
      if(globalThis.navigator?.onLine===false){
        for(const record of records)if(current())await activity(o,record.metadata.attachment,'waiting','Waiting for internet connection. Your file is saved locally.');
        return;
      }
      const transport=createTransport();
      for(let offset=0;offset<records.length;offset+=20){
        const batch=await prepareBatch(records.slice(offset,offset+20));
        if(!batch||!batch.length||!current())continue;
        const result=await preflightBatch(transport,batch);
        if(!result)continue;
        for(let index=0;index<batch.length;index++){
          if(!current())return;
          const {node}=batch[index];
          if(discarded.has(node.id))continue;
          try{await uploadItem(node,result.results[index]);}
          catch(error){await fail(node,error);}
        }
      }
    })();
    running=work;
    void work.catch(e=>{retry=true;console.warn('Attachment queue recovery:',e.message);}).finally(()=>{
      if(running!==work)return;
      running=null;
      if(active(s,o)){
        if(requested)wake();else if(retry)timer=setTimeout(wake,20000);
      }
    });
  }
  async function prepareAttachmentFile(file,image,{signal,check,s,o}){
    let notices=[];
    const event={id:'image-preparation:'+crypto.randomUUID(),title:'Picture: '+(file.name||'picture')};
    // No persistent source exists until staging. Report only settled outcomes
    // so closing the tab cannot leave an immortal processing activity.
    try{
      if(image){
        const prepared=await prepareImage(file instanceof File?file:new File([file],file.name||'picture',{type:file.type}),{signal});
        check();file=prepared.file;notices=prepared.notices;
      }else{await rejectUnsupportedAnimation(file);check();}
      if(notices.length)await emit(o,{...event,status:'warning',message:notices.join(' ')});
      return {file,notices};
    }catch(error){
      if(!signal.aborted&&active(s,o)&&attachmentFailureKind(error)!=='cancelled')
        await emit(o,{...event,status:'error',message:(error.message||'Picture preparation failed.')+' Select the original or a different picture in the editor.'});
      throw error;
    }
  }
  async function save(file,{signal:callerSignal,onImageNotice}={}){
    const s=session,o=owner;
    if(!s||!active(s,o))throw new Error('Sign in to attach a file.');
    const signal=callerSignal?AbortSignal.any([controller.signal,callerSignal]):controller.signal;
    const check=()=>{
      if(!active(s,o))throw new Error('Account changed.');
      if(signal.aborted)throw Object.assign(Error('File preparation was cancelled.'),{code:'IMAGE_CANCELLED'});
    };
    check();
    if(!(file instanceof Blob)||!file.size)throw Error('Choose a nonempty file.');
    const image=isAttachmentImage(file);
    const prepared=await prepareAttachmentFile(file,image,{signal,check,s,o});
    file=prepared.file;
    const notices=prepared.notices;
    const limit=image?IMAGE_MAX_BYTES:ATTACHMENT_MAX_BYTES;
    if(!file.size||file.size>limit)throw Error('Choose a file no larger than '+(limit/1048576)+' MiB.');
    const node={type:'attachment',id:'attachment:'+crypto.randomUUID(),
      name:String(file.name||'attachment').replace(/[\x00-\x1f\x7f]/g,'_').slice(0,255),
      size:file.size,created_at:Date.now()};
    encodeURIComponent(node.name);
    await s.ready;
    check();
    if(!s.store)throw new Error('Local file storage is unavailable.');
    await s.store.saveLocal({id:node.id,blob:file,owner:o,kind:'attachment-upload',
      metadata:{attachment:node,assetId:node.id,sourceKey:node.id,availableAt:node.created_at}});
    try{check();}catch(error){
      // Cancelled while the write was in flight: the node is never returned, so
      // no document can claim it. Remove it before any queue scan uploads it.
      discarded.add(node.id);
      try{await s.store.discardUnclaimedAttachment(node.id,o);}
      catch(e){console.warn('Cancelled attachment cleanup:',e.message);}
      throw error;
    }
    storage.registerAttachment(node);changed();wake();
    for(const notice of notices)onImageNotice?.(notice);
    return node;
  }
  return {start,stop,save,wake};
}
