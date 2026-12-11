// Structured rich comment text. Plain body remains the compatibility/search projection.
const tags = new Set(['p','strong','em','u','ul','ol','li','br','a']);
export function normalizeCommentRichText(nodes) {
  if (!Array.isArray(nodes)) throw Error('Invalid formatted comment.');
  let count=0, length=0;
  function walk(list, depth=0) {
    if(depth>12 || !Array.isArray(list))throw Error('Formatted comment is too complex.');
    return list.map(n=>{
      if(!n||typeof n!=='object'||++count>1000)throw Error('Invalid formatted comment.');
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
export function commentPlainText(nodes) {
  return (Array.isArray(nodes)?nodes:[]).map(n=>n.type==='text'?n.text:n.type==='br'?'\n':
    commentPlainText(n.children)+(['p','li','ul','ol'].includes(n.type)?'\n':'')).join('');
}
export function commentPreview(item,max=180) {
  const plain=String(item?.body||'').replace(/\s+/g,' ').trim();
  return plain.length>max?plain.slice(0,max-1)+'…':plain;
}
