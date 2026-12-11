import {normalizeCommentRichText,commentPlainText,commentPreview} from '../shared/classes-data/comment-rich-text.js';
export {commentPreview};
const elements={P:'p',DIV:'p',STRONG:'strong',B:'strong',EM:'em',I:'em',U:'u',UL:'ul',OL:'ol',LI:'li',BR:'br',A:'a'};
function nodesFromDom(parent){
  return [...parent.childNodes].flatMap(node=>{
    if(node.nodeType===3)return [{type:'text',text:node.textContent||''}];
    if(node.nodeType!==1)return [];
    const type=elements[node.tagName];
    if(type==='br')return [{type}];
    const children=nodesFromDom(node);
    if(!type)return children;
    return [{type,children,...(type==='a'?{href:node.getAttribute('href')}: {})}];
  });
}
function appendNodes(parent,nodes){
  for(const node of nodes){
    if(node.type==='text'){parent.append(document.createTextNode(node.text));continue;}
    const el=document.createElement(node.type);
    if(node.type==='a'){el.href=node.href;el.target='_blank';el.rel='noopener noreferrer';}
    if(node.children)appendNodes(el,node.children);
    parent.append(el);
  }
}
export function renderCommentRichText(container,item){
  container.replaceChildren();
  try{
    if(Array.isArray(item?.rich_text)){
      appendNodes(container,normalizeCommentRichText(item.rich_text));return;
    }
  }catch{}
  container.textContent=String(item?.body||'');
}
export function createCommentEditor({onChange=()=>{},onError=()=>{}}={}){
  const element=document.createElement('div');element.className='studio-rich-comment-editor';
  const toolbar=document.createElement('div');toolbar.className='studio-rich-comment-toolbar';
  const editor=document.createElement('div');editor.className='studio-rich-comment-input';
  editor.contentEditable='true';editor.setAttribute('role','textbox');editor.setAttribute('aria-multiline','true');editor.setAttribute('aria-label','Formatted comment');
  let valid=true;
  function read(){
    const rich_text=normalizeCommentRichText(nodesFromDom(editor));
    return {body:commentPlainText(rich_text).trim(),rich_text};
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
      editor.focus();document.execCommand(command,false,value);changed();
    };
    toolbar.append(button);
  }
  editor.addEventListener('input',changed);
  editor.addEventListener('paste',event=>{event.preventDefault();document.execCommand('insertText',false,event.clipboardData?.getData('text/plain')||'');changed();});
  editor.addEventListener('drop',event=>event.preventDefault());
  element.append(toolbar,editor);
  return {element,editor,read,isValid:()=>valid,set(item){renderCommentRichText(editor,item);valid=true;},setDisabled(disabled){editor.contentEditable=String(!disabled);for(const b of toolbar.children)b.disabled=disabled;}};
}
