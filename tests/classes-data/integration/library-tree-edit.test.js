import test from 'node:test';
import assert from 'node:assert/strict';
import {editLibraryTree} from '../../../web/class-library-ui.js';
const entry=()=>({id:'c',library_type:'class',title:'Template',revision:1,tags:[],favorite:false,units:[{id:'u',slot_id:'su',title:'Unit',items:[{id:'a',slot_id:'sa',title:'Assignment',type:'assignment',expected_response_format:'choice',comments:[]},{id:'l',slot_id:'sl',title:'Linked lesson',type:'lesson',library_id:'source',reuse_mode:'link'}]}]});
const allocator=()=>{let n=0;return ()=> 'fresh-'+(++n);};
test('owned tree changes preserve the original document and never add class settings',()=>{
  const original=entry();
  let updated=editLibraryTree(original,{type:'add',id:'u',kind:'assignment',title:'New'},{allocate:allocator()});
  const child=updated.units[0].items[2];
  updated=editLibraryTree(updated,{type:'format',id:child.id,value:'choice'});
  assert.equal(child.expected_response_format,'choice');
  assert.equal('publication_state' in child,false);
  assert.equal(original.units[0].items.length,2);
  assert.equal(editLibraryTree(updated,{type:'move',id:child.id,direction:-1}).units[0].items[1].id,child.id);
});
test('duplicating an owned unit allocates fresh identities and retains nested direct links',()=>{
  const original=entry();
  const updated=editLibraryTree(original,{type:'duplicate',id:'u'},{allocate:allocator()});
  const [source,duplicate]=updated.units;
  assert.notEqual(source.id,duplicate.id);
  assert.notEqual(source.slot_id,duplicate.slot_id);
  assert.notEqual(source.items[0].id,duplicate.items[0].id);
  assert.equal(duplicate.items[1].library_id,'source');
  assert.equal(duplicate.items[1].reuse_mode,'link');
});
test('linked children cannot be renamed or edited; removing the reference leaves the source untouched',()=>{
  const original=entry();
  assert.throws(()=>editLibraryTree(original,{type:'rename',id:'l',title:'Changed'}),/original linked/);
  assert.throws(()=>editLibraryTree(original,{type:'add',id:'l',kind:'assignment',title:'New'}),/original linked/);
  assert.equal(editLibraryTree(original,{type:'remove',id:'l'}).units[0].items.length,1);
  assert.equal(original.units[0].items[1].library_id,'source');
});
