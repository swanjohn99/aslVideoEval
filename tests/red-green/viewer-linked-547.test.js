import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveClassesAuthoringSource} from '../../web/classes-data/classes-authoring-source.js';
import {authoringItemInstructions} from '../../web/studio-authoring-instructions.js';

test('A linked class snapshot exposes only its saved study instructions',()=>{
  const item={id:'a',type:'assignment',library_id:'library',reuse_mode:'link',comments:[
    {id:'instruction',body:'Saved classroom version'},
    {id:'submission',student_id:'student',body:'Private'}
  ]};
  const target={accountId:'teacher',classId:'c',unitId:'u',itemId:'a',kind:'assignment'};
  const state={accountId:'teacher',classStates:{c:{revision:1}},
    dashboard:{classes_teaching:[{id:'c',units:[{id:'u',content_items:[item]}]}]}};
  const editableView=resolveClassesAuthoringSource({...state,editable:true},target);
  assert.equal(editableView.readOnly,true);
  assert.throws(()=>resolveClassesAuthoringSource({...state,editable:true},{...target,requireEdit:true}),/no longer available/);
  let resolved;
  try{
    resolved=resolveClassesAuthoringSource({...state,readOnly:true},target);
  }catch(error){
    if(error.message!=='This item is no longer available for editing in Studio.')throw error;
    assert.fail('RED-GREEN: A linked class snapshot exposes only its saved study instructions');
  }
  assert.equal(resolved.item,item);
  assert.deepEqual(authoringItemInstructions(item),[]);
  assert.deepEqual(authoringItemInstructions(item,{viewClassSnapshot:resolved.readOnly}).map(x=>x.body),['Saved classroom version']);
});
