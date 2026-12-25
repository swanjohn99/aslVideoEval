import {importArchiveKey,writeClassArchive,inspectClassArchive} from './class-archive-format.js';
import {isAttachmentId} from './rich-text-attachment.js';

const root='/api/classes-data/student';
const fallbackLimit=256*1024*1024;
const filename=title=>String(title||'Class').replace(/[^\p{L}\p{N} ._-]/gu,'_').trim().slice(0,120)||'Class';
export async function archiveRequest(path,options={}){
  const response=await fetch(path,{credentials:'same-origin',cache:'no-store',...options});
  let value;try{value=await response.json();}catch{}
  if(!response.ok)throw Error(value?.error?.message||value?.error||'Archive service is unavailable. Try again when connected.');
  return value;
}
async function accountKey(ownerId,signal){
  const result=await archiveRequest(root+'/archives/key',{signal});
  if(result?.account_id!==ownerId)throw Error('Account changed. Sign in again.');
  return importArchiveKey(result.key);
}
async function authorize(id,signal){
  const path=isAttachmentId(id)?'/api/attachments/permission/'+encodeURIComponent(id):'/api/media/cached/'+encodeURIComponent(id)+'/permission';
  return archiveRequest(path,{signal});
}
async function networkBlob(id,signal){
  const response=await fetch('/media/'+encodeURIComponent(id),{credentials:'same-origin',cache:'no-store',signal});
  if(!response.ok)throw Error('A file in this class is no longer available. Archive was not completed.');
  return response.blob();
}
async function submitEnvelope(action,envelope,{completion,mediaDigest,signal}={}){
  const result=await archiveRequest(root+'/archives/'+action,{method:'POST',signal,
    headers:{'Content-Type':'application/json','X-Archive-Signature':envelope.signature,
      ...(completion?{'X-Archive-Completion':completion}:{}),
      ...(mediaDigest?{'X-Archive-Media-Digest':mediaDigest}:{})},body:envelope.payload});
  return result;
}
function triggerDownload(blob,name){
  const url=URL.createObjectURL(blob),link=document.createElement('a');
  link.href=url;link.download=name;link.hidden=true;document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60_000);
}
function assertOwner(ownerId,getAccountId){
  if(String(getAccountId?.()||'')!==ownerId)throw Error('Account changed. Sign in again.');
}

// Must be invoked from the actual Export button gesture so Chromium can open
// the streaming save picker before any asynchronous network operations.
export async function exportClassArchive({ownerId,getAccountId,classId,title,includeInstructions,storage=null,onProgress,signal}){
  assertOwner(ownerId,getAccountId);
  const name=filename(title)+'.clipresponse';
  let writer,parts=[],bytes=0;
  try{
    if(typeof globalThis.showSaveFilePicker==='function'){
      const handle=await globalThis.showSaveFilePicker({suggestedName:name,types:[{description:'ClipResponse archive',accept:{'application/octet-stream':['.clipresponse']}}]});
      writer=await handle.createWritable();
    }
    const sink=writer||{async write(data){
      bytes+=data.byteLength;
      if(bytes>fallbackLimit)throw Error('This archive is larger than this browser can safely save. Use Chrome or Edge with the file save picker.');
      parts.push(new Blob([data]));
    }};
    const key=await accountKey(ownerId,signal);
    const envelope=await archiveRequest(root+'/classes/'+encodeURIComponent(classId)+'/archive-manifest?instructions='+(includeInstructions?'1':'0'),{signal});
    const manifest=await writeClassArchive({sink,key,envelope,ownerId,signal,onProgress,
      authorize:async id=>{assertOwner(ownerId,getAccountId);return authorize(id,signal);},
      loadBlob:async id=>{
        assertOwner(ownerId,getAccountId);
        // Studio shares its existing versioned, fingerprint-aware playback cache.
        // Classes page uses the same protected media route without importing a
        // live Studio controller. Both paths verify the bytes in the writer.
        return storage?.user?.id===ownerId&&storage.videoBlob?storage.videoBlob(id):networkBlob(id,signal);
      },
      finalize:async (value,mediaDigest)=>{
        assertOwner(ownerId,getAccountId);
        return (await submitEnvelope('finalize',value,{mediaDigest,signal})).completion;
      }
    });
    assertOwner(ownerId,getAccountId);
    if(signal?.aborted)throw new DOMException('Archive operation canceled.','AbortError');
    if(writer){await writer.close();writer=null;}
    else triggerDownload(new Blob(parts,{type:'application/octet-stream'}),name);
    return {name,manifest};
  }catch(e){await writer?.abort().catch(()=>{});throw e;}
  finally{parts=[];}
}
export async function importClassArchive({file,ownerId,getAccountId,onProgress,signal,store}){
  assertOwner(ownerId,getAccountId);
  const key=await accountKey(ownerId,signal);
  const verified=await inspectClassArchive({file,key,ownerId,onProgress,signal,verify:async (envelope,completion,mediaDigest)=>{
    assertOwner(ownerId,getAccountId);
    const result=await submitEnvelope('verify',envelope,{completion,mediaDigest,signal});
    if(result?.valid!==true||result?.account_id!==ownerId)throw Error('Archive could not be verified for this account.');
  }});
  assertOwner(ownerId,getAccountId);
  if(signal?.aborted)throw new DOMException('Archive operation canceled.','AbortError');
  return store.save({file,key,...verified});
}
const el=(tag,cls='',text='')=>{const n=document.createElement(tag);if(cls)n.className=cls;n.textContent=text;return n;};
const button=(label,fn,cls='quiet')=>{const b=el('button',cls,label);b.type='button';b.addEventListener('click',fn);return b;};

// Shared export dialog for Classes and Studio. No draft/cache state is exported.
export function openClassArchiveExport({course,ownerId,getAccountId,storage=null}){
  if(!course?.id)return;
  assertOwner(ownerId,getAccountId);
  const dialog=el('dialog','class-archive-export-dialog');
  dialog.setAttribute('aria-label','Export your work');
  const heading=el('div','dialog-heading');heading.append(el('h2','','Export your work'));
  const close=button('Close',()=>dialog.close(),'quiet small');heading.append(close);
  const title=el('strong','',course.title||course.name);
  const note=el('p','','Save your accepted submissions, personal comments and returned feedback as a permanent read-only archive. You will need your original account to import it.');
  const option=el('label','checkbox'),check=el('input');check.type='checkbox';check.checked=false;
  option.append(check,el('span','','Include teacher instructional content'));option.hidden=true;
  const restriction=el('p','muted',option.hidden?'Teacher instructional content is not included.':'Teacher materials are for your authorized personal educational use. Do not redistribute content belonging to others without permission.');
  const confirm=el('label','checkbox'),ack=el('input');ack.type='checkbox';confirm.append(ack,el('span','','I understand that downloaded instructional material does not transfer copyright or permission to redistribute.'));
  confirm.hidden=option.hidden||!check.checked;
  const progress=el('p','class-archive-status');progress.setAttribute('role','status');progress.setAttribute('aria-live','polite');
  const footer=el('div','dialog-footer');let controller=null;
  const start=button('Export archive',async()=>{
    if(controller)return;
    controller=new AbortController();start.disabled=true;check.disabled=true;ack.disabled=true;close.textContent='Cancel';
    progress.textContent='Preparing your archive…';
    try{
      const result=await exportClassArchive({ownerId,getAccountId,classId:course.id,title:title.textContent,
        includeInstructions:!option.hidden&&check.checked,storage,signal:controller.signal,
        onProgress:p=>{progress.textContent='Saving files: '+p.done+' of '+p.total;}});
      progress.textContent=result.name+' saved. Keep a backup of this file.';
    }catch(e){progress.textContent=e.name==='AbortError'?'Export canceled.':e.message;}
    finally{controller=null;check.disabled=false;ack.disabled=false;close.textContent='Close';sync();}
  },'primary');
  function sync(){confirm.hidden=option.hidden||!check.checked;start.disabled=!!controller||(!confirm.hidden&&!ack.checked);}
  check.addEventListener('change',sync);ack.addEventListener('change',sync);sync();
  footer.append(start);dialog.append(heading,title,note,option,restriction,confirm,progress,footer);
  dialog.addEventListener('keydown',e=>e.stopPropagation());
  dialog.addEventListener('close',()=>{controller?.abort();dialog.remove();},{once:true});
  document.body.append(dialog);dialog.showModal();
  // Personal-work export is immediately usable, even if this policy request fails.
  if(course.allow_content_export===true){
    void archiveRequest(root+'/archives/policy').then(policy=>{
      if(!dialog.open||controller||progress.textContent||policy?.teacher_content_enabled!==true)return;
      option.hidden=false;check.checked=true;
      restriction.textContent='Teacher materials are for your authorized personal educational use. Do not redistribute content belonging to others without permission.';
      sync();
    }).catch(()=>{});
  }
  return dialog;
}
