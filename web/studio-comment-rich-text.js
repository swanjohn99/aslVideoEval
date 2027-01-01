import {normalizeCommentRichText,commentPlainText,commentAttachments,attachmentMime} from '../shared/classes-data/comment-rich-text.js';
import {attachmentSize,validAttachmentNode,collectAttachmentNodes} from './rich-text-attachment.js';
import {appendRichTextPicture} from './rich-text-picture.js';
import {hasTeachingDescription} from './teaching-description.js';
function attachmentElement(node,{storage,editing=false,onError=()=>{},onChange=()=>{}}={}){
  const chip=document.createElement('span');chip.className='studio-comment-attachment';chip.contentEditable='false';chip.dataset.commentAttachment=JSON.stringify(node);
  const mime=attachmentMime(node.name)||'application/octet-stream';
  const download=document.createElement('button');download.type='button';download.className='quiet small';
  download.textContent='↓ '+node.name+' · '+attachmentSize(node.size);download.disabled=!storage;
  async function blob(){
    if(!storage)throw Error('File storage unavailable.');
    const account=storage.user?.id, data=await storage.attachmentBlob(node);
    if(account!==storage.user?.id)throw Error('Account changed.');
    return data;
  }
  download.onclick=async event=>{
    event.preventDefault();event.stopPropagation();download.disabled=true;
    try{
      const url=URL.createObjectURL(await blob()),link=document.createElement('a');link.href=url;link.download=node.name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
    }catch(error){onError(error.message);}finally{download.disabled=false;}
  };
  // Only full viewer/editor asks for authorized image bytes.
  appendRichTextPicture(chip,node,{mime,load:storage?blob:null,className:'studio-comment-image',download});
  chip.append(download);
  if(editing){
    if(mime.startsWith('image/')&&mime!=='image/svg+xml'){
      const altBtn=document.createElement('button');altBtn.type='button';altBtn.className='quiet small';altBtn.textContent='Alt';
      altBtn.setAttribute('aria-label','Edit alternative text for '+node.name);
      altBtn.onclick=event=>{
        event.preventDefault();event.stopPropagation();
        const current=typeof node.alt==='string'?node.alt:'';
        const next=window.prompt('Alternative text for '+node.name+' (leave blank if decorative):',current);
        if(next===null)return;
        node={...node,alt:next.trim().slice(0,300)};
        chip.dataset.commentAttachment=JSON.stringify(node);
        const img=chip.querySelector('img');if(img)img.alt=node.alt;
        onChange();
      };
      chip.append(altBtn);
    }
    const remove=document.createElement('button');remove.type='button';remove.className='quiet small';remove.textContent='×';remove.setAttribute('aria-label','Remove '+node.name);
    remove.onclick=event=>{event.preventDefault();event.stopPropagation();if(chip.closest('[contenteditable=true]')){chip.remove();onChange();}};
    chip.append(remove);
  }
  return chip;
}

const elements={P:'p',DIV:'p',STRONG:'strong',B:'strong',EM:'em',I:'em',U:'u',UL:'ul',OL:'ol',LI:'li',BR:'br',A:'a'};
function nodesFromDom(parent){
  return [...parent.childNodes].flatMap(node=>{
    if(node.nodeType===3)return [{type:'text',text:node.textContent||''}];
    if(node.nodeType!==1)return [];
    if(node.dataset.commentAttachment)return [JSON.parse(node.dataset.commentAttachment)];
    const type=elements[node.tagName];
    if(type==='br')return [{type}];
    const children=nodesFromDom(node);
    if(!type)return children;
    return [{type,children,...(type==='a'?{href:node.getAttribute('href')}: {})}];
  });
}
// The synthetic opening prompt is read-only legacy data, with a wider
// historical description contract than editable comments. Adapt it to the
// same safe DOM renderer without truncating it to the comment size limit.
const legacyTags=new Set(['p','strong','em','u','ul','ol','li','br']);
const legacyImage=/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+={0,2}$/;
function legacyDescriptionNodes(nodes){
  return (Array.isArray(nodes)?nodes:[]).flatMap(node=>{
    if(!node||typeof node!=='object')return [];
    if(node.type==='text')return [{type:'text',text:String(node.text||'')}];
    if(validAttachmentNode(node))return [node];
    if(node.type==='img')return typeof node.src==='string'&&node.src.length<=100000&&legacyImage.test(node.src)?[{type:'img',src:node.src,...(typeof node.alt==='string'?{alt:node.alt.trim().slice(0,300)}:{})}]:[];
    if(!legacyTags.has(node.type))return [];
    if(node.type==='br')return [{type:'br'}];
    return [{type:node.type,children:legacyDescriptionNodes(node.children)}];
  });
}
export function hasStudioText(item){
  if(!item)return false;
  if(item.is_prompt)return hasTeachingDescription(item.description)||typeof item.description==='string'&&Boolean(item.description.trim());
  if(item.asset_id||(Array.isArray(item.content?.videos)&&item.content.videos.length>0))return false;
  return true;
}
function appendNodes(parent,nodes,options){
  for(const node of nodes){
    if(node.type==='text'){parent.append(document.createTextNode(node.text));continue;}
    if(node.type==='attachment'){parent.append(attachmentElement(node,options));continue;}
    if(node.type==='img'){
      const img=document.createElement('img');img.className='studio-comment-image';img.alt=typeof node.alt==='string'?node.alt:'Inline illustration';img.src=node.src;parent.append(img);continue;
    }
    const el=document.createElement(node.type);
    if(node.type==='a'){el.href=node.href;el.target='_blank';el.rel='noopener noreferrer';}
    if(node.children)appendNodes(el,node.children,options);
    parent.append(el);
  }
}
export function renderCommentRichText(container,item,options={}){
  container.replaceChildren();
  if(item?.is_prompt){
    renderPrompt(container,item,options);
    return;
  }
  try{
    const nodes=Array.isArray(item)?item:(Array.isArray(item?.rich_text)?item.rich_text:null);
    if(nodes){
      appendNodes(container,normalizeCommentRichText(nodes),options);return;
    }
  }catch{}
  container.textContent=String(item?.body||'');
}

function appendPreviewInlineNodes(parent, nodes, attachments) {
  for (const node of nodes) {
    if (node.type === 'text') {
      parent.append(document.createTextNode(node.text));
      continue;
    }
    if (node.type === 'attachment') {
      attachments.push(node.name || 'Attachment');
      continue;
    }
    if (node.type === 'img') {
      attachments.push(node.alt || 'Image');
      continue;
    }
    if (node.type === 'br') {
      parent.append(document.createTextNode(' '));
      continue;
    }
    if (node.type === 'a') {
      const link = document.createElement('a');
      link.href = node.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      if (node.children) appendPreviewInlineNodes(link, node.children, attachments);
      parent.append(link);
      continue;
    }
    if (node.children) {
      if (['p', 'li'].includes(node.type) && parent.childNodes.length > 0) {
        parent.append(document.createTextNode(' '));
      }
      appendPreviewInlineNodes(parent, node.children, attachments);
    }
  }
}

export function renderCommentSidePreview(container, item) {
  container.replaceChildren();
  const wrapper = document.createElement('div');
  wrapper.className = 'studio-comment-preview';
  const textEl = document.createElement('div');
  textEl.className = 'studio-preview-text unit-comment-preview';
  const attachments = [];
  try {
    const nodes = Array.isArray(item) ? item : (Array.isArray(item?.rich_text) ? item.rich_text : null);
    if (nodes) {
      appendPreviewInlineNodes(textEl, normalizeCommentRichText(nodes), attachments);
    } else {
      textEl.textContent = String(item?.body || '');
    }
  } catch {
    textEl.textContent = String(item?.body || '');
  }
  if (textEl.textContent?.trim() || textEl.querySelector('a')) {
    wrapper.append(textEl);
  }
  if (attachments.length) {
    const assetsEl = document.createElement('div');
    assetsEl.className = 'studio-preview-assets';
    for (const label of attachments) {
      const badge = document.createElement('span');
      badge.textContent = `📎 ${label}`;
      assetsEl.append(badge);
    }
    wrapper.append(assetsEl);
  }
  container.append(wrapper);
}
/** @param {{onChange?: (value: any) => void, onError?: (message: string) => void, onPendingChange?: (pending: boolean) => void, storage?: any, canAttach?: () => boolean}} [options] */
export function createCommentEditor({onChange=()=>{},onError=()=>{},onPendingChange=()=>{},storage,canAttach=()=>true}={}){
  const element=document.createElement('div');element.className='studio-rich-comment-editor';
  const toolbar=document.createElement('div');toolbar.className='studio-rich-comment-toolbar';
  const editor=document.createElement('div');editor.className='studio-rich-comment-input';
  editor.contentEditable='true';editor.setAttribute('role','textbox');editor.setAttribute('aria-multiline','true');editor.setAttribute('aria-label','Formatted comment');
  let valid=true, pending=0, epoch=0;
  let disabled=false,preparation=new AbortController();
  const setPending=next=>{
    const wasPending=pending>0;
    pending=Math.max(0,next);
    const isPending=pending>0;
    if(wasPending!==isPending)onPendingChange(isPending);
  };
  const cancelPreparation=()=>{preparation.abort();preparation=new AbortController();setPending(0);};
  const cancelPending=()=>{epoch++;cancelPreparation();};
  function read(){
    const rich_text=normalizeCommentRichText(nodesFromDom(editor));
    const body=commentPlainText(rich_text).trim();if(body.length>5000)throw Error('Comment exceeds 5000 characters.');
    return {body,rich_text};
  }
  function changed(){
    try{const value=read();valid=true;onChange(value);}catch(error){valid=false;onError(error.message);}
  }
  for(const [label,title,command] of [['B','Bold','bold'],['I','Italic','italic'],['U','Underline','underline'],['• List','Bulleted list','insertUnorderedList'],['1. List','Numbered list','insertOrderedList'],['Link','Insert link','createLink']]){
    const button=document.createElement('button');button.type='button';button.className='quiet small';button.textContent=label;button.title=title;button.setAttribute('aria-label',title);
    button.onmousedown=e=>e.preventDefault();
    button.onclick=()=>{
      if(editor.contentEditable!=='true')return;
      let value=null;
      if(command==='createLink'){
        const input=window.prompt('Link URL');if(!input)return;
        try{const url=new URL(input);if(!['https:','http:','mailto:'].includes(url.protocol))throw Error();value=url.href;}catch{onError('Enter a valid link.');return;}
      }
      editor.focus();document.execCommand('styleWithCSS',false,false);document.execCommand(command,false,value);changed();
    };
    toolbar.append(button);
  }
  const captureRange=()=>{const selection=window.getSelection();const range=selection?.rangeCount?selection.getRangeAt(0):null;return range&&editor.contains(range.commonAncestorContainer)?range.cloneRange():null;};
  const options={storage,editing:true,onChange:changed,onError};
  async function insertFiles(files,range=captureRange(),atEpoch=epoch){
    if(atEpoch!==epoch)return;
    if(!storage||disabled||!canAttach()){onError('Attachments are not available here.');return;}
    if(pending){onError('Finish preparing the current files first.');return;}
    const signal=preparation.signal;
    setPending(pending+1);
    changed();
    try{
      for(const file of files){
        if(atEpoch!==epoch||disabled||!canAttach())break;
        const mime=attachmentMime(file.name);
        if(!mime){onError('Choose a picture, PDF or audio file (not video).');continue;}
        if(file.type.startsWith('video/')){onError('Videos must use the video controls.');continue;}
        try{
          const node=await storage.saveAttachment(file,{signal,onImageNotice:message=>{if(atEpoch===epoch&&!signal.aborted)onError(message);}});
          if(atEpoch!==epoch||disabled||!canAttach())break;
          const chip=attachmentElement(node,options);
          if(range&&editor.contains(range.commonAncestorContainer)){range.collapse(false);range.insertNode(chip);range.setStartAfter(chip);range.collapse(true);}
          else editor.append(chip);
          changed();
        }catch(error){if(atEpoch===epoch&&!signal.aborted)onError(error.message);}
      }
    }finally{if(atEpoch===epoch&&signal===preparation.signal){setPending(pending-1);changed();}}
  }
  if(storage){
    const fileInput=document.createElement('input');fileInput.type='file';fileInput.multiple=true;fileInput.hidden=true;
    fileInput.accept='.jpg,.jpeg,.png,.webp,.gif,.pdf,.mp3,.wav,.m4a,.ogg,.oga';
    const attach=document.createElement('button');attach.type='button';attach.dataset.testid='attach-comment-file';attach.className='quiet small';attach.textContent='Attach';attach.title='Insert picture, audio or PDF';
    let range=null,atEpoch=0;
    attach.onmousedown=e=>e.preventDefault();attach.onclick=()=>{if(!disabled&&canAttach()){range=captureRange();atEpoch=epoch;fileInput.click();}};
    fileInput.onchange=()=>{const files=[...fileInput.files];fileInput.value='';void insertFiles(files,range,atEpoch);};
    toolbar.append(attach,fileInput);
  }
  editor.addEventListener('input',changed);
  editor.addEventListener('paste',event=>{event.preventDefault();if(disabled)return;const files=[...event.clipboardData?.files||[]];if(files.length){void insertFiles(files);return;}document.execCommand('insertText',false,event.clipboardData?.getData('text/plain')||'');changed();});
  editor.addEventListener('dragover',event=>{if([...event.dataTransfer?.types||[]].includes('Files'))event.preventDefault();});
  editor.addEventListener('drop',event=>{event.preventDefault();if(!disabled)void insertFiles([...event.dataTransfer?.files||[]]);});
  element.append(toolbar,editor);
  return {element,editor,read,isValid:()=>valid&&!pending,hasPending:()=>pending>0,cancelPending,set(item){epoch++;cancelPreparation();renderCommentRichText(editor,item,options);valid=true;},setDisabled(value){if(value&&!disabled){epoch++;cancelPreparation();}disabled=value;editor.contentEditable=String(!disabled);for(const b of toolbar.children)b.disabled=disabled;}};
}

// Do not commit a document pointing at a newly staged file before R2 confirms it.
export async function ensureCommentAttachmentsReady(storage,nodes){
  const attachments=commentAttachments(nodes);if(!attachments.length)return;
  const session=storage.mediaSession,owner=storage.user?.id;
  if(!session||!owner)throw Error('Sign in to synchronize attachments.');
  await session.ready;
  for(const node of attachments){
    if(owner!==storage.user?.id||session!==storage.mediaSession)throw Error('Account changed.');
    const record=await session.store?.getMedia(node.id,owner);
    if(record?.kind==='attachment-upload'&&record.status!=='synced'){
      storage.attachmentUploads?.wake();
      throw Error('Attachments are still uploading. The local draft is preserved; retry Save when the upload completes.');
    }
  }
}

function renderPrompt(container,item,options) {
  const nodes=legacyDescriptionNodes(item.description);
  const storage=options.storage;
  for(const node of collectAttachmentNodes(nodes))storage?.registerAttachment?.(node);
  appendNodes(container,nodes,{...options,editing:false});
  for(const node of collectAttachmentNodes(nodes)){
    if(storage?.isAutomaticMediaAllowed?.(node.id)&&globalThis.navigator?.onLine!==false)
      void storage.cacheMediaOnDemand(node.id,{automatic:true}).catch(()=>{});
  }
  if(typeof item.description==='string')container.textContent=item.description;
}
