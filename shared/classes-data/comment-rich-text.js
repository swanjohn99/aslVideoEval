import {validAttachmentNode} from './rich-text-attachment.js';
// Structured rich comment text. Plain body remains the compatibility/search projection.
const formats = {jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',pdf:'application/pdf',mp3:'audio/mpeg',wav:'audio/wav',m4a:'audio/mp4',ogg:'audio/ogg',oga:'audio/ogg'};
export const attachmentMime=name=>{const ext=String(name||'').split('.').pop().toLowerCase();return Object.hasOwn(formats,ext)?formats[ext]:null;};
export const isCommentAttachment=node=>validAttachmentNode(node)&&attachmentMime(node.name)!==null;
export function commentAttachments(nodes){
  const result=new Map();
  function walk(list){for(const n of Array.isArray(list)?list:[]){if(isCommentAttachment(n))result.set(n.id,n);else if(n?.children)walk(n.children);}}
  walk(nodes);return [...result.values()];
}
const tags = new Set(['p','strong','em','u','ul','ol','li','br','a']);
export function normalizeCommentRichText(nodes) {
  if (!Array.isArray(nodes)) throw Error('Invalid formatted comment.');
  let count=0, length=0, attachments=0;
  function walk(list, depth=0) {
    if(depth>12 || !Array.isArray(list))throw Error('Formatted comment is too complex.');
    return list.map(n=>{
      if(!n||typeof n!=='object'||++count>1000)throw Error('Invalid formatted comment.');
      if(n.type==='attachment'){
        if(!isCommentAttachment(n)||++attachments>20)throw Error('Use up to 20 supported pictures, PDFs or audio files.');
        if(attachmentMime(n.name).startsWith('image/')&&n.size>10*1024*1024)throw Error('Pictures must be smaller than 10 MB.');
        const alt=typeof n.alt==='string'?n.alt.trim().slice(0,300):undefined;
        return {type:'attachment',id:n.id,name:n.name,size:n.size,created_at:n.created_at,...(alt!==undefined?{alt}:{})};
      }
      if(n.type==='text'){
        if(typeof n.text!=='string'||(length+=n.text.length)>5000)throw Error('Comment exceeds 5000 characters.');
        return {type:'text',text:n.text};
      }
      if(!tags.has(n.type))throw Error('Unsupported comment formatting.');
      if(n.type==='br')return {type:'br'};
      const out={type:n.type,children:walk(n.children,depth+1)};
      if(n.type==='a'){
        let url;try{url=new URL(n.href);}catch{throw Error('Invalid link.');}
        if(!['http:','https:','mailto:'].includes(url.protocol)||url.href.length>2048)throw Error('Invalid link.');
        out.href=url.href;
      }
      return out;
    });
  }
  const result=walk(nodes);
  if(JSON.stringify(result).length>30000)throw Error('Formatted comment is too large.');
  return result;
}
export function commentPlainText(nodes,{includeFiles=true}={}) {
  return (Array.isArray(nodes)?nodes:[]).map(n=>n.type==='text'?n.text:n.type==='br'?'\n':n.type==='attachment'?(includeFiles?' ['+n.name+'] ':''):
    commentPlainText(n.children,{includeFiles})+(['p','li','ul','ol'].includes(n.type)?'\n':'')).join('');
}
export function commentPreview(item,max=180) {
  let value=String(item?.body||'');
  try{if(Array.isArray(item?.rich_text))value=commentPlainText(normalizeCommentRichText(item.rich_text),{includeFiles:false});}catch{}
  const plain=value.replace(/\s+/g,' ').trim();
  return plain.length>max?plain.slice(0,max-1)+'…':plain;
}

// Only published references are exposed through the attachment authorization index.
export function publishedCommentAttachmentIds(items){
  const ids=new Set();
  for(const item of items||[])if(item?.status!=='draft')for(const node of commentAttachments(item.rich_text))ids.add(node.id);
  return [...ids].sort();
}
