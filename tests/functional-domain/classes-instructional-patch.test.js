import test from 'node:test';
import assert from 'node:assert/strict';
import {applyInstructionalPatch,assertInstructionalPatchAllowed} from '../../web/classes-data/classes-instructional-patch.js';

test('assertInstructionalPatchAllowed rejects Classes-owned title and publication_state edits',()=>{
  assert.doesNotThrow(()=>assertInstructionalPatchAllowed());
  assert.doesNotThrow(()=>assertInstructionalPatchAllowed({description:'Allowed',asset_id:'vid-1',comments:[]}));
  assert.throws(
    ()=>assertInstructionalPatchAllowed({title:'Renamed'}),
    err=>err.code==='READ_ONLY'
  );
  assert.throws(
    ()=>assertInstructionalPatchAllowed({publication_state:'published'}),
    err=>err.code==='READ_ONLY'
  );
  const item={id:'l1',type:'lesson',title:'Original',publication_state:'draft',description:'Keep',asset_id:'vid-1'};
  assert.throws(
    ()=>applyInstructionalPatch(item,{title:'Blocked',description:'Should not apply'},1000),
    err=>err.code==='READ_ONLY'
  );
  assert.equal(item.description,'Keep');
});

test('applyInstructionalPatch handles description, asset_id clearing/replacement, and default arguments',()=>{
  const item={id:'l1',type:'lesson',description:'Start',asset_id:null};

  // Omitting patch and now leaves the item intact and returns unchanged:false.
  const empty=applyInstructionalPatch(item);
  assert.equal(empty.item,item);
  assert.equal(empty.unchanged,false);
  assert.equal(item.description,'Start');
  assert.equal(item.asset_id,null);

  // Rich-text descriptions are defensively cloned.
  const rich=[{type:'paragraph',children:[{text:'Sign slowly'}]}];
  applyInstructionalPatch(item,{description:rich,asset_id:'vid-1'},1000);
  rich[0].children[0].text='Mutated';
  assert.deepEqual(item.description,[{type:'paragraph',children:[{text:'Sign slowly'}]}]);
  assert.equal(item.asset_id,'vid-1');
  assert.equal(item.video_replaced_at,undefined);

  // Unchanged video leaves video_replaced_at untouched.
  applyInstructionalPatch(item,{asset_id:'vid-1'},2000);
  assert.equal(item.video_replaced_at,undefined);

  // Replacing an existing video records video_replaced_at.
  applyInstructionalPatch(item,{asset_id:'vid-2',description:''},3000);
  assert.equal(item.asset_id,'vid-2');
  assert.equal(item.video_replaced_at,3000);
  assert.equal(item.description,'');

  // Clearing an existing video with null or empty string sets asset_id=null and updates video_replaced_at.
  applyInstructionalPatch(item,{asset_id:null,description:null},4000);
  assert.equal(item.asset_id,null);
  assert.equal(item.video_replaced_at,4000);
  assert.equal(item.description,null);

  // Clearing when already null does not overwrite video_replaced_at.
  applyInstructionalPatch(item,{asset_id:''},5000);
  assert.equal(item.asset_id,null);
  assert.equal(item.video_replaced_at,4000);
});

test('applyInstructionalPatch validates comments and appendComment, clones defensively, and returns unchanged on replay',()=>{
  const item={id:'a1',type:'assignment',description:'Keep',asset_id:'vid-1'};

  // Invalid comments reject before mutating earlier fields.
  for(const bad of ['bad',null,123,{}]){
    assert.throws(
      ()=>applyInstructionalPatch(item,{description:'Changed',comments:bad},1000),
      err=>err.code==='INVALID_REQUEST'
    );
  }
  assert.equal(item.description,'Keep');

  // Missing appendComment ID rejects before mutating earlier fields.
  for(const bad of [null,{},{id:''}]){
    assert.throws(
      ()=>applyInstructionalPatch(item,{description:'Changed',appendComment:bad},1000),
      err=>err.code==='INVALID_REQUEST'
    );
  }
  assert.equal(item.description,'Keep');

  // First append initializes comments array and defensively clones the comment.
  const first={id:'c-1',body:'One',nested:{v:1}};
  const appended=applyInstructionalPatch(item,{appendComment:first},1000);
  first.body='Mutated';
  first.nested.v=99;
  assert.equal(appended.unchanged,false);
  assert.deepEqual(item.comments,[{id:'c-1',body:'One',nested:{v:1}}]);

  // Repeat append with an existing ID returns unchanged:true without altering comments.
  const replay=applyInstructionalPatch(item,{appendComment:{id:'c-1',body:'Replay'}},1500);
  assert.equal(replay.unchanged,true);
  assert.equal(replay.item,item);
  assert.deepEqual(item.comments,[{id:'c-1',body:'One',nested:{v:1}}]);

  // Second distinct append preserves order.
  const second=applyInstructionalPatch(item,{appendComment:{id:'c-2',body:'Two'}},2000);
  assert.equal(second.unchanged,false);
  assert.deepEqual(item.comments.map(c=>c.id),['c-1','c-2']);

  // Replacing comments defensively clones input and allows explicit clearing.
  const replacement=[{id:'c-3',body:'Replaced',nested:{ok:true}}];
  applyInstructionalPatch(item,{comments:replacement},2500);
  replacement[0].nested.ok=false;
  assert.deepEqual(item.comments,[{id:'c-3',body:'Replaced',nested:{ok:true}}]);

  applyInstructionalPatch(item,{comments:[]},3000);
  assert.deepEqual(item.comments,[]);
});
