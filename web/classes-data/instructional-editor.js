import {id,canonicalJson} from '../../shared/classes-data/contracts.js';
import {bindRichTextToolbar} from '../teaching-description.js';

const el=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
const button=(text,fn)=>{const b=el('button',text);b.type='button';b.className='secondary';b.onclick=fn;return b;};
const field=(label,input)=>{const l=el('label',label);l.append(input);return l;};
const tagFor={paragraph:'p',bulletList:'ul',orderedList:'ol',listItem:'li',blockquote:'blockquote',codeBlock:'pre',hardBreak:'br',horizontalRule:'hr'};
const typeFor={P:'paragraph',DIV:'paragraph',UL:'bulletList',OL:'orderedList',LI:'listItem',BLOCKQUOTE:'blockquote',PRE:'codeBlock',BR:'hardBreak',HR:'horizontalRule'};
const markFor={B:'bold',STRONG:'bold',I:'italic',EM:'italic',U:'underline',S:'strike',STRIKE:'strike',CODE:'code',SUB:'subscript',SUP:'superscript'};
const tagForMark={bold:'strong',italic:'em',underline:'u',strike:'s',code:'code',subscript:'sub',superscript:'sup'};
// One instructional content editor for lessons and assignments. Media in the
// isolated preview are references, never arbitrary URLs or actual R2 uploads.
export function createInstructionalEditor(item){
  const root=el('section');root.className='class-settings-section classes2-instructional-editor';root.dataset.editorSection='instructional';
  root.append(el('h3','Instructional content'));
  const video=el('input');video.value=item.asset_id??'';video.placeholder='Existing synthetic asset ID';
  const frame=el('div');frame.className='unit-lesson-video-frame classes2-video-placeholder';
  const status=el('p',video.value?'Synthetic video reference attached':'No video attached');status.setAttribute('role','status');frame.append(status);
  video.addEventListener('input',()=>{status.textContent=video.value.trim()?'Synthetic video reference attached':'No video attached';});
  const actions=el('div');actions.className='unit-lesson-video-actions';
  for(const label of ['Record','Upload']){const b=button(label,()=>{});b.disabled=true;b.title='Media integration is not connected in Classes 2';actions.append(b);}
  const remove=button('Remove video',()=>{video.value='';status.textContent='No video attached';});actions.append(remove);
  root.append(frame,actions,field('Video reference (optional)',video),el('p','Synthetic asset references only. Actual recording, upload and playback are not connected.'));
  const original=item.description??null;
  if(original!==null&&typeof original!=='string'&&(original.type!=='doc'||!Array.isArray(original.content))){
    root.append(el('p','Legacy formatted content is retained unchanged. Conversion to the structured document is not connected.'));
    return {element:root,changedPatch:()=>videoPatch()};
  }
  function videoPatch(){
    const value=video.value.trim()||null;if(value!==null)id(value,'video asset ID');
    return value===(item.asset_id??null)?{}:{asset_id:value};
  }
  const editor=el('div');editor.contentEditable='true';editor.className='classes2-rich-text';
  editor.setAttribute('role','textbox');editor.setAttribute('aria-label','Formatted text');editor.setAttribute('aria-multiline','true');
  const tokens=new WeakMap(),originalNodes=new WeakMap();
  function chip(node){
    const token=el('span');token.contentEditable='false';token.className='rich-text-attachment';
    const label=node.attrs?.filename||node.attrs?.asset_id||node.type;
    token.textContent='['+node.type+': '+label+']';tokens.set(token,structuredClone(node));return token;
  }
  function render(node){
    if(!node||typeof node!=='object'||Array.isArray(node))return chip({type:'unknown'});
    if(node.type==='text'){
      if(typeof node.text!=='string'||(node.marks!=null&&!Array.isArray(node.marks))||(node.marks||[]).some(m=>!m||!Object.hasOwn(tagForMark,m.type)||Object.keys(m).some(k=>k!=='type'))||Object.keys(node).some(k=>!['type','text','marks'].includes(k)))return chip(node);
      let result=document.createTextNode(node.text);
      for(const mark of node.marks||[]){const wrap=el(tagForMark[mark.type]);wrap.append(result);result=wrap;}return result;
    }
    const tag=node.type==='heading'&&Number.isInteger(node.attrs?.level)&&node.attrs.level>=1&&node.attrs.level<=6?'h'+node.attrs.level:Object.hasOwn(tagFor,node.type)?tagFor[node.type]:null;
    if(!tag||(node.content!=null&&!Array.isArray(node.content)))return chip(node);
    const element=el(tag);originalNodes.set(element,structuredClone(node));
    if(node.type==='orderedList'&&Number.isSafeInteger(node.attrs?.start))element.start=node.attrs.start;
    for(const child of node.content||[])element.append(render(child));
    return element;
  }
  if(typeof original==='string'){const p=el('p',original);editor.append(p);}
  else for(const child of original?.content||[])editor.append(render(child));
  function encode(node,marks=[]){
    if(tokens.has(node))return [structuredClone(tokens.get(node))];
    if(node.nodeType===Node.TEXT_NODE)return node.textContent?[{type:'text',text:node.textContent,...(marks.length?{marks:marks.map(type=>({type}))}:{})}]:[];
    if(node.nodeType!==Node.ELEMENT_NODE)return [];
    const mark=markFor[node.tagName];
    if(mark)return [...node.childNodes].flatMap(n=>encode(n,[...new Set([...marks,mark])]));
    const heading=/^H[1-6]$/.test(node.tagName),type=heading?'heading':typeFor[node.tagName];
    const content=[...node.childNodes].flatMap(n=>encode(n,marks));
    if(!type)return content;
    const before=originalNodes.get(node)||{};
    if(type==='hardBreak'||type==='horizontalRule')return [{...before,type}];
    return [{...before,type,...(heading?{attrs:{...before.attrs,level:Number(node.tagName[1])}}:type==='orderedList'&&node.start!==1?{attrs:{...before.attrs,start:node.start}}:{}),content}];
  }
  function doc(){
    const nodes=[...editor.childNodes].flatMap(n=>encode(n)),content=[];
    let inline=[];
    const flush=()=>{if(inline.length){content.push({type:'paragraph',content:inline});inline=[];}};
    for(const node of nodes){if(node.type==='text'||node.type==='hardBreak')inline.push(node);else{flush();content.push(node);}}flush();
    return {...(original?.type==='doc'?original:{}),type:'doc',content};
  }
  const baseline=canonicalJson(doc());
  const toolbar=el('div');toolbar.className='classes2-format-toolbar';
  const formatButtons=[['Bold','bold'],['Italic','italic'],['Underline','underline'],['Bullets','insertUnorderedList'],['Numbered list','insertOrderedList']].map(([label,command])=>{
    const b=button(label,()=>{});b.dataset.richTextFormat=command;toolbar.append(b);return b;
  });
  bindRichTextToolbar({editor,formatButtons});
  function insertAsset(type){
    const value=prompt('Existing synthetic '+type+' asset ID');if(value===null||!value.trim())return;
    try{id(value.trim(),'asset ID');}catch(error){alert(error.message);return;}
    const attrs={asset_id:value.trim()};
    if(type==='attachment'){const filename=prompt('Display filename (optional)');if(filename)attrs.filename=filename;}
    editor.append(chip({type,attrs}));editor.focus();
  }
  toolbar.append(button('Image reference',()=>insertAsset('image')),button('Attachment reference',()=>insertAsset('attachment')));
  editor.addEventListener('paste',event=>{event.preventDefault();document.execCommand('insertText',false,event.clipboardData?.getData('text/plain')||'');});
  editor.addEventListener('drop',event=>event.preventDefault());
  root.append(el('h4','Formatted text'),toolbar,editor);
  return {element:root,changedPatch(){
    const patch=videoPatch(),next=doc();
    if(canonicalJson(next)!==baseline)patch.description=next;
    return patch;
  }};
}
