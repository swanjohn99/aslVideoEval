// File transport adapter for the existing account-scoped IndexedDB media store.
// Video workflows retain their manifest and replacement semantics; arbitrary
// attachments have immutable IDs and need no video probing or thumbnails.
import {ATTACHMENT_MAX_BYTES,IMAGE_MAX_BYTES,validAttachmentNode} from './rich-text-attachment.js';
import {createCloudflareMediaTransport} from './cloudflare-media-transport.js';
import {prepareAttachmentImage} from './image-optimization-client.js';
import {isAttachmentImage,rejectUnsupportedAnimation} from './image-optimization.js';
export function createAttachmentUploadAdapter(storage,{prepareImage=prepareAttachmentImage}={}){
  let session=null,owner=null,controller=null,running=null,timer=null,requested=false;
  const active=(s,o)=>session===s&&owner===o&&storage.mediaSession===s&&String(storage.user?.id||'')===o;
  const changed=()=>globalThis.window?.dispatchEvent(new Event('still-media-cache-changed'));
  function stop(){
    clearTimeout(timer);timer=null;controller?.abort();
    globalThis.window?.removeEventListener('online',wake);
    session=null;owner=null;controller=null;running=null;requested=false;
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
    clearTimeout(timer);timer=null;
    const work=(async()=>{
      await s.ready;
      if(!active(s,o)||!s.store||globalThis.navigator?.onLine===false)return;
      const records=(await s.store.listMedia(o)).filter(record=>record.kind==='attachment-upload'&&
        record.status!=='synced'&&validAttachmentNode(record.metadata?.attachment));
      const transport=createCloudflareMediaTransport();
      for(let offset=0;offset<records.length;offset+=20){
        const batch=[];
        for(const record of records.slice(offset,offset+20)){
          if(!active(s,o)||signal.aborted)return;
          const node=record.metadata.attachment;
          try{
            const {digestAlg,digest,size}=await s.store.fingerprintMedia(node.id,o);
            batch.push({node,intent:{type:'attachment',id:node.id,filename:node.name,digestAlg,digest,size}});
          }catch(error){retry=true;console.warn('Attachment fingerprint will retry:',error.message);}
        }
        if(!batch.length)continue;
        if(!active(s,o)||signal.aborted)return;
        const result=await transport.preflightMedia({accountId:o,intents:batch.map(x=>x.intent),signal});
        if(!Array.isArray(result?.results)||result.results.length!==batch.length)
          throw new Error('Invalid attachment preflight response.');
        for(let index=0;index<batch.length;index++){
          if(!active(s,o)||signal.aborted)return;
          const {node}=batch[index],preflight=result.results[index];
          try{
            await s.trackUpload(async()=>{
              if(!active(s,o)||signal.aborted)throw new Error('Account changed.');
              if(preflight?.status==='committed'&&preflight.id===node.id&&preflight.ready===true){
                await s.store.markAttachmentSynced(node.id,o);changed();return;
              }
              if(preflight?.status!=='upload_required')
                throw new Error(preflight?.message||'Attachment preflight failed.');
              const blob=await s.store.readBlob(node.id,o);
              if(!blob||!active(s,o)||signal.aborted)throw new Error('Local attachment unavailable or account changed.');
              const response=await fetch('/api/attachments/upload/'+encodeURIComponent(node.id),{
                method:'PUT',credentials:'same-origin',signal,body:blob,
                headers:{'Content-Type':'application/octet-stream','X-Attachment-Owner':o,
                  'X-Attachment-Name':encodeURIComponent(node.name),'X-Attachment-Size':String(node.size)}
              });
              if(!response.ok)throw new Error('Attachment upload failed ('+response.status+'). It remains saved locally.');
              if(!active(s,o)||signal.aborted)return;
              await s.store.markAttachmentSynced(node.id,o);changed();
            },{name:node.name,type:'attachment',activityId:'attachment:'+node.id,automaticRetry:true});
          }catch(e){if(!signal.aborted){retry=true;console.warn('Attachment synchronization will retry:',e.message);}}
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
    let notices=[];
    if(image){
      const prepared=await prepareImage(file instanceof File?file:new File([file],file.name||'picture',{type:file.type}),{signal});
      check();
      file=prepared.file;notices=prepared.notices;
    }else{
      // A misleading name/MIME must not bypass the animation restriction.
      await rejectUnsupportedAnimation(file);check();
    }
    const limit=image?IMAGE_MAX_BYTES:ATTACHMENT_MAX_BYTES;
    if(!file.size||file.size>limit)throw Error('Choose a file no larger than '+(limit/1048576)+' MiB.');
    const node={type:'attachment',id:'attachment:'+crypto.randomUUID(),
      name:String(file.name||'attachment').replace(/[\x00-\x1f\x7f]/g,'_').slice(0,255),
      size:file.size,created_at:Date.now()};
    // Reject invalid Unicode names before committing a file that cannot upload.
    encodeURIComponent(node.name);
    await s.ready;
    check();
    if(!s.store)throw new Error('Local file storage is unavailable.');
    await s.store.saveLocal({id:node.id,blob:file,owner:o,kind:'attachment-upload',
      metadata:{attachment:node,assetId:node.id,sourceKey:node.id,availableAt:node.created_at}});
    if(!active(s,o))throw new Error('Account changed. The file remains in its original local account.');
    check();
    storage.registerAttachment(node);changed();wake();
    for(const notice of notices)onImageNotice?.(notice);
    return node;
  }
  return {start,stop,save,wake};
}
