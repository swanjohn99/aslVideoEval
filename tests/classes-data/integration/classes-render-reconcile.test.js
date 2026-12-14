import test from 'node:test';
import assert from 'node:assert/strict';
import {renderSignature,classMatchSignature,reconcileClassEntries,reconcileChildren} from '../../../web/classes-render-reconcile.js';
const match=(id,title=id)=>({course:{id,title,units:[{id:id+'u',content_items:[]}]},title:false,units:new Map()});
const signatureFor=m=>classMatchSignature(m,{searching:false,expanded:true,unitExpanded:()=>false,context:['account',true]});
test('unchanged class cards retain identity; changed, removed and reordered cards reconcile by id',()=>{
  let builds=0;
  const build=m=>({id:m.course.id,build:++builds});
  const first=reconcileClassEntries(new Map(),[match('a'),match('b')],{signatureFor,build});
  const second=reconcileClassEntries(first.entries,[match('b'),match('a','renamed')],{signatureFor,build});
  assert.equal(builds,3);
  assert.equal(second.nodes[0],first.nodes[1]);
  assert.notEqual(second.nodes[1],first.nodes[0]);
  const filtered=reconcileClassEntries(second.entries,[match('b')],{signatureFor,build});
  assert.equal(filtered.entries.has('a'),false);
  const restored=reconcileClassEntries(filtered.entries,[match('a','renamed'),match('b')],{signatureFor,build});
  assert.equal(builds,4);
  assert.notEqual(restored.nodes[0],second.nodes[1]);
});
test('permission, external activity, time status, search and expansion invalidate exact signatures',()=>{
  const m=match('a'),opts={searching:false,expanded:true,unitExpanded:()=>true,context:[true,{started:0},'Open']};
  const baseline=classMatchSignature(m,opts);
  for(const change of [{context:[false,{started:0},'Open']},{context:[true,{started:1},'Open']},{context:[true,{started:0},'Closed']},{searching:true},{expanded:false},{unitExpanded:()=>false}]){
    assert.notEqual(classMatchSignature(m,{...opts,...change}),baseline);
  }
  m.units.set('au',{title:true,items:new Set(['item'])});
  assert.notEqual(classMatchSignature(m,opts),baseline);
  const circular={};circular.self=circular;
  assert.equal(renderSignature(circular),null);
  let builds=0;
  const build=()=>++builds;
  const first=reconcileClassEntries(new Map(),[m],{signatureFor:()=>null,build});
  reconcileClassEntries(first.entries,[m],{signatureFor:()=>null,build});
  assert.equal(builds,2);
});
test('ordered child reconciliation avoids all DOM writes for identical lists',()=>{
  let writes=0;
  const host={childNodes:[],get firstChild(){return this.childNodes[0]||null;},insertBefore(node,cursor){writes++;if(node.parentNode===this)this.childNodes.splice(this.childNodes.indexOf(node),1);const i=cursor===null?this.childNodes.length:this.childNodes.indexOf(cursor);this.childNodes.splice(i,0,node);node.parentNode=this;}};
  const node=id=>({id,parentNode:null,get nextSibling(){return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this)+1]||null;},remove(){writes++;const h=this.parentNode;h.childNodes.splice(h.childNodes.indexOf(this),1);this.parentNode=null;}});
  const a=node('a'),b=node('b'),c=node('c');
  reconcileChildren(host,[a,b,c]);assert.equal(writes,3);
  reconcileChildren(host,[a,b,c]);assert.equal(writes,3);
  reconcileChildren(host,[c,a]);assert.deepEqual(host.childNodes,[c,a]);assert.equal(writes,5);
});
