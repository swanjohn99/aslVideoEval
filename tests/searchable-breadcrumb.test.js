import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {filterBreadcrumbOptions, searchableBreadcrumb} from '../web/searchable-breadcrumb.js';

const options = [
  {value:'1', label:'ASL 101 — Teacher'},
  {value:'2', label:'ASL 201 — Student'},
  {value:'3', label:'Introduction to fingerspelling'},
  {value:'4', label:'ASL 101 — Student'},
];
test('breadcrumb search matches case-insensitive substrings in original order', () => {
  assert.deepEqual(filterBreadcrumbOptions(options, 'asl 101'), [options[0], options[3]]);
  assert.deepEqual(filterBreadcrumbOptions(options, 'FINGER'), [options[2]]);
  assert.deepEqual(filterBreadcrumbOptions(options, 'student 101'), [options[3]]);
});
test('empty search retains all available choices and no match is empty', () => {
  assert.deepEqual(filterBreadcrumbOptions(options, '  '), options);
  assert.deepEqual(filterBreadcrumbOptions(options, 'not found'), []);
});
test('unrelated breadcrumb selectors retain the native select', () => {
  const select = {};
  assert.equal(searchableBreadcrumb(select, 'Folder'), select);
});

test('all four Studio switchers retain native fallback without Popover support', () => {
  const original = globalThis.document;
  globalThis.document = {createElement: () => ({})};
  try {
    const select = {};
    for (const label of ['Class', 'Unit', 'Assignment', 'Lesson']) {
      assert.equal(searchableBreadcrumb(select, label), select);
    }
  } finally {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  }
});
test('both studio paths and the legacy student path use the shared component', () => {
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  const lms = readFileSync(new URL('../web/lms.js', import.meta.url), 'utf8');
  assert.equal((app.match(/box\.append\(searchableBreadcrumb\(control, label\)\)/g) || []).length, 2);
  assert.match(lms, /return searchableBreadcrumb\(select, label\)/);
});

test('switchers preserve native selection, filter hidden choices and handle rejected navigation', () => {
  const original = globalThis.document;
  let activeElement;
  const node = tag => ({
    tag, style:{}, children:[], attributes:{}, events:{}, hidden:false,
    append(...items){this.children.push(...items);},
    replaceChildren(){this.children=[];},
    setAttribute(key,value){this.attributes[key]=value;},
    addEventListener(key,fn){(this.events[key]??=[]).push(fn);},
    dispatchEvent(event){for(const fn of this.events[event.type]||[])fn(event);},
    click(){this.dispatchEvent({type:'click'});},
    focus(){activeElement=this;},
    querySelectorAll(tag){return this.children.filter(child=>child.tag===tag);},
    showPopover(){}, hidePopover(){this.closed=true;}
  });
  globalThis.document = {createElement:node,get activeElement(){return activeElement;}};
  try {
    for(const label of ['Class','Unit','Assignment','Lesson']){
      const select=node('select');
      select.options=[
        {value:'a',textContent:'First item'},
        {value:'b',textContent:'Second item'},
        {value:'hidden',textContent:'Hidden item',hidden:true},
        {value:'disabled',textContent:'Disabled item',disabled:true}
      ];
      select.value='a';
      Object.defineProperty(select,'selectedOptions',{get(){return this.options.filter(row=>row.value===this.value);}});
      let changes=0, reject=true;
      select.addEventListener('change',()=>{changes++;if(reject)select.value='a';});
      const wrapper=searchableBreadcrumb(select,label);
      const [native,trigger,panel]=wrapper.children;
      const [heading,searchArea,results,status]=panel.children;
      const [input]=searchArea.children;
      assert.equal(native,select);
      assert.equal(native.hidden,true);
      assert.equal(trigger.children[0].textContent,'First item');
      assert.equal(heading.textContent,'Switch '+label.toLowerCase());
      assert.equal(trigger.attributes['aria-expanded'],'false');
      panel.dispatchEvent({type:'beforetoggle',newState:'open'});
      assert.equal(results.children.length,2);
      assert.equal(results.children[0].attributes['aria-current'],'true');
      assert.equal(results.children[0].children[0].textContent,'✓');
      results.children[0].click();
      assert.equal(changes,0);
      input.value='hidden';
      input.dispatchEvent({type:'input'});
      assert.equal(results.children.length,0);
      assert.equal(status.hidden,false);
      input.value='SECOND';
      input.dispatchEvent({type:'input'});
      assert.equal(results.children.length,1);
      results.children[0].click();
      assert.equal(changes,1);
      assert.equal(select.value,'a');
      assert.equal(trigger.children[0].textContent,'First item');
      reject=false;
      panel.dispatchEvent({type:'beforetoggle',newState:'open'});
      results.children[1].click();
      assert.equal(changes,2);
      assert.equal(select.value,'b');
      assert.equal(trigger.children[0].textContent,'Second item');
      assert.equal(activeElement,trigger);
    }
    const empty=node('select');
    empty.disabled=true;empty.options=[];empty.selectedOptions=[];
    assert.equal(searchableBreadcrumb(empty,'Unit').children[1].disabled,true);
  } finally {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  }
});
