import test from 'node:test';
import assert from 'node:assert/strict';
import * as libraryModel from '../../shared/classes-data/library-model.js';

const name='prepareLibraryCopy builds independent copies with fresh IDs and rejects unsupported sources';
const message='RED-GREEN: '+name;

function makeAllocator(prefix){
  let n=0;
  return ()=>`${prefix}-${++n}`;
}

test(name,()=>{
  assert.equal(typeof libraryModel.prepareLibraryCopy,'function',message);
  const {prepareLibraryCopy}=libraryModel;

  const sourceClass={
    id:'class-src',
    title:'ASL 101',
    publication_state:'draft',
    starts_at:1000,
    ends_at:9000,
    revision:3,
    units:[
      {
        id:'unit-linked',
        title:'Linked Unit',
        library_id:'lib-unit-1',
        reuse_mode:'link',
        source:{mode:'link',library_id:'lib-unit-1'},
        items:[{id:'ignored-item',type:'lesson',title:'Should Not Copy'}]
      },
      {
        id:'unit-owned',
        title:'Owned Unit',
        items:[
          {
            id:'lesson-owned',
            type:'lesson',
            title:'Greeting Lesson',
            asset_id:'media-lesson-1',
            comments:[{id:'c1',comment_kind:'video',asset_id:'media-comment-1',body:'Watch closely',status:'draft',feedback:[{id:'fb-1'}]}]
          },
          {
            id:'assign-owned',
            type:'assignment',
            title:'Sign Prompt',
            asset_id:'media-assign-1',
            assessment:{type:'submission',response_mode:'video',max_attempts:2},
            submission_student_ids:['stu-1']
          }
        ]
      }
    ]
  };
  const before=structuredClone(sourceClass);

  const first=prepareLibraryCopy(sourceClass,'class',{id:'forbidden-id',allocate:makeAllocator('a')});
  const second=prepareLibraryCopy(sourceClass,'class',{allocate:makeAllocator('b')});

  assert.equal(first.title,'ASL 101',message);
  assert.equal(second.title,'ASL 101',message);
  assert.notEqual(first.id,'forbidden-id',message);
  assert.notEqual(first.id,sourceClass.id,message);
  assert.notEqual(first.id,second.id,message);
  assert.equal(first.revision,0,message);
  assert.equal(first.units[0].reuse_mode,'link',message);
  assert.equal(first.units[0].library_id,'lib-unit-1',message);
  assert.notEqual(first.units[0].id,'unit-linked',message);
  assert.equal(first.units[1].items[0].asset_id,'media-lesson-1',message);
  assert.equal(first.units[1].items[0].comments[0].asset_id,'media-comment-1',message);
  assert.equal(first.units[1].items[0].comments[0].feedback,undefined,message);
  assert.equal(first.units[1].items[1].asset_id,'media-assign-1',message);
  assert.equal(first.units[1].items[1].submission_student_ids,undefined,message);
  assert.notEqual(first.units[1].items[0].id,second.units[1].items[0].id,message);
  assert.deepEqual(sourceClass,before,message);

  assert.throws(()=>prepareLibraryCopy({id:'r1',library_type:'response',title:'Response'},'response'),/library_type/,message);
  assert.throws(()=>prepareLibraryCopy({id:'f1',type:'folder',title:'Folder'},'folder'),/library_type/,message);
  assert.throws(()=>prepareLibraryCopy({id:'l1',type:'lesson',title:'Lesson'},'assignment'),/Unsupported copy source/,message);
  assert.throws(()=>prepareLibraryCopy({id:'u1',title:'Linked',library_id:'lib-u1',reuse_mode:'link'},'unit'),/linked unit/i,message);
});
