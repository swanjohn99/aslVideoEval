import test from 'node:test';
import assert from 'node:assert/strict';
import {createRichTextParagraph} from '../../shared/classes-data/studio-records.js';
import {applyInstructionalPatch,assertInstructionalPatchAllowed} from '../../web/classes-data/classes-instructional-patch.js';

function instruction(itemId,id,text,assetId=null){
  return {
    id,owner:{scope:'class',classId:'class-1',itemId},authorId:'teacher',authorRole:'teacher',
    purpose:'instruction',status:'published',parentId:null,videoInstanceId:null,timestampMs:null,
    createdAt:1000,updatedAt:1000,content:{
      richText:text?createRichTextParagraph(text):[],
      videos:assetId?[{instanceId:'instance-1',assetId}]:[]
    }
  };
}

test('assertInstructionalPatchAllowed rejects Classes-owned title and publication_state edits',()=>{
  assert.doesNotThrow(()=>assertInstructionalPatchAllowed());
  assert.doesNotThrow(()=>assertInstructionalPatchAllowed({comments:[instruction('l1','c-1','Allowed')]}));
  assert.throws(()=>assertInstructionalPatchAllowed({title:'Renamed'}),{code:'READ_ONLY'});
  assert.throws(()=>assertInstructionalPatchAllowed({publication_state:'published'}),{code:'READ_ONLY'});

  const item={id:'l1',type:'lesson',title:'Original',publication_state:'draft',comments:[instruction('l1','c-1','Keep')]};
  const before=structuredClone(item);
  assert.throws(()=>applyInstructionalPatch(item,{title:'Blocked',comments:[]}),{code:'READ_ONLY'});
  assert.deepEqual(item,before);
});

test('applyInstructionalPatch preserves default content and saves, replaces, and clears canonical instruction media',()=>{
  const item={id:'l1',type:'lesson',comments:[instruction('l1','c-1','Start')]};
  const empty=applyInstructionalPatch(item);
  assert.equal(empty.item,item);
  assert.equal(empty.unchanged,false);
  assert.deepEqual(item.comments,[instruction('l1','c-1','Start')]);

  const firstText=instruction('l1','c-1','Sign slowly');
  const firstVideo=instruction('l1','c-2',null,'vid-1');
  applyInstructionalPatch(item,{comments:[firstText,firstVideo]});
  firstText.content.richText.length=0;
  firstVideo.content.videos[0].assetId='mutated';
  assert.deepEqual(item.comments,[instruction('l1','c-1','Sign slowly'),instruction('l1','c-2',null,'vid-1')]);

  applyInstructionalPatch(item,{comments:[instruction('l1','c-1','Try again'),instruction('l1','c-2',null,'vid-2')]});
  assert.deepEqual(item.comments,[instruction('l1','c-1','Try again'),instruction('l1','c-2',null,'vid-2')]);

  applyInstructionalPatch(item,{comments:[instruction('l1','c-1','Try again')]});
  assert.deepEqual(item.comments,[instruction('l1','c-1','Try again')]);
});

test('applyInstructionalPatch validates comments and appendComment, clones defensively, and returns unchanged on replay',()=>{
  const item={id:'a1',type:'assignment'};
  const original=structuredClone(item);
  for(const bad of ['bad',null,123,{}]){
    assert.throws(()=>applyInstructionalPatch(item,{comments:bad}),{code:'INVALID_REQUEST'});
  }
  for(const bad of [null,{},{id:''}]){
    assert.throws(()=>applyInstructionalPatch(item,{appendComment:bad}),{code:'INVALID_REQUEST'});
  }
  assert.throws(()=>applyInstructionalPatch(item,{comments:[{id:'c-1'}]}),{code:'INVALID_DOCUMENT'});
  assert.deepEqual(item,original);

  const first=instruction('a1','c-1','One');
  const appended=applyInstructionalPatch(item,{appendComment:first});
  first.content.richText.length=0;
  assert.equal(appended.unchanged,false);
  assert.deepEqual(item.comments,[instruction('a1','c-1','One')]);

  const replay=applyInstructionalPatch(item,{appendComment:instruction('a1','c-1','Replay')});
  assert.equal(replay.unchanged,true);
  assert.equal(replay.item,item);
  assert.deepEqual(item.comments,[instruction('a1','c-1','One')]);

  const second=applyInstructionalPatch(item,{appendComment:instruction('a1','c-2','Two')});
  assert.equal(second.unchanged,false);
  assert.deepEqual(item.comments.map(c=>c.id),['c-1','c-2']);

  const replacement=[instruction('a1','c-3','Replaced')];
  applyInstructionalPatch(item,{comments:replacement});
  replacement[0].content.richText.length=0;
  assert.deepEqual(item.comments,[instruction('a1','c-3','Replaced')]);

  applyInstructionalPatch(item,{comments:[]});
  assert.deepEqual(item.comments,[]);
});
