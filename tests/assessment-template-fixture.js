import {readFileSync} from 'node:fs';
const html=readFileSync(new URL('../web/templates/assessment-editor.html',import.meta.url),'utf8');
export function withAssessmentDocument(fn){
  const prev=globalThis.document;
  function clone(){
    const node=(tag,text='',attrs={})=>({tag,tagName:tag.toUpperCase(),textContent:text,children:[],checked:false,value:'',...attrs,
      remove(){this.parent.children=this.parent.children.filter(n=>n!==this);},
      closest(){return this.parent;},
      querySelector(s){return this.querySelectorAll(s)[0]||null;},
      querySelectorAll(s){const match=n=>typeof s==='function'?s(n):s==='input[type="radio"]'?n.tag==='input'&&n.type==='radio':s.startsWith('.')?n.className?.split(' ').includes(s.slice(1)):s.startsWith('[')?Object.hasOwn(n,s.slice(1,-1)):n.tag===s;return this.children.flatMap(c=>[...(match(c)?[c]:[]),...c.querySelectorAll(s)]);}});
    const add=(p,n)=>{p.children.push(n);n.parent=p;return n;};
    const root=node('section'),h=(p,tag,text,attrs)=>add(p,node(tag,text,attrs));
    const hook=(p,tag,key,text='',attrs={})=>{if(!html.includes(key))throw Error('Missing template hook '+key);return h(p,tag,text,{[key]:'',...attrs});};
    h(root,'h3','Assignment options');
    hook(root,'p','data-legacy','This assignment uses an older assessment definition.');
    hook(root,'p','data-quiz','Video quiz checkpoints are now authored directly on the video in Studio.');
    const panel=h(root,'div','',{className:'classes-assessment-panel'}),fieldset=h(panel,'fieldset','',{className:'classes-response-choices'});
    const inherited=hook(fieldset,'label','data-inherit-field');h(inherited,'input','',{type:'checkbox'});h(inherited,'span','');
    for(const m of html.matchAll(/<input type="radio" class="classes-choice-input" value="([^"]+)"/g)){
      const label=h(fieldset,'label','');h(label,'input','',{type:'radio',value:m[1]});h(label,'span','',{className:'classes-choice-label'});
    }
    hook(fieldset,'p','data-guidance','Shown as instructional guidance only. Both video and written response tools remain available to students.');
    const row=h(panel,'div','',{className:'classes-assessment-row'});
    hook(row,'input','data-timed','',{type:'checkbox'});
    const inline=h(row,'span','',{className:'classes-limit-inline'});
    hook(inline,'input','data-limit','',{type:'number','aria-label':'Time limit in seconds'});
    hook(row,'input','data-continuous','',{type:'checkbox'});
    hook(row,'input','data-attempts','',{type:'number',placeholder:'Unlimited'});
    return root;
  }
  globalThis.document={getElementById:id=>id==='classes-assessment-template'?{content:{firstElementChild:{cloneNode:clone}}}:null};
  try{return fn();}finally{if(prev===undefined)delete globalThis.document;else globalThis.document=prev;}
}
