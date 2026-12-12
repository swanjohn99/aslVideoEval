// File transport adapter for the existing account-scoped IndexedDB media store.
// Video workflows retain their manifest and replacement semantics; arbitrary
// attachments have immutable IDs and need no video probing or thumbnails.
import {attachmentUploadMaxBytes,validAttachmentNode} from './rich-text-attachment.js';
import {optimizeAttachmentImage} from './image-optimization.js';
export function createAttachmentUploadAdapter(storage){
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
      for(const record of await s.store.listMedia(o)){
        if(!active(s,o)||signal.aborted)return;
        if(record.kind!=='attachment-upload'||record.status==='synced'||!validAttachmentNode(record.metadata?.attachment))continue;
        const node=record.metadata.attachment;
        try{
          await s.trackUpload(async()=>{
            if(!active(s,o))throw new Error('Account changed.');
            const response=await fetch('/api/rich-text-attachments/'+encodeURIComponent(node.id),{
              method:'PUT',credentials:'same-origin',signal,body:record.blob,
              headers:{'Content-Type':'application/octet-stream','X-Attachment-Owner':o,
                'X-Attachment-Name':encodeURIComponent(node.name),'X-Attachment-Size':String(node.size)}
            });
            if(!response.ok)throw new Error('Attachment upload failed ('+response.status+'). It remains saved locally.');
            if(!active(s,o)||signal.aborted)return;
            await s.store.markAttachmentSynced(node.id,o);changed();
          },{name:node.name,type:'attachment'});
        }catch(e){if(!signal.aborted){retry=true;console.warn('Attachment synchronization will retry:',e.message);}}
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
  async function save(file,{onImageNotice}={}){
    const s=session,o=owner;
    if(!s||!active(s,o))throw new Error('Sign in to attach a file.');
    if(!(file instanceof Blob)||!file.size)throw new Error('Choose a nonempty file.');
    let notice;
    file=await optimizeAttachmentImage(file,{onNotice:message=>{notice=message;}});
    if(!active(s,o))throw new Error('Account changed.');
    const limit=attachmentUploadMaxBytes(file.name);
    if(file.size>limit)throw new Error('Choose a file no larger than '+(limit/1048576)+' MiB.');
    const node={type:'attachment',id:'attachment:'+crypto.randomUUID(),
      name:String(file.name||'attachment').replace(/[\x00-\x1f\x7f]/g,'_').slice(0,255),
      size:file.size,created_at:Date.now()};
    // Reject invalid Unicode names before committing a file that cannot upload.
    encodeURIComponent(node.name);
    await s.ready;
    if(!active(s,o)||!s.store)throw new Error('Local file storage is unavailable.');
    await s.store.saveLocal({id:node.id,blob:file,owner:o,kind:'attachment-upload',
      metadata:{attachment:node,assetId:node.id,sourceKey:node.id,availableAt:node.created_at}});
    if(!active(s,o))throw new Error('Account changed. The file remains in its original local account.');
    storage.registerAttachment(node);changed();wake();
    if(notice)onImageNotice?.(notice);
    return node;
  }
  return {start,stop,save,wake};
}
