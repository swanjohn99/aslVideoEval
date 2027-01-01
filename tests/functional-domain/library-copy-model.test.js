import test from 'node:test';
import assert from 'node:assert/strict';
import * as libraryModel from '../../shared/classes-data/library-model.js';
import {commentDisplayText,createRichTextParagraph} from '../../shared/classes-data/studio-records.js';

const attachmentId='attachment:640868e2-5b2f-497e-80b5-d4d1f6ac6f28';

function instruction(itemId,id,{assetId,text,status='published',purpose='instruction'}={}){
  const richText=Array.isArray(text)?text:createRichTextParagraph(text);
  return {
    id,owner:{scope:'class',classId:'cls-1',itemId},authorId:'teacher',authorRole:'teacher',purpose,status,
    content:{richText,videos:assetId===undefined?[]:[{instanceId:id+'-video',assetId,durationMs:5000}]},
    parentId:null,videoInstanceId:null,timestampMs:null,createdAt:1000,updatedAt:1000
  };
}

function makeAllocator(prefix){
  let n=0;
  return ()=>`${prefix}-${++n}`;
}

function collectNodeIds(entry){
  const ids=[entry.id];
  for(const unit of entry.units||[]){
    ids.push(unit.id,unit.slot_id);
    for(const item of unit.items||[])ids.push(item.id,item.slot_id);
  }
  for(const item of entry.items||[])ids.push(item.id,item.slot_id);
  return ids;
}

test('prepareLibraryCopy builds independent copies with fresh IDs across all four instructional types',()=>{
  const {prepareLibraryCopy}=libraryModel;

  const classSource={
    id:'cls-1',
    title:'ASL 201',
    publication_state:'draft',
    starts_at:1000,
    ends_at:5000,
    revision:4,
    timezone:'America/Los_Angeles',
    deadline_time:'18:00',
    allow_content_export:true,
    units:[
      {
        id:'u-link',
        title:'Shared Intro',
        library_id:'lib-unit-9',
        reuse_mode:'link',
        source:{mode:'link',library_id:'lib-unit-9'},
        items:[{id:'u-link-child',type:'lesson',title:'Ignored Child'}]
      },
      {
        id:'u-own',
        title:'Week 2',
        publication_state:'draft',
        items:[
          {
            id:'l-own',
            type:'lesson',
            title:'Fingerspelling',
            comments:[
              instruction('l-own','lesson-video',{assetId:'asset-lesson-1'}),
              instruction('l-own','lesson-text',{text:[{type:'p',children:[
                {type:'text',text:'Watch'},{type:'attachment',id:attachmentId,name:'practice.pdf',size:4,created_at:1000}
              ]}]}),
              instruction('l-own','c-1',{assetId:'asset-comment-1',status:'draft'}),
              instruction('l-own','unrelated',{text:'Class discussion',purpose:'discussion'})
            ],
            comments_private:true
          },
          {
            id:'a-own',
            type:'assignment',
            title:'Dialogue',
            grace_days:2,
            closes_at:6000,
            submission_student_ids:['s-1'],
            comments:[instruction('a-own','assignment-video',{assetId:'asset-assign-1'})],
            quiz_mode:true,
            annotations:[{
              id:'q1',owner:{scope:'class',classId:'cls-1',itemId:'a-own'},authorId:'teacher',authorRole:'teacher',
              purpose:'quizQuestion',status:'published',videoInstanceId:'assignment-video-video',timestampMs:3000,
              createdAt:1000,updatedAt:1000,content:{richText:createRichTextParagraph('Which sign?'),videos:[]},
              question:{format:'multiple_choice',options:[{id:'one',text:'Hello'},{id:'two',text:'Goodbye'}],correctOptionId:'one'}
            }]
          },
          {
            id:'l-legacy-copy',
            type:'lesson',
            title:'Copied Before',
            library_id:'lib-old-lesson',
            reuse_mode:'copy',
            source:{mode:'copy',library_id:'lib-old-lesson'},
            comments:[instruction('l-legacy-copy','copy-video',{assetId:'asset-legacy-1'})]
          },
          {
            id:'a-link',
            type:'assignment',
            title:'Linked Rubric',
            library_id:'lib-assign-4',
            reuse_mode:'link',
            source:{mode:'link',library_id:'lib-assign-4'}
          }
        ]
      }
    ]
  };
  const classSnapshot=structuredClone(classSource);

  const classCopy1=prepareLibraryCopy(classSource,'class',{
    id:'caller-should-be-ignored',
    allocate:makeAllocator('c1'),
    tags:['asl','asl','week-2'],
    favorite:true
  });
  const classCopy2=prepareLibraryCopy(classSource,'class',{
    allocate:makeAllocator('c2'),
    tags:['asl','week-2'],
    favorite:true
  });

  // Duplicate titles allowed, fresh distinct IDs across copies and source
  assert.equal(classCopy1.title,'ASL 201');
  assert.equal(classCopy2.title,'ASL 201');
  assert.equal(classCopy1.library_type,'class');
  assert.equal(classCopy1.revision,0);
  assert.deepEqual(classCopy1.tags,['asl','week-2']);
  assert.equal(classCopy1.favorite,true);

  const ids1=collectNodeIds(classCopy1);
  const ids2=collectNodeIds(classCopy2);
  assert.equal(new Set(ids1).size,ids1.length);
  assert.equal(new Set(ids2).size,ids2.length);
  assert.equal(ids1.some(id=>ids2.includes(id)),false);
  for(const srcId of ['cls-1','u-link','u-own','l-own','a-own','l-legacy-copy','a-link','caller-should-be-ignored']){
    assert.equal(ids1.includes(srcId),false);
    assert.equal(ids2.includes(srcId),false);
  }

  // Preserved live nested links with fresh wrapper IDs
  assert.equal(classCopy1.units[0].reuse_mode,'link');
  assert.equal(classCopy1.units[0].library_id,'lib-unit-9');
  assert.equal(classCopy1.units[0].items,undefined);
  assert.equal(classCopy1.units[1].items[3].reuse_mode,'link');
  assert.equal(classCopy1.units[1].items[3].library_id,'lib-assign-4');

  // Legacy reuse_mode:'copy' stays independent owned content
  assert.equal(classCopy1.units[1].items[2].reuse_mode,undefined);
  assert.equal(classCopy1.units[1].items[2].library_id,undefined);
  assert.equal(classCopy1.units[1].items[2].comments[0].content.videos[0].assetId,'asset-legacy-1');

  // Preserved media/attachment IDs and stripped class-only fields
  const copiedLesson=classCopy1.units[1].items[0];
  assert.equal(copiedLesson.comments[0].content.videos[0].assetId,'asset-lesson-1');
  assert.equal(copiedLesson.comments[0].content.videos[0].durationMs,5000);
  assert.equal(copiedLesson.comments[1].content.richText[0].children[1].id,attachmentId);
  assert.equal(copiedLesson.comments[2].content.videos[0].assetId,'asset-comment-1');
  assert.equal(copiedLesson.comments[2].status,'draft');
  assert.equal(copiedLesson.comments.length,3);
  assert.ok(copiedLesson.comments.every(record => record.purpose==='instruction'));
  assert.deepEqual(copiedLesson.comments[0].owner,{scope:'library',libraryType:'class',entryId:classCopy1.id,itemId:copiedLesson.id});
  assert.equal(copiedLesson.comments_private,undefined);

  const copiedAssign=classCopy1.units[1].items[1];
  assert.equal(copiedAssign.comments[0].content.videos[0].assetId,'asset-assign-1');
  assert.equal(copiedAssign.grace_days,undefined);
  assert.equal(copiedAssign.submission_student_ids,undefined);
  assert.equal(copiedAssign.quiz_mode,true);
  assert.equal(commentDisplayText(copiedAssign.annotations[0]),'Which sign?');
  assert.notEqual(copiedAssign.annotations[0].id,'q1');
  assert.notEqual(copiedAssign.annotations[0].videoInstanceId,'assignment-video-video');
  assert.equal(copiedAssign.annotations[0].videoInstanceId,copiedAssign.comments[0].content.videos[0].instanceId);
  assert.equal(copiedAssign.annotations[0].question.correctOptionId,'one');

  // Mutating the returned copy does not affect the source
  copiedLesson.title='Mutated';
  copiedLesson.comments[0].content.videos[0].assetId='Mutated asset';
  copiedLesson.comments[1].content.richText[0].children[0].text='Mutated prompt';
  copiedAssign.annotations[0].content.richText[0].children[0].text='Mutated question';
  assert.deepEqual(classSource,classSnapshot);

  // Unit, assignment, and lesson copies with optional title override and duplicate titles
  const unitSource=classSource.units[1];
  const unitCopy=prepareLibraryCopy(unitSource,'unit',{title:'  Week 2 Template  ',allocate:makeAllocator('u')});
  assert.equal(unitCopy.library_type,'unit');
  assert.equal(unitCopy.title,'Week 2 Template');
  assert.equal(unitCopy.items.length,4);
  assert.equal(unitCopy.items[3].reuse_mode,'link');
  assert.equal(unitSource.title,'Week 2');

  const assignCopy=prepareLibraryCopy(unitSource.items[1],'assignment',{allocate:makeAllocator('a')});
  assert.equal(assignCopy.library_type,'assignment');
  assert.equal(assignCopy.title,'Dialogue');
  assert.equal(assignCopy.comments[0].content.videos[0].assetId,'asset-assign-1');
  assert.notEqual(assignCopy.id,unitSource.items[1].id);

  const lessonCopy=prepareLibraryCopy(unitSource.items[0],'lesson',{allocate:makeAllocator('l')});
  assert.equal(lessonCopy.library_type,'lesson');
  assert.equal(lessonCopy.title,'Fingerspelling');
  assert.equal(lessonCopy.comments[0].content.videos[0].assetId,'asset-lesson-1');
  assert.notEqual(lessonCopy.id,unitSource.items[0].id);

  // Library entries themselves can be copied (e.g. duplicate or cross-copy) with fresh IDs
  const duplicateLesson=prepareLibraryCopy(lessonCopy,'lesson',{allocate:makeAllocator('dup')});
  assert.equal(duplicateLesson.title,lessonCopy.title);
  assert.notEqual(duplicateLesson.id,lessonCopy.id);
  assert.equal(duplicateLesson.comments[0].content.videos[0].assetId,'asset-lesson-1');
  assert.notEqual(duplicateLesson.comments[0].id,lessonCopy.comments[0].id);
});

test('prepareLibraryCopy allows copying a linked Class while preserving its nested live links',()=>{
  const {prepareLibraryCopy}=libraryModel;
  const linkedClass={
    id:'cls-linked',
    title:'Linked ASL 101',
    library_id:'lib-cls-1',
    reuse_mode:'link',
    source:{mode:'link',library_id:'lib-cls-1'},
    synced_library_revision:2,
    units:[
      {id:'u1',title:'Linked Unit',library_id:'lib-u-1',reuse_mode:'link',source:{mode:'link',library_id:'lib-u-1'},items:[]}
    ]
  };
  const snapshot=structuredClone(linkedClass);

  const copy=prepareLibraryCopy(linkedClass,'class',{allocate:makeAllocator('lc')});
  assert.equal(copy.library_type,'class');
  assert.equal(copy.library_id,undefined);
  assert.equal(copy.reuse_mode,undefined);
  assert.equal(copy.synced_library_revision,undefined);
  assert.equal(copy.units[0].reuse_mode,'link');
  assert.equal(copy.units[0].library_id,'lib-u-1');
  assert.notEqual(copy.id,linkedClass.id);
  assert.notEqual(copy.units[0].id,'u1');
  assert.deepEqual(linkedClass,snapshot);
});

test('prepareLibraryCopy uses default ID allocator when options are omitted',()=>{
  const {prepareLibraryCopy}=libraryModel;
  const copy1=prepareLibraryCopy({id:'l1',type:'lesson',title:'Default Alloc'},'lesson');
  const copy2=prepareLibraryCopy({id:'l1',type:'lesson',title:'Default Alloc'},'lesson');
  assert.equal(copy1.title,'Default Alloc');
  assert.equal(copy2.title,'Default Alloc');
  assert.notEqual(copy1.id,'l1');
  assert.notEqual(copy1.id,copy2.id);
});

test('prepareLibraryCopy rejects unsupported sources and applies existing validation',()=>{
  const {prepareLibraryCopy}=libraryModel;

  // Response is supported by the current Feedback Library; unknown and folder types are not.
  assert.equal(prepareLibraryCopy({title:'Resp'},'response').library_type,'response');
  assert.throws(()=>prepareLibraryCopy({title:'Resp'},'teacher_response'),/library_type/);
  assert.throws(()=>prepareLibraryCopy({title:'Folder',entries:[]},'folder'),/library_type/);
  assert.throws(()=>prepareLibraryCopy({title:'Empty'},''),/library_type/);

  // Non-object sources
  assert.throws(()=>prepareLibraryCopy(null,'lesson'),/copy source/);
  assert.throws(()=>prepareLibraryCopy(undefined,'lesson'),/copy source/);
  assert.throws(()=>prepareLibraryCopy([],'unit'),/copy source/);
  assert.throws(()=>prepareLibraryCopy('text','class'),/copy source/);

  // Invalid allocator
  assert.throws(()=>prepareLibraryCopy({title:'Ok'},'lesson',{allocate:'bad'}),/allocate/);

  // Mismatched source library_type or type
  assert.throws(()=>prepareLibraryCopy({id:'r1',library_type:'response',title:'Resp'},'lesson'),/Unsupported copy source library_type/);
  assert.throws(()=>prepareLibraryCopy({id:'l1',library_type:'lesson',title:'Lesson'},'assignment'),/Unsupported copy source library_type/);
  assert.throws(()=>prepareLibraryCopy({id:'a1',type:'assignment',title:'Assign'},'lesson'),/Unsupported copy source type/);
  assert.throws(()=>prepareLibraryCopy({id:'l1',type:'lesson',title:'Lesson'},'unit'),/Unsupported copy source type/);
  assert.throws(()=>prepareLibraryCopy({id:'f1',type:'folder',title:'Folder'},'class'),/Unsupported copy source type/);

  // Direct-linked non-class sources
  assert.throws(()=>prepareLibraryCopy({id:'u1',title:'Linked Unit',library_id:'lib-u1',reuse_mode:'link'},'unit'),/linked unit/i);
  assert.throws(()=>prepareLibraryCopy({id:'l1',type:'lesson',title:'Linked Lesson',library_id:'lib-l1',reuse_mode:'link'},'lesson'),/linked lesson/i);
  assert.throws(()=>prepareLibraryCopy({id:'a1',type:'assignment',title:'Linked Assign',source:{mode:'link',library_id:'lib-a1'}},'assignment'),/linked assignment/i);

  // Explicit invalid title override
  assert.throws(()=>prepareLibraryCopy({title:'Valid'},'class',{title:'   '}),/Empty title/);
  assert.throws(()=>prepareLibraryCopy({title:'Valid'},'class',{title:123}),/title/);

  // Existing Library entry validation still enforced
  const badAsset=instruction('lesson','bad-asset',{assetId:''});
  assert.throws(()=>prepareLibraryCopy({title:'Bad Media',comments:[badAsset]},'lesson'),/assetId/);
  const badDuration=instruction('lesson','bad-duration',{assetId:'video'});
  badDuration.content.videos[0].durationMs=1.5;
  assert.throws(()=>prepareLibraryCopy({title:'Bad Duration',comments:[badDuration]},'lesson'),/durationMs/);
  assert.throws(()=>prepareLibraryCopy({title:'Bad Tag'},'lesson',{tags:['x'.repeat(61)]}),/Invalid library tag/);
  assert.throws(()=>prepareLibraryCopy({
    title:'Bad Quiz',
    comments:[instruction('assignment','video',{assetId:'video'})],
    annotations:[{
      id:'q1',owner:{scope:'class',classId:'cls-1',itemId:'assignment'},authorId:'teacher',authorRole:'teacher',
      purpose:'quizQuestion',status:'published',videoInstanceId:'video-video',timestampMs:3000,createdAt:1000,updatedAt:1000,
      content:{richText:createRichTextParagraph('Which sign?'),videos:[]},question:{format:'multiple_choice',options:[]}
    }]
  },'assignment'),/question|prompt|choices|timestamp/i);
});
