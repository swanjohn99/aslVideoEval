import test from 'node:test';
import assert from 'node:assert/strict';
import {mountAuthoring} from '../../web/studio-authoring.js';

test('Supplied rows retain order, stable selection identity and capability lifetime', async () => {
  // The native HTML, keyboard and event behavior are proved separately in Chromium.
  const controls = new Map();
  const makeControl = () => Object.assign(new EventTarget(), {focus() {},dataset:{},setAttribute(name,value){this[name]=value;}});
  const list = {rows:[],replaceChildren(){this.rows=[];},append(row){this.rows.push(row);}};
  const empty = {hidden:true};
  const template = {content:{cloneNode() {
    const button = makeControl(), body = {};
    return {button,body,querySelector(key){return key.includes('-select')?button:body;}};
  }}};
  const root = {querySelector(key) {
    if (key.includes('-list')) return list;
    if (key.includes('-empty')) return empty;
    if (key.includes('-row')) return template;
    if (!controls.has(key)) controls.set(key,makeControl());
    return controls.get(key);
  }};
  const calls = [];
  let allowed = true;
  const options = {
    source:{accountId:'teacher',workspace:'classes',documentId:'c',nodeId:'n'},
    locks:{request:(name,opts,grant)=>grant({name})},canEdit:()=>allowed,
    actions:{select:call=>calls.push(call)}
  };
  const initial = await mountAuthoring(root,{...options,instructions:[]});
  assert.equal(empty.hidden,false,'An explicitly empty supplied list shows the empty state');
  initial.dispose();
  const {authoringInstructionRows} = await import('../../web/studio-authoring-instructions.js');
  const items = [
    {id:'z',rich_text:[{type:'p',children:[{type:'text',text:' <b>Safe</b>  preview '}]}]},
    {id:'a',asset_id:'asset'},
    {id:'b',asset_id:'asset',body:'Caption'},
    {id:'c',body:'x'.repeat(181)}
  ];
  const instructions = authoringInstructionRows(items);
  assert.deepEqual(instructions,[
    {id:'z',label:'Text instruction 1',preview:'<b>Safe</b> preview'},
    {id:'a',label:'Video instruction 2',preview:''},
    {id:'b',label:'Video instruction 3',preview:'Caption'},
    {id:'c',label:'Text instruction 4',preview:'x'.repeat(179)+'…'}
  ]);
  const session = await mountAuthoring(root,{...options,instructions});
  assert.equal(empty.hidden,true);
  assert.deepEqual(list.rows.map(row=>row.button.dataset.authoringId),['z','a','b','c']);
  assert.equal(list.rows[0].body.textContent,'<b>Safe</b> preview');
  assert.equal(list.rows[0].button['aria-label'],'Text instruction 1: <b>Safe</b> preview');
  assert.equal(list.rows[1].button['aria-label'],'Video instruction 2');
  const stale = list.rows[0].button;
  stale.dispatchEvent(new Event('click'));
  assert.equal(calls.length,1);
  assert.equal(calls[0].id,'z');
  assert.equal(calls[0].active(),true);
  allowed = false;
  stale.dispatchEvent(new Event('click'));
  assert.equal(calls.length,1);
  session.dispose();
  assert.equal(calls[0].signal.aborted,true);
  assert.equal(list.rows.length,0);
  allowed = true;
  const next = await mountAuthoring(root,{...options,actions:{},instructions:[instructions[1]]});
  assert.equal(list.rows[0].button.disabled,true);
  stale.dispatchEvent(new Event('click'));
  assert.equal(calls.length,1);
  next.dispose();
});
