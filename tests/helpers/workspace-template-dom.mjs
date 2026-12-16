// Small DOM boundary fixture for Node coverage of workspace event handlers.
// Clone the real shipped templates. Native rendering and Web Locks are tested separately.
import {readFileSync} from 'node:fs';
const voidTags=new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
class Node {
  constructor(tag){this.tagName=tag.toUpperCase();this.tag=tag;this.children=[];this.attrs={};this.dataset={};this.value='';this.className='';this.disabled=false;this.hidden=false;this.text='';this.parent=null;}
  get textContent(){return this.text+this.children.map(n=>n.textContent).join('');}
  set textContent(value){this.text=String(value??'');this.replaceChildren();}
  get childElementCount(){return this.children.length;}
  get firstElementChild(){return this.children[0]||null;}
  get isConnected(){return Boolean(this.parent);}
  get classList(){
    const tokens=()=>new Set(this.className.split(/\s+/).filter(Boolean));
    const change=(key,on)=>{const next=tokens();if(on)next.add(key);else next.delete(key);this.className=[...next].join(' ');};
    return {add:key=>change(key,true),remove:key=>change(key,false),contains:key=>tokens().has(key),toggle:(key,on=!tokens().has(key))=>{change(key,on);return on;}};
  }
  setAttribute(name,value){
    this.attrs[name]=String(value);
    if(name==='class')this.className=String(value);
    if(name==='hidden')this.hidden=true;
    if(name==='disabled')this.disabled=true;
    if(name==='value')this.value=String(value);
    if(name.startsWith('data-'))this.dataset[name.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]=String(value);
  }
  getAttribute(name){return this.attrs[name]??null;}
  append(...nodes){for(const node of nodes){node.remove();node.parent=this;this.children.push(node);}}
  prepend(...nodes){for(const node of nodes.slice().reverse()){node.remove();node.parent=this;this.children.unshift(node);}}
  before(node){const p=this.parent;node.remove();node.parent=p;p.children.splice(p.children.indexOf(this),0,node);}
  after(node){const p=this.parent;node.remove();node.parent=p;p.children.splice(p.children.indexOf(this)+1,0,node);}
  replaceWith(node){const p=this.parent;node.remove();node.parent=p;p.children[p.children.indexOf(this)]=node;this.parent=null;}
  remove(){if(this.parent){this.parent.children=this.parent.children.filter(n=>n!==this);this.parent=null;}}
  replaceChildren(...nodes){for(const n of this.children)n.parent=null;this.children=[];this.append(...nodes);}
  matches(selector){
    if(selector.includes(' ')){
      const parts=selector.split(/\s+/),last=parts.pop();
      if(!this.matches(last))return false;
      let ancestor=this.parent;
      for(const part of parts.reverse()){
        while(ancestor&&!ancestor.matches(part))ancestor=ancestor.parent;
        if(!ancestor)return false;
        ancestor=ancestor.parent;
      }
      return true;
    }
    if(selector[0]==='.')return this.className.split(/\s+/).includes(selector.slice(1));
    if(selector[0]==='['){
      const key=selector.slice(1,-1);
      return Object.hasOwn(this.attrs,key)||(key.startsWith('data-')&&Object.hasOwn(this.dataset,key.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())));
    }
    return this.tag===selector;
  }
  querySelectorAll(selector){
    const selectors=selector.split(',').map(x=>x.trim());
    return this.children.flatMap(child=>[
      ...selectors.some(s=>child.matches(s))?[child]:[],
      ...child.querySelectorAll(selector)
    ]);
  }
  querySelector(selector){return this.querySelectorAll(selector)[0]||null;}
}
function template(source){
  const root=new Node('root'),stack=[root];
  for(const match of source.matchAll(/<\/?[\w-]+(?:\s[^>]*?)?>|[^<]+/g)){
    const part=match[0],parent=stack.at(-1);
    if(!part.startsWith('<')){parent.text+=part.trim();continue;}
    if(part.startsWith('</')){stack.pop();continue;}
    const [,tag,attrs]=part.match(/^<([\w-]+)([\s\S]*?)>$/),node=new Node(tag);
    for(const attr of attrs.matchAll(/([\w:-]+)(?:="([^"]*)")?/g))node.setAttribute(attr[1],attr[2]??'');
    parent.append(node);
    if(!voidTags.has(tag))stack.push(node);
  }
  return root.firstElementChild;
}
export function workspaceDocument(pageName){
  const source=readFileSync(new URL('../../web/'+pageName,import.meta.url),'utf8');
  const templates=new Map([...source.matchAll(/<template id="([^"]+)"[^>]*>([\s\S]*?)<\/template>/g)].map(m=>[m[1],m[2]]));
  const byId=new Map(),body=new Node('body');
  const getElementById=id=>{
    if(templates.has(id))return {content:{firstElementChild:{cloneNode:()=>template(templates.get(id))}}};
    if(!byId.has(id)){const node=new Node('div');node.id=id;byId.set(id,node);body.append(node);}
    return byId.get(id);
  };
  return {body,getElementById,createElement:tag=>new Node(tag),createTextNode:text=>{const node=new Node('#text');node.text=text;return node;},
    querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}};
}
export async function settleUntil(predicate){
  for(let i=0;i<60;i++){if(predicate())return;await new Promise(resolve=>setImmediate(resolve));}
  throw Error('Workspace UI fixture did not settle');
}
