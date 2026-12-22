import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {mountClassLibrary} from '../../web/class-library-ui.js';
import {createLibraryCatalog,libraryNode} from '../../web/classes-data/library-catalog.js';

class Element {
  constructor(tag){this.tag=tag;}
  children=[];
  fields=new Map();
  value='';
  dataset={};
  attrs=new Map();
  append(...nodes){this.children.push(...nodes);}
  insertBefore(node,ref){const i=this.children.indexOf(node);if(i>=0)this.children.splice(i,1);const at=ref?this.children.indexOf(ref):-1;if(at<0)this.children.push(node);else this.children.splice(at,0,node);}
  after(node){this.append(node);}
  setAttribute(name,value){this.attrs.set(name,String(value));}
  toggleAttribute(name,force){const on=force===undefined?!this.attrs.has(name):Boolean(force);if(on)this.attrs.set(name,'');else this.attrs.delete(name);return on;}
  hasAttribute(name){return this.attrs.has(name);}
  replaceChildren(...nodes){this.children=nodes;}
  querySelector(selector){
    if(!this.fields.has(selector))this.fields.set(selector,new Element(selector));
    return this.fields.get(selector);
  }
  querySelectorAll(tags){
    return this.children.flatMap(child=>[...(tags.split(',').includes(child.tag)?[child]:[]),...child.querySelectorAll(tags)]);
  }
}

test('reader callbacks reject stale edit actions while owners can export a child',async t=>{
  globalThis.document={createElement:tag=>new Element(tag),getElementById:id=>({
    content:{firstElementChild:{cloneNode:()=>new Element(id)}}
  })};
  t.after(()=>delete globalThis.document);
  const child={id:'l',type:'lesson',title:'Lesson'};
  const entry={library_type:'unit',id:'u',title:'Unit',revision:1,tags:[],items:[child]};
  const writes=[],studioOpens=[];
  let reader=true;
  const workspace={isReadOnly:()=>reader,list:async()=>[entry],records:async()=>[],refresh:async()=>{},
    save:value=>writes.push(value)};
  const host=new Element('main');
  const mount=async()=>{
    mountClassLibrary(host,{workspace,type:'unit',catalog:{addCopy:async(node,kind)=>{writes.push([kind,node.title]);return {status:'saved'};}},onOpenStudio:()=>studioOpens.push('studio')});
    await settle();
    return host.children.at(-1);
  };
  const page=await mount();
  const card=page=>page.querySelector('[data-entries]').children[0];
  const action=(page,label)=>card(page).querySelector('[data-outline]').querySelectorAll('button').find(node=>node.textContent===label);
  assert.match(page.querySelector('[data-manager-note]').textContent,/Read-only/);
  assert.equal(page.querySelector('.teaching-library-toolbar').hasAttribute('data-read-only'),true);
  assert.equal(action(page,'Edit in Studio'),undefined);
  assert.equal(action(page,'View in Studio').disabled,false);
  assert.equal(action(page,'View in Studio').dataset.studioOpen,'true');
  await action(page,'View in Studio').onclick();
  assert.deepEqual(studioOpens,['studio']);
  for(const control of [card(page).querySelector('[data-rename]'),card(page).querySelector('[data-delete]'),action(page,'☆ Favorite'),action(page,'Add to Library')]){
    control.onclick();
    await settle();
    assert.match(page.querySelector('[data-status]').textContent,/read-only/);
  }
  assert.deepEqual(writes,[]);
  const search=page.querySelector('[data-search]');
  search.value='absent';
  search.oninput();
  assert.equal(card(page).textContent,'No matching templates.');
  reader=false;
  const editor=await mount();
  assert.equal(editor.querySelector('.teaching-library-toolbar').hasAttribute('data-read-only'),false);
  action(editor,'Add to Library').onclick();
  await settle();
  assert.deepEqual(writes,[['lesson','Lesson']]);
  assert.equal(libraryNode(entry,'l'),child);
  const catalog=createLibraryCatalog({accountId:'test'});
  Object.defineProperty(navigator,'onLine',{value:false,configurable:true});
  t.after(()=>delete navigator.onLine);
  assert.equal((await catalog.dependencies(entry)).get('u'),entry);
  catalog.close();
});
