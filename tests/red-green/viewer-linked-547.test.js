import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveClassesAuthoringSource} from '../../web/classes-data/classes-authoring-source.js';
import {instructionSnapshot} from '../../shared/classes-data/protected-instructions.js';
import {createRichTextParagraph} from '../../shared/classes-data/studio-records.js';

test('A linked class snapshot exposes only its saved study instructions',()=>{
  const owner={scope:'class',classId:'c',itemId:'a'};
  const item={id:'a',type:'assignment',library_id:'library',reuse_mode:'link',comments:[
    {
      id:'instruction',
      owner,
      authorId:'teacher',
      authorRole:'teacher',
      purpose:'instruction',
      status:'published',
      content:{richText:createRichTextParagraph('Saved classroom version'),videos:[]},
      parentId:null,
      videoInstanceId:null,
      timestampMs:null,
      createdAt:1000,
      updatedAt:1000
    },
    {
      id:'submission',
      owner:{...owner,studentId:'student'},
      authorId:'student',
      authorRole:'student',
      purpose:'writtenSubmission',
      status:'published',
      content:{richText:createRichTextParagraph('Private'),videos:[]},
      parentId:null,
      videoInstanceId:null,
      timestampMs:null,
      createdAt:1001,
      updatedAt:1001
    }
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
  assert.equal(resolved.readOnly,true);
  const snapshot=instructionSnapshot(resolved.item);
  const projected=snapshot.comments.map(serialized=>JSON.parse(serialized));
  assert.equal(projected.length,1);
  assert.equal(projected[0].id,'instruction');
  assert.deepEqual(projected[0].richText,createRichTextParagraph('Saved classroom version'));
});
