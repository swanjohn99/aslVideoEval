import {validAttachmentNode,collectAttachmentNodes,attachmentSize,imageAttachmentMime} from './rich-text-attachment.js';
import {appendRichTextPicture} from './rich-text-picture.js';
import {isAttachmentImage} from './image-optimization.js';
// Safe, structured rich-text content for reusable teaching Library entries.
// Never persist or render arbitrary HTML: only supported text styles, lists and
// bounded inline JPEG data images are serialized into description_json.
const ELEMENTS = new Map([
  ['P','p'],['DIV','p'],['H2','p'],['H3','p'],['B','strong'],
  ['STRONG','strong'],['I','em'],['EM','em'],['U','u'],['UL','ul'],
  ['OL','ol'],['LI','li'],['BR','br']
]);
const OUTPUT = new Map([...ELEMENTS.values()].map(type=>[type,type]));
const imagePattern = /^data:image\/jpeg;base64,[a-zA-Z0-9+/]+={0,2}$/;
const MAX_DESCRIPTION = 300000;
const MAX_IMAGE = 100000;
const MAX_IMAGES = 6;

function encode(nodes) {
  let count=0, images=0;
  function parse(node,depth=0) {
    if(depth>12 || ++count>3000)throw new Error('Description is too complex.');
    if(node.nodeType===Node.TEXT_NODE)return {type:'text',text:node.textContent||''};
    if(node.nodeType!==Node.ELEMENT_NODE)return null;
    if(node.dataset?.attachment){
      let item;try{item=JSON.parse(node.dataset.attachment);}catch{throw new Error('Invalid attachment.');}
      if(!validAttachmentNode(item))throw new Error('Invalid attachment.');
      return item;
    }
    if(node.tagName==='IMG') {
      const src=node.getAttribute('src')||'';
      if(!imagePattern.test(src)||src.length>MAX_IMAGE)
        throw new Error('Inline images must be JPEG images smaller than 75 KB.');
      if(++images>MAX_IMAGES)throw new Error('Use no more than six inline images.');
      return {type:'img',src};
    }
    const type=ELEMENTS.get(node.tagName);
    const children=[...node.childNodes].map(child=>parse(child,depth+1)).filter(Boolean);
    if(!type)return children;
    if(type==='br')return {type:'br'};
    return {type,children:children.flat()};
  }
  const nodesOut=[...nodes].map(node=>parse(node)).flat().filter(Boolean);
  const serialized=JSON.stringify(nodesOut);
  if(serialized.length>MAX_DESCRIPTION)throw new Error('Description is too large. Remove some images or text.');
  return nodesOut;
}
export function hasTeachingDescription(nodes) {
  return Array.isArray(nodes)&&nodes.some(node=>{
    if(node?.type==='img')return true;
    if(validAttachmentNode(node))return true;
    if(node?.type==='text')return !!node.text?.trim();
    return hasTeachingDescription(node?.children);
  });
}
// Raster pictures display inline; other attachments remain downloads.
function attachmentElement(node,{storage,editing=false,editor,notify=message=>console.warn(message)}={}){
  const chip=document.createElement('span');
  chip.className='rich-text-attachment';chip.contentEditable='false';
  chip.dataset.attachment=JSON.stringify(node);
  const button=document.createElement('button');
  button.type='button';button.className='secondary rich-text-attachment-download';
  button.textContent='↓ '+node.name+' · '+attachmentSize(node.size);
  button.title='Download '+node.name;button.disabled=!storage?.attachmentBlob;
  button.addEventListener('click',async event=>{
    event.preventDefault();event.stopPropagation();button.disabled=true;
    try{
      const account=storage.user?.id,blob=await storage.attachmentBlob(node);
      if(account!==storage.user?.id)throw new Error('Account changed.');
      const url=URL.createObjectURL(blob),link=document.createElement('a');
      link.href=url;link.download=node.name;document.body.append(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
    }catch(error){notify(error.message,true);if(!editing)button.title=error.message;}
    finally{button.disabled=false;}
  });
  const load=storage?.attachmentBlob?async()=>{
    const account=storage.user?.id,blob=await storage.attachmentBlob(node);
    if(account!==storage.user?.id)throw Error('Account changed.');
    return blob;
  }:null;
  appendRichTextPicture(chip,node,{mime:imageAttachmentMime(node.name),load,className:'teaching-description-image',download:button});
  chip.append(button);
  if(editing){
    const remove=document.createElement('button');remove.type='button';remove.className='quiet small rich-text-attachment-remove';
    remove.textContent='×';remove.setAttribute('aria-label','Remove '+node.name);
    remove.addEventListener('click',event=>{
      event.preventDefault();event.stopPropagation();
      if(editor?.contentEditable!=='true')return;
      chip.remove();editor.dispatchEvent(new Event('input',{bubbles:true}));
    });
    chip.append(remove);
  }
  storage?.registerAttachment?.(node);
  return chip;
}
function decode(nodes,options={}) {
  const fragment=document.createDocumentFragment();
  function append(parent,node) {
    if(!node||typeof node!=='object')return;
    if(node.type==='text') {
      parent.append(document.createTextNode(String(node.text||'')));return;
    }
    if(validAttachmentNode(node)){parent.append(attachmentElement(node,options));return;}
    if(node.type==='img') {
      if(!imagePattern.test(node.src||'')||(node.src||'').length>MAX_IMAGE)return;
      const img=document.createElement('img');
      img.src=node.src;img.alt='Inline illustration';
      img.className='teaching-description-image';
      parent.append(img);return;
    }
    if(node.type==='br') {parent.append(document.createElement('br'));return;}
    const tag=OUTPUT.get(node.type);
    if(!tag)return;
    const el=document.createElement(tag);
    for(const child of Array.isArray(node.children)?node.children:[])append(el,child);
    parent.append(el);
  }
  for(const node of Array.isArray(nodes)?nodes:[])append(fragment,node);
  return fragment;
}
// Read-only viewer for the exact node format used in the teacher editors.
// Every element and image source is allowlisted by decode(); never use innerHTML.
export function renderTeachingDescription(container,nodes,{fallback='',storage,notify}={}){
  container.replaceChildren();
  if(hasTeachingDescription(nodes)){
    container.append(decode(nodes,{storage,notify}));
    for(const node of collectAttachmentNodes(nodes)){
      if(storage?.isAutomaticMediaAllowed?.(node.id)&&globalThis.navigator?.onLine!==false)
        void storage.cacheMediaOnDemand(node.id,{automatic:true}).catch(()=>{});
    }
    return true;
  }
  if(typeof fallback==='string' && fallback.trim()){
    container.textContent=fallback;
    return true;
  }
  return false;
}

// Content positioning only: a media slot can be an ordinary player, an entire
// quiz, or the outer shell of a synchronized timed player. Never inspect or
// recreate its descendants. Mounted media is never moved or reparented.
export function placeContentPanel(parent, {nodes = [], present = true, manageVisibility = true} = {}) {
  for (const node of nodes) {
    if (manageVisibility) node.hidden = !present;
    if (present && node.parentElement !== parent) parent.append(node);
  }
}

// Shared read-only layout for a media panel followed by optional rich/plain text.
export function renderVideoTextContent(parent, {
  videoNodes = [], hasVideo = false, manageVideoVisibility = true,
  textSection, textBody = textSection, nodes, fallback = '', storage, notify,
}) {
  placeContentPanel(parent, {nodes: videoNodes, present: hasVideo, manageVisibility: manageVideoVisibility});
  const hasText = renderTeachingDescription(textBody, nodes, {fallback,storage,notify});
  textSection.hidden = !hasText;
  // Existing lesson sections stay mounted for subsequent selections. New,
  // empty assignment descriptions need not be inserted into the DOM at all.
  if (hasText || textSection.parentElement === parent) parent.append(textSection);
  return {hasVideo: !!hasVideo, hasText};
}

// All rich-text surfaces use the same command and image-picker behavior.
export function bindRichTextToolbar({editor,imageInput,formatButtons=[],imageButton,commandFor=button=>button.dataset.richTextFormat,canEdit=()=>true}) {
  const editable=()=>editor.contentEditable==='true'&&canEdit();
  const commands=new Set(['bold','italic','underline','insertUnorderedList','insertOrderedList']);
  for(const button of formatButtons){
    button.addEventListener('mousedown',event=>event.preventDefault());
    button.addEventListener('click',()=>{
      const command=commandFor(button);
      if(button.disabled||!editable()||!commands.has(command))return;
      editor.focus();
      document.execCommand(command,false,null);
      editor.dispatchEvent(new Event('input',{bubbles:true}));
    });
  }
  imageButton?.addEventListener('click',()=>{
    if(!imageButton.disabled&&editable()&&!imageInput.disabled)imageInput.click();
  });
}

export function createTeachingDescriptionEditor({editor, imageInput, onChange, notify, toolbar, storage, onPendingChange}) {
  if(toolbar)bindRichTextToolbar({editor,imageInput,...toolbar});
  let currentId=null, saved=null, uploadInProgress=false, selectionEpoch=0, preparation=new AbortController();
  const setPending=next=>{
    const pending=Boolean(next);
    if(uploadInProgress===pending)return;
    uploadInProgress=pending;
    onPendingChange?.(pending);
  };
  const cancelPreparation=()=>{preparation.abort();preparation=new AbortController();setPending(false);};
  const cancelPending=()=>{selectionEpoch++;cancelPreparation();};
  const decodeForEditor=nodes=>decode(nodes,{storage,editing:true,editor,notify});
  const value=()=>encode(editor.childNodes);
  function flush() {
    if(uploadInProgress)return false;
    if(!currentId || editor.contentEditable==='false')return true;
    try {onChange(currentId,value());return true;}
    catch(error){notify(error.message,true);return false;}
  }
  function select(id,description) {
    if(id===currentId)return;
    // Capture the old document before switching identity. Publishing that edit
    // can synchronously re-render the library; set the new identity first so
    // a re-entrant render cannot recursively flush the old editor forever.
    const previousId=currentId;
    let previousDescription=null;
    clearTimeout(saved);
    if(previousId) {
      try {previousDescription=value();}
      catch(error){notify(error.message,true);}
    }
    currentId=id||null;selectionEpoch++;cancelPreparation();
    editor.replaceChildren();
    if(id && Array.isArray(description))editor.append(decodeForEditor(description));
    editor.contentEditable=String(!!id);
    editor.classList.toggle('is-disabled',!id);
    editor.dataset.empty=id?'false':'true';
    if(previousId&&previousDescription!==null) {
      try {onChange(previousId,previousDescription);}
      catch(error){notify(error.message,true);}
    }
  }
  function restore(id,description) {
    if(currentId!==id)return;
    selectionEpoch++;cancelPreparation();
    clearTimeout(saved);
    editor.replaceChildren();
    if(Array.isArray(description))editor.append(decodeForEditor(description));
  }
  function get() {if(uploadInProgress)throw Error('Files are still being prepared. Finish preparation before saving.');return value();}
  const schedule=()=>{
    if(!currentId||uploadInProgress||editor.contentEditable==='false')return;
    clearTimeout(saved);
    saved=setTimeout(flush,650);
  };
  editor.addEventListener('input',schedule);
  editor.addEventListener('blur',()=>{clearTimeout(saved);flush();});
  editor.addEventListener('paste',event=>{
    const files=[...event.clipboardData?.items||[]]
      .filter(part=>part.kind==='file')
      .map(part=>part.getAsFile()).filter(Boolean);
    event.preventDefault();
    if(editor.contentEditable==='false')return;
    if(files.length)void insertDroppedFiles(files);
    else document.execCommand('insertText',false,event.clipboardData?.getData('text/plain')||'');
  });
  editor.addEventListener('drop',event=>{
    const files=[...event.dataTransfer?.files||[]];
    if(!files.length)return;
    event.preventDefault();
    if(editor.contentEditable!=='false')void insertDroppedFiles(files);
  });
  editor.addEventListener('dragover',event=>{
    if([...event.dataTransfer?.types||[]].includes('Files'))event.preventDefault();
  });
  function captureRange(){
    const selection=window.getSelection();
    const range=selection?.rangeCount?selection.getRangeAt(0):null;
    return range&&editor.contains(range.commonAncestorContainer)?range.cloneRange():null;
  }
  const mayAttach=()=>!!currentId&&editor.contentEditable==='true'&&(!toolbar?.canEdit||toolbar.canEdit());
  async function insertAttachments(files,range=captureRange(),epoch=selectionEpoch){
    if(epoch!==selectionEpoch||!mayAttach()||!files.length)return;
    if(uploadInProgress){notify('Finish preparing the current files first.',true);return;}
    if(!storage?.saveAttachment){notify('File attachments require cloud storage.',true);return;}
    const signal=preparation.signal;
    setPending(true);clearTimeout(saved);
    try{
      for(const file of files){
        if(epoch!==selectionEpoch||!mayAttach()||signal.aborted)return;
        try{
          const node=await storage.saveAttachment(file,{signal,onImageNotice:message=>{if(epoch===selectionEpoch&&!signal.aborted)notify(message,false);}});
          if(epoch!==selectionEpoch||!mayAttach()||signal.aborted)return;
          const chip=attachmentElement(node,{storage,editing:true,editor,notify});
          if(range&&editor.contains(range.commonAncestorContainer)){
            range.collapse(false);range.insertNode(chip);range.setStartAfter(chip);range.collapse(true);
            const selection=window.getSelection();selection?.removeAllRanges();selection?.addRange(range);
          }else editor.append(chip);
        }catch(error){if(epoch===selectionEpoch&&!signal.aborted)notify(error.message,true);}
      }
    }finally{
      if(epoch===selectionEpoch&&signal===preparation.signal){
        setPending(false);
        editor.dispatchEvent(new Event('input',{bubbles:true}));
        clearTimeout(saved);flush();
      }
    }
  }
  function insertDroppedFiles(files){return insertAttachments(files);}
  if(storage?.saveAttachment&&imageInput?.parentElement){
    const parent=imageInput.parentElement;
    for(const old of parent.querySelectorAll('[data-attachment-control]'))old.remove();
    const button=document.createElement('button'),input=document.createElement('input');
    button.type='button';button.className='secondary';button.textContent='Attach file';button.dataset.attachmentControl='true';
    input.type='file';input.multiple=true;input.hidden=true;input.dataset.attachmentControl='true';
    parent.append(button,input);
    let range=null,epoch=0;
    button.addEventListener('mousedown',event=>event.preventDefault());
    button.addEventListener('click',()=>{
      if(!mayAttach())return;
      range=captureRange();epoch=selectionEpoch;input.click();
    });
    input.addEventListener('change',()=>{
      const files=[...input.files||[]];input.value='';
      void insertAttachments(files,range,epoch);
    });
    if(typeof MutationObserver==='function'){
      const update=()=>{button.disabled=!mayAttach();};
      new MutationObserver(update).observe(editor,{attributes:true,attributeFilter:['contenteditable']});
      update();
    }
  }
  async function insertImages(files){
    const images=files.filter(isAttachmentImage);
    if(images.length!==files.length)notify('Choose a picture file.',true);
    await insertAttachments(images);
  }
  imageInput.addEventListener('change',()=>{
    const files=[...imageInput.files||[]];imageInput.value='';
    if(files.length)void insertImages(files);
  });
  return {select,get,flush,restore,insertImages,hasPending:()=>uploadInProgress,cancelPending};
}
