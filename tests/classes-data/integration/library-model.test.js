import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LIBRARY_TYPES,
  deterministicOccurrenceId,
  validateLibraryEntry,
  exportBranchToLibrary,
  instantiateFromLibrary,
  detachLinkInPlace,
  freezeClassLinks,
  reconcileClassAgainstLibraries,
  computeDeletionImpact
} from '../../../shared/classes-data/library-model.js';
import {definitionRevision, validateSingleClass} from '../../../shared/classes-data/model.js';
import {projectStudentClass} from '../../../shared/classes-data/class-projection.js';
import {libraryUrl,libraryType} from '../../../web/library-route.js';
import {applyCommand} from '../../../web/classes-data/render-model.js';
import {createAssessmentEditor} from '../../../web/classes-data/assessment-editor.js';
import {withAssessmentDocument} from '../../assessment-template-fixture.js';

function makeAllocator(prefix='id'){
  let n=0;
  return ()=>`${prefix}-${++n}`;
}

function makeLibComment({id, libraryType, entryId, itemId, text, videoId = null}){
  return {
    id,
    owner:{scope:'library',libraryType,entryId,itemId},
    authorId:'teacher:example',
    authorRole:'teacher',
    purpose:'instruction',
    content:{
      richText:text?[{type:'p',children:[{type:'text',text}]}]:[],
      videos:videoId?[{instanceId:'vi-'+id,assetId:videoId}]:[]
    },
    status:'published',
    parentId:null,
    videoInstanceId:null,
    timestampMs:null,
    createdAt:100,
    updatedAt:100
  };
}

function makeAssignmentLibraryEntry(overrides={}){
  return {
    id:'lib-assign-1',
    library_type:'assignment',
    title:'Greetings Practice',
    tags:['week1','asl1'],
    favorite:true,
    revision:2,
    comments:[
      makeLibComment({id:'c1',libraryType:'assignment',entryId:'lib-assign-1',itemId:'lib-assign-1',text:'Sign hello clearly.'}),
      makeLibComment({id:'c1-vid',libraryType:'assignment',entryId:'lib-assign-1',itemId:'lib-assign-1',text:'',videoId:'vid-1'})
    ],
    expected_response_format:'video',
    ...overrides
  };
}

function makeLessonLibraryEntry(overrides={}){
  return {
    id:'lib-lesson-1',
    library_type:'lesson',
    title:'Deaf Culture Intro',
    tags:['culture'],
    favorite:false,
    revision:1,
    comments:[
      makeLibComment({id:'c2',libraryType:'lesson',entryId:'lib-lesson-1',itemId:'lib-lesson-1',text:'Read notes.'}),
      makeLibComment({id:'c2-vid',libraryType:'lesson',entryId:'lib-lesson-1',itemId:'lib-lesson-1',text:'',videoId:'vid-2'})
    ],
    ...overrides
  };
}

function makeUnitLibraryEntry(overrides={}){
  return {
    id:'lib-unit-1',
    library_type:'unit',
    title:'Unit 1: Greetings',
    tags:['unit1'],
    favorite:false,
    revision:3,
    items:[
      {
        id:'slot-item-1',
        slot_id:'slot-w1',
        type:'assignment',
        title:'Week 1 Practice',
        library_id:'lib-assign-1',
        reuse_mode:'link',
        source:{mode:'link',library_id:'lib-assign-1'}
      },
      {
        id:'slot-item-2',
        slot_id:'slot-owned-lesson',
        type:'lesson',
        title:'Unit Owned Lesson',
        comments:[makeLibComment({id:'c3',libraryType:'unit',entryId:'lib-unit-1',itemId:'slot-item-2',text:'Owned lesson note'})]
      },
      {
        id:'slot-item-3',
        slot_id:'slot-w15',
        type:'assignment',
        title:'Week 15 Practice',
        library_id:'lib-assign-1',
        reuse_mode:'link',
        source:{mode:'link',library_id:'lib-assign-1'}
      }
    ],
    ...overrides
  };
}

function makeClassLibraryEntry(overrides={}){
  return {
    id:'lib-class-1',
    library_type:'class',
    title:'ASL 101 Template',
    tags:['asl101'],
    favorite:true,
    revision:4,
    units:[
      {
        id:'u-slot-linked',
        slot_id:'slot-unit-linked',
        title:'Unit 1: Greetings',
        library_id:'lib-unit-1',
        reuse_mode:'link',
        source:{mode:'link',library_id:'lib-unit-1'}
      },
      {
        id:'u-slot-owned',
        slot_id:'slot-unit-owned',
        title:'Owned Unit',
        items:[
          {
            id:'owned-assign-node',
            slot_id:'slot-owned-assign',
            type:'assignment',
            title:'Owned Midterm',
            comments:[makeLibComment({id:'c4',libraryType:'class',entryId:'lib-class-1',itemId:'owned-assign-node',text:'Midterm instructions'})],
            expected_response_format:'both'
          },
          {
            id:'linked-lesson-node',
            slot_id:'slot-linked-lesson',
            type:'lesson',
            title:'Deaf Culture Intro',
            library_id:'lib-lesson-1',
            reuse_mode:'link',
            source:{mode:'link',library_id:'lib-lesson-1'}
          }
        ]
      }
    ],
    ...overrides
  };
}

test('Trap 1: definitionRevision excludes link provenance, detach, and freeze metadata',async()=>{
  const entry=makeAssignmentLibraryEntry();
  const linked=await instantiateFromLibrary(entry,{mode:'link',parentCourseId:'c1',allocate:makeAllocator('occ')});
  const rev1=linked.definition_revision;
  assert.equal(await definitionRevision(linked),rev1);

  const course={
    id:'c1',title:'ASL 101',publication_state:'published',starts_at:1000,ends_at:5000,
    revision:1,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,
    units:[{id:'u1',title:'Unit 1',publication_state:'published',starts_at:1000,ends_at:5000,items:[linked]}]
  };
  await validateSingleClass(course);

  const detached=detachLinkInPlace(course,linked.id);
  const detachedItem=detached.units[0].items[0];
  assert.equal(detachedItem.id,linked.id);
  assert.equal(detachedItem.library_id,undefined);
  assert.equal(detachedItem.reuse_mode,undefined);
  assert.equal(await definitionRevision(detachedItem),rev1);
  await validateSingleClass(detached);

  const frozen=freezeClassLinks(course);
  const frozenItem=frozen.units[0].items[0];
  assert.equal(frozenItem.id,linked.id);
  assert.equal(frozenItem.library_id,undefined);
  assert.equal(await definitionRevision(frozenItem),rev1);
  await validateSingleClass(frozen);

  const tombstoned={...linked,publication_state:'published',source_deleted:true};
  assert.equal(await definitionRevision(tombstoned),rev1);
  const studentView=projectStudentClass({...course,units:[{...course.units[0],items:[tombstoned]}]});
  assert.equal(studentView.units[0].items[0].source_deleted,true);
  assert.equal(studentView.units[0].items[0].library_id,undefined);
  assert.equal(studentView.units[0].items[0].source_chain,undefined);
});

test('exportBranchToLibrary strips class-only fields and stops at live links',()=>{
  assert.deepEqual(LIBRARY_TYPES,['class','unit','assignment','lesson','response']);
  const sourceClass={
    id:'c-src',title:'ASL 101 Fall',publication_state:'published',starts_at:1000,ends_at:9000,
    start_origin:'scheduled',end_origin:'scheduled',revision:5,timezone:'America/New_York',deadline_time:'17:00',
    tags:['fall'],favorite:true,video_retention_days:180,allow_content_export:true,allow_video_comments:false,
    units:[
      {
        id:'u-linked',title:'Linked Unit',publication_state:'published',starts_at:1000,ends_at:4000,
        library_id:'lib-unit-1',reuse_mode:'link',source:{mode:'link',library_id:'lib-unit-1'},
        items:[{id:'ignored-child',type:'lesson',title:'Should stop at link',publication_state:'published',starts_at:null,ends_at:null}]
      },
      {
        id:'u-owned',title:'Owned Unit',publication_state:'published',starts_at:5000,ends_at:9000,
        items:[
          {
            id:'a-owned',type:'assignment',title:'Final Video',publication_state:'published',starts_at:5000,ends_at:8000,
            grace_days:3,closes_at:8259200000,close_origin:'scheduled',submission_student_ids:['s1','s2'],
            comments:[{...makeLibComment({id:'c-study',libraryType:'class',entryId:'c-src',itemId:'a-owned',text:'Sign 5 sentences.'}),owner:{scope:'class',classId:'c-src',itemId:'a-owned'}}],
            assessment:{type:'submission',response_mode:'both',continuous_recording:true,timed_recording:true,time_limit_seconds:90,max_attempts:2}
          },
          {
            id:'l-linked',type:'lesson',title:'Culture Link',publication_state:'draft',starts_at:null,ends_at:null,
            comments_private:true,library_id:'lib-lesson-1',reuse_mode:'link',source:{mode:'link',library_id:'lib-lesson-1'}
          }
        ]
      }
    ]
  };

  const exported=exportBranchToLibrary(sourceClass,'class',{id:'lib-exported-class',allocate:makeAllocator('exp'),tags:['reusable'],favorite:true});
  assert.equal(exported.library_type,'class');
  assert.equal(exported.units.length,2);
  assert.equal(exported.units[0].reuse_mode,'link');
  assert.equal(exported.units[0].library_id,'lib-unit-1');
  assert.equal(exported.units[0].items,undefined);

  const exportedAssign=exported.units[1].items[0];
  assert.equal(exportedAssign.expected_response_format,'both');
  assert.equal(exportedAssign.grace_days,undefined);
  assert.equal(exportedAssign.continuous_recording,undefined);
  assert.equal(exportedAssign.max_attempts,undefined);
  assert.equal(exportedAssign.submission_student_ids,undefined);
  assert.equal(exportedAssign.comments.length,1);
  assert.notEqual(exportedAssign.id,'a-owned');

  assert.equal(exported.units[1].items[1].reuse_mode,'link');
  assert.equal(exported.units[1].items[1].library_id,'lib-lesson-1');

  assert.throws(()=>validateLibraryEntry({...makeAssignmentLibraryEntry(),starts_at:1000}),/class-only field starts_at/);
  assert.throws(()=>validateLibraryEntry({...makeAssignmentLibraryEntry(),max_attempts:2}),/class-only field max_attempts/);
  assert.throws(()=>validateLibraryEntry({...makeLessonLibraryEntry(),comments_private:true}),/class-only field comments_private/);
  assert.throws(()=>validateLibraryEntry({...makeAssignmentLibraryEntry(),quiz:{written_response_enabled:false,questions:[],extra:1}}),/unknown quiz/);

  const legacyCopyUnit={
    id:'u-legacy-copy',title:'Legacy Copy Unit',items:[
      {id:'lc1',type:'lesson',title:'Copied Lesson',library_id:'lib-lesson-1',reuse_mode:'copy',source:{mode:'copy',library_id:'lib-lesson-1'},comments:[{...makeLibComment({id:'c-lc',libraryType:'unit',entryId:'u-legacy-copy',itemId:'lc1',text:'Local edit'}),owner:{scope:'class',classId:'u-legacy-copy',itemId:'lc1'}}]}
    ]
  };
  const exportedLegacy=exportBranchToLibrary(legacyCopyUnit,'unit',{id:'lib-exp-lc',allocate:makeAllocator('lc')});
  assert.equal(exportedLegacy.items[0].reuse_mode,undefined);
  assert.equal(exportedLegacy.items[0].library_id,undefined);
  assert.equal(exportedLegacy.items[0].comments[0].content.richText[0].children[0].text,'Local edit');
});

test('instantiateFromLibrary preserves repeated links with deterministic occurrence IDs and class copy preserves nested links',async()=>{
  const librariesById=new Map([
    ['lib-assign-1',makeAssignmentLibraryEntry()],
    ['lib-lesson-1',makeLessonLibraryEntry()],
    ['lib-unit-1',makeUnitLibraryEntry()],
    ['lib-class-1',makeClassLibraryEntry()]
  ]);

  const u1=await instantiateFromLibrary(librariesById.get('lib-unit-1'),{mode:'link',parentCourseId:'class-A',allocate:makeAllocator('unit-occ-A'),librariesById});
  const u2=await instantiateFromLibrary(librariesById.get('lib-unit-1'),{mode:'link',parentCourseId:'class-B',allocate:makeAllocator('unit-occ-B'),librariesById});
  assert.equal(u1.items.length,3);
  assert.notEqual(u1.items[0].id,u1.items[2].id);
  assert.notEqual(u1.items[0].id,u2.items[0].id);
  assert.equal(u1.items[0].id,await deterministicOccurrenceId('class-A','unit-occ-A-1','slot-w1'));
  assert.equal(u1.items[2].id,await deterministicOccurrenceId('class-A','unit-occ-A-1','slot-w15'));
  assert.equal(u1.items[0].response_mode_override,null);
  assert.equal(u1.items[0].assessment.response_mode,'video');

  const linkedClass=await instantiateFromLibrary(librariesById.get('lib-class-1'),{mode:'link',allocate:makeAllocator('cls'),title:'ASL 101 Sec A',librariesById});
  assert.equal(linkedClass.title,'ASL 101 Sec A');
  assert.equal(linkedClass.reuse_mode,'link');
  assert.equal(linkedClass.synced_library_revision,4);
  assert.equal(linkedClass.publication_state,'draft');
  assert.equal(linkedClass.starts_at,null);
  assert.equal(linkedClass.ends_at,null);
  assert.equal(linkedClass.units[0].reuse_mode,'link');
  assert.equal(linkedClass.units[1].reuse_mode,undefined);
  assert.deepEqual(linkedClass.units[1].source_chain,['lib-class-1']);
  assert.equal(linkedClass.units[1].items[0].reuse_mode,undefined);
  assert.equal(linkedClass.units[1].items[1].reuse_mode,'link');

  const copiedClass=await instantiateFromLibrary(librariesById.get('lib-class-1'),{mode:'copy',allocate:makeAllocator('copy'),title:'ASL 101 Sec B',librariesById});
  assert.equal(copiedClass.reuse_mode,undefined);
  assert.equal(copiedClass.library_id,undefined);
  assert.equal(copiedClass.units[0].reuse_mode,'link');
  assert.equal(copiedClass.units[1].source_chain,undefined);
  assert.equal(copiedClass.units[1].items[1].reuse_mode,'link');
  await validateSingleClass(linkedClass);
  await validateSingleClass(copiedClass);
});

test('detachLinkInPlace enforces linked-ancestor hierarchy and preserves occurrence IDs and nested links',async()=>{
  const librariesById=new Map([
    ['lib-assign-1',makeAssignmentLibraryEntry()],
    ['lib-lesson-1',makeLessonLibraryEntry()],
    ['lib-unit-1',makeUnitLibraryEntry()],
    ['lib-class-1',makeClassLibraryEntry()]
  ]);
  const course=await instantiateFromLibrary(librariesById.get('lib-class-1'),{mode:'link',allocate:makeAllocator('det'),librariesById});
  const linkedUnitId=course.units[0].id;
  const linkedItemId=course.units[0].items[0].id;

  assert.throws(()=>detachLinkInPlace(course,linkedUnitId),{code:'LINKED_ANCESTOR'});
  assert.throws(()=>detachLinkInPlace(course,linkedItemId),{code:'LINKED_ANCESTOR'});

  const afterRootDetach=detachLinkInPlace(course,course.id);
  assert.equal(afterRootDetach.library_id,undefined);
  assert.equal(afterRootDetach.units[0].id,linkedUnitId);
  assert.equal(afterRootDetach.units[0].reuse_mode,'link');
  assert.deepEqual(afterRootDetach.units[0].source_chain,['lib-unit-1']);
  assert.equal(afterRootDetach.units[1].source_chain,undefined);
  assert.equal(afterRootDetach.units[1].items[1].reuse_mode,'link');
  assert.deepEqual(afterRootDetach.units[1].items[1].source_chain,['lib-lesson-1']);

  assert.throws(()=>detachLinkInPlace(afterRootDetach,linkedItemId),{code:'LINKED_ANCESTOR'});
  const afterUnitDetach=detachLinkInPlace(afterRootDetach,linkedUnitId);
  assert.equal(afterUnitDetach.units[0].reuse_mode,undefined);
  assert.equal(afterUnitDetach.units[0].items[0].id,linkedItemId);
  assert.equal(afterUnitDetach.units[0].items[0].reuse_mode,'link');
  assert.equal(afterUnitDetach.units[0].items[1].source_chain,undefined);
});

test('reconcileClassAgainstLibraries handles edits, drafts, deleted sources, overrides, inactive skip, and cross-unit move conflicts',async()=>{
  const assignLib=makeAssignmentLibraryEntry();
  const lessonLib=makeLessonLibraryEntry();
  const unitLib=makeUnitLibraryEntry();
  const classLib=makeClassLibraryEntry();
  const librariesById=new Map([
    ['lib-assign-1',assignLib],
    ['lib-lesson-1',lessonLib],
    ['lib-unit-1',unitLib],
    ['lib-class-1',classLib]
  ]);

  const course=await instantiateFromLibrary(classLib,{mode:'link',allocate:makeAllocator('rec'),librariesById});
  course.publication_state='published';
  course.starts_at=1000;
  course.ends_at=100000;
  // Customize class settings on linked assignment occurrences
  const w1=course.units[0].items[0];
  const w15=course.units[0].items[2];
  w1.publication_state='published';
  w1.assessment.max_attempts=2;
  w15.response_mode_override='written';
  w15.assessment.response_mode='written';
  w15.definition_revision=await definitionRevision(w15);

  // Edit Library assignment + add new lesson to unit + move owned assignment between units (valid schedule)
  assignLib.comments=[makeLibComment({id:'c1',libraryType:'assignment',entryId:'lib-assign-1',itemId:'lib-assign-1',text:'Updated instructions'})];
  assignLib.expected_response_format='both';
  unitLib.items.push({id:'slot-new-l',slot_id:'slot-new-lesson',type:'lesson',title:'Newly Added Draft Lesson',comments:[]});

  const rec1=await reconcileClassAgainstLibraries({course,librariesById,libraryRevision:10,now:5000});
  assert.equal(rec1.blocked,false);
  assert.equal(rec1.changed,true);
  assert.equal(rec1.course.synced_library_revision,10);
  const updatedW1=rec1.course.units[0].items[0];
  const updatedW15=rec1.course.units[0].items[2];
  assert.equal(updatedW1.comments[0].content.richText[0].children[0].text,'Updated instructions');
  assert.equal(updatedW1.assessment.max_attempts,2);
  assert.equal(updatedW1.assessment.response_mode,'both'); // inherited null override updated
  assert.equal(updatedW15.assessment.response_mode,'written'); // explicit override preserved
  const newDraft=rec1.course.units[0].items[3];
  assert.equal(newDraft.title,'Newly Added Draft Lesson');
  assert.equal(newDraft.publication_state,'draft');
  assert.equal(newDraft.starts_at,null);

  // Trap 4: Delete unit child with w1 started and w15 unstarted; also delete linked lesson
  const removedLessonId=rec1.course.units[0].items[1].id;
  unitLib.items=unitLib.items.filter(x=>x.slot_id==='slot-new-lesson');
  librariesById.delete('lib-lesson-1');
  const rec2=await reconcileClassAgainstLibraries({
    course:rec1.course,
    librariesById,
    startedAssignmentIds:new Set([w1.id]),
    libraryRevision:11,
    now:5000
  });
  assert.equal(rec2.blocked,false);
  assert.ok(rec2.removedLessonIds.includes(removedLessonId));
  assert.equal(rec2.course.units[0].items.some(i=>i.id===w15.id),false);
  const retainedW1=rec2.course.units[0].items.find(i=>i.id===w1.id);
  assert.equal(retainedW1.source_deleted,true);

  // Trap 4b: Delete entire linked Unit while w1 is started -> keeps unit shell
  librariesById.delete('lib-unit-1');
  const rec3=await reconcileClassAgainstLibraries({
    course:rec2.course,
    librariesById,
    startedAssignmentIds:new Set([w1.id]),
    libraryRevision:12,
    now:5000
  });
  assert.equal(rec3.course.units[0].source_deleted,true);
  assert.deepEqual(rec3.course.units[0].items.map(i=>i.id),[w1.id]);

  // Inactive class skip
  const inactiveRec=await reconcileClassAgainstLibraries({course:rec3.course,librariesById,libraryRevision:99,now:200000});
  assert.equal(inactiveRec.changed,false);
  assert.equal(inactiveRec.revisionUpdated,false);

  // Trap 7: Cross-unit move violating schedule hierarchy blocks cleanly
  const moveLib=makeClassLibraryEntry({
    id:'lib-move',
    units:[
      {id:'u1',slot_id:'su1',title:'Unit 1',items:[{id:'m1',slot_id:'sm1',type:'assignment',title:'Move Me',comments:[]}]},
      {id:'u2',slot_id:'su2',title:'Unit 2',items:[]}
    ]
  });
  const moveCourse=await instantiateFromLibrary(moveLib,{mode:'link',allocate:makeAllocator('mv')});
  moveCourse.starts_at=Date.UTC(2027,0,1);
  moveCourse.ends_at=Date.UTC(2027,0,31);
  moveCourse.units[0].starts_at=Date.UTC(2027,0,1);
  moveCourse.units[0].ends_at=Date.UTC(2027,0,10);
  moveCourse.units[0].items[0].starts_at=Date.UTC(2027,0,5);
  moveCourse.units[0].items[0].ends_at=Date.UTC(2027,0,6);
  moveCourse.units[1].starts_at=Date.UTC(2027,0,20);
  moveCourse.units[1].ends_at=Date.UTC(2027,0,30);
  const movedItem=moveLib.units[0].items.shift();
  moveLib.units[1].items.push(movedItem);

  const blocked=await reconcileClassAgainstLibraries({
    course:moveCourse,
    librariesById:new Map([['lib-move',moveLib]]),
    libraryRevision:50,
    now:Date.UTC(2026,0,1)
  });
  assert.equal(blocked.blocked,true);
  assert.equal(blocked.reason,'SCHEDULE_CONFLICT');
  assert.equal(blocked.course.units[0].items.length,1);
  assert.equal(blocked.course.synced_library_revision,4);
});

test('copyClass clears schedules, origins, grace_days, and root links while keeping nested links',async()=>{
  const librariesById=new Map([
    ['lib-assign-1',makeAssignmentLibraryEntry()],
    ['lib-lesson-1',makeLessonLibraryEntry()],
    ['lib-unit-1',makeUnitLibraryEntry()],
    ['lib-class-1',makeClassLibraryEntry()]
  ]);
  const course=await instantiateFromLibrary(librariesById.get('lib-class-1'),{mode:'link',allocate:makeAllocator('cp'),librariesById});
  course.publication_state='published';
  course.starts_at=Date.UTC(2026,0,1);
  course.ends_at=Date.UTC(2026,4,1);
  course.start_origin='scheduled';
  course.end_origin='scheduled';
  course.units[0].starts_at=Date.UTC(2026,0,5);
  course.units[0].ends_at=Date.UTC(2026,1,1);
  course.units[0].items[0].starts_at=Date.UTC(2026,0,6);
  course.units[0].items[0].ends_at=Date.UTC(2026,0,10);
  course.units[0].items[0].grace_days=4;
  course.units[0].items[0].closes_at=Date.UTC(2026,0,14);

  const next=applyCommand({classes:[]},{type:'copy',target_id:course.id,new_id:'new-term',title:'ASL 101 Spring'},{
    inactiveClasses:[course],
    now:()=>Date.UTC(2026,6,1)
  }).workspace.classes[0];

  assert.equal(next.id,'new-term');
  assert.equal(next.publication_state,'draft');
  assert.equal(next.starts_at,null);
  assert.equal(next.ends_at,null);
  assert.equal(next.start_origin,undefined);
  assert.equal(next.library_id,undefined);
  assert.equal(next.units[0].starts_at,null);
  assert.equal(next.units[0].ends_at,null);
  assert.equal(next.units[0].reuse_mode,'link');
  assert.equal(next.units[0].items[0].starts_at,null);
  assert.equal(next.units[0].items[0].ends_at,null);
  assert.equal(next.units[0].items[0].grace_days,0);
  assert.equal(next.units[0].items[0].closes_at,null);
});

test('computeDeletionImpact counts active classes and occurrences and skips inactive or detached items',async()=>{
  const librariesById=new Map([
    ['lib-assign-1',makeAssignmentLibraryEntry()],
    ['lib-lesson-1',makeLessonLibraryEntry()],
    ['lib-unit-1',makeUnitLibraryEntry()]
  ]);
  const activeCourse={
    id:'c-act',title:'Active',publication_state:'published',starts_at:100,ends_at:10000,
    revision:1,timezone:'UTC',deadline_time:'23:59',tags:[],favorite:false,
    units:[await instantiateFromLibrary(librariesById.get('lib-unit-1'),{mode:'link',parentCourseId:'c-act',allocate:makeAllocator('u-act'),librariesById})]
  };
  const endedCourse={
    ...structuredClone(activeCourse),
    id:'c-ended',
    ends_at:500
  };
  const uDetachedUnit=await instantiateFromLibrary(librariesById.get('lib-unit-1'),{mode:'link',parentCourseId:'c-detached-unit',allocate:makeAllocator('u-du'),librariesById});
  const detachedUnitCourse=detachLinkInPlace({
    ...structuredClone(activeCourse),
    id:'c-detached-unit',
    units:[uDetachedUnit]
  },'u-du-1');
  const uDetachedItem=await instantiateFromLibrary(librariesById.get('lib-unit-1'),{mode:'link',parentCourseId:'c-detached-item',allocate:makeAllocator('u-di'),librariesById});
  let detachedItemCourse=detachLinkInPlace({
    ...structuredClone(activeCourse),
    id:'c-detached-item',
    units:[uDetachedItem]
  },'u-di-1');
  detachedItemCourse=detachLinkInPlace(detachedItemCourse,uDetachedItem.items[0].id);
  const impact=computeDeletionImpact({activeClasses:[activeCourse,endedCourse,detachedUnitCourse,detachedItemCourse],targetLibraryId:'lib-assign-1',now:1000});
  assert.equal(impact.class_count,3);
  assert.equal(impact.assignment_occurrence_count,5);
});

test('createAssessmentEditor supports libraryMode and linked inheritedResponseMode without freezing overrides',()=>{
  withAssessmentDocument(()=>{
    const libEditor=createAssessmentEditor({expected_response_format:'written'},{libraryMode:true});
    const libInputs=libEditor.element.querySelectorAll(n=>n.tagName==='INPUT');
    assert.equal(libInputs.filter(i=>i.type==='number'||i.type==='checkbox').length,0);
    assert.deepEqual(libEditor.changedPatch(),{});
    const videoRadio=libInputs.find(i=>i.value==='video');
    videoRadio.checked=true;
    for(const r of libInputs)if(r!==videoRadio)r.checked=false;
    videoRadio.onchange();
    assert.deepEqual(libEditor.changedPatch(),{expected_response_format:'video'});

    const linkedEditor=createAssessmentEditor({
      response_mode_override:null,
      assessment:{type:'submission',response_mode:'video',continuous_recording:false,timed_recording:false,time_limit_seconds:null,max_attempts:null}
    },{inheritedResponseMode:'video'});
    const inputs=linkedEditor.element.querySelectorAll(n=>n.tagName==='INPUT');
    const inheritBox=inputs.find(i=>i.type==='checkbox');
    const attemptsInput=inputs.find(i=>i.type==='number'&&i.placeholder==='Unlimited');
    assert.equal(inheritBox.checked,true);
    attemptsInput.value='3';
    attemptsInput.oninput();
    const patchWithOverrideNull=linkedEditor.changedPatch();
    assert.equal(patchWithOverrideNull.response_mode_override,undefined);
    assert.equal(patchWithOverrideNull.assessment.max_attempts,3);
    assert.equal(patchWithOverrideNull.assessment.response_mode,'video');

    inheritBox.checked=false;
    inheritBox.onchange();
    const writtenRadio=inputs.find(i=>i.type==='radio'&&i.value==='written');
    writtenRadio.checked=true;
    for(const r of inputs)if(r.type==='radio'&&r!==writtenRadio)r.checked=false;
    writtenRadio.onchange();
    const patchOverridden=linkedEditor.changedPatch();
    assert.equal(patchOverridden.response_mode_override,'written');
    assert.equal(patchOverridden.assessment.response_mode,'written');
  });
});

test('Class Library route is independent of the existing library routes',()=>{
  assert.equal(libraryUrl('class'),'/library?type=class');
  assert.equal(libraryType('?type=class'),'class');
  assert.equal(libraryType('?type=unit'),'composition');
  assert.equal(libraryType('?type=lesson'),'unit');
  assert.equal(libraryType('?type=assignment'),'assignment');
  assert.equal(libraryType('?type=feedback'),'response');
});
test('Class Library copies preserve nested links and validate as new drafts in Classes',async()=>{
  const libraries=new Map([
    ['lib-assign-1',makeAssignmentLibraryEntry()],
    ['lib-lesson-1',makeLessonLibraryEntry()],
    ['lib-unit-1',makeUnitLibraryEntry()]
  ]);
  const source=makeClassLibraryEntry();
  const course={...await instantiateFromLibrary(source,{mode:'copy',title:'Next semester',librariesById:libraries}),timezone:'America/New_York',deadline_time:'17:00'};
  assert.equal(course.title,'Next semester');
  assert.equal(course.timezone,'America/New_York');
  assert.equal(course.deadline_time,'17:00');
  assert.equal(course.publication_state,'draft');
  assert.equal(course.starts_at,null);
  assert.equal(course.ends_at,null);
  assert.notEqual(course.id,source.id);
  assert.equal(course.units[0].items.length,3);
  assert.equal(course.units[0].items[0].comments[1].content.videos[0].assetId,'vid-1');
  assert.equal(course.library_id,undefined);
  assert.ok(course.units.some(unit=>unit.library_id==='lib-unit-1'));
  assert.ok(course.units.flatMap(unit=>unit.items).some(item=>item.library_id==='lib-assign-1'));
  await validateSingleClass(course);
  const workspace={schema_version:1,teacher_id:'teacher-1',revision:0,classes:[]};
  const result=applyCommand(workspace,{type:'create_from_library',entity:course}).workspace;
  assert.equal(result.classes[0].id,course.id);
  assert.equal(result.classes[0].units[0].items.length,3);
  assert.equal(workspace.classes.length,0);
  assert.throws(()=>applyCommand(result,{type:'create_from_library',entity:course}),/Invalid new class template instance/);
  await assert.rejects(instantiateFromLibrary(source,{mode:'copy'}),/unavailable/);
});

import {prepareLibrarySync} from '../../../web/classes-data/assignment-splits.js';
import {protectedContentChanged} from '../../../shared/classes-data/protected-instructions.js';
import {savedWorkRows} from '../../../web/saved-work.js';

test('protected comparison covers nested rich instructions, videos and both kinds of questions',async()=>{
  const original=makeAssignmentLibraryEntry({
    annotations:[
      {
        id:'ann-ti',
        owner:{scope:'library',libraryType:'assignment',entryId:'lib-assign-1',itemId:'lib-assign-1'},
        authorId:'teacher:example',
        authorRole:'teacher',
        purpose:'timedInstruction',
        videoInstanceId:'vi-c1-vid',
        timestampMs:1000,
        content:{richText:[{type:'p',children:[{type:'text',text:'Timed instruction'}]}],videos:[]},
        status:'published',
        createdAt:100,
        updatedAt:100
      },
      {
        id:'ann-q',
        owner:{scope:'library',libraryType:'assignment',entryId:'lib-assign-1',itemId:'lib-assign-1'},
        authorId:'teacher:example',
        authorRole:'teacher',
        purpose:'quizQuestion',
        videoInstanceId:'vi-c1-vid',
        timestampMs:2000,
        content:{richText:[{type:'p',children:[{type:'text',text:'Which?'}]}],videos:[]},
        question:{format:'multiple_choice',options:[{id:'o1',text:'a'},{id:'o2',text:'b'}],correctOptionId:'o1'},
        status:'published',
        createdAt:100,
        updatedAt:100
      }
    ]
  });
  const wrap=entry=>({library_type:'class',units:[{items:[entry]}]});
  for(const edit of [
    x=>x.comments.splice(1,1),
    x=>x.comments[0].content.richText[0].children[0].text='Changed',
    x=>x.comments[1].content.videos[0].assetId='new',
    x=>x.annotations[0].content.richText[0].children[0].text='Revised',
    x=>x.annotations[0].timestampMs++,
    x=>x.annotations[1].question.options[1].text='c',
    x=>x.annotations[1].timestampMs++,
    x=>x.comments.push(makeLibComment({id:'next',libraryType:'assignment',entryId:'lib-assign-1',itemId:'lib-assign-1',text:'More'}))
  ]){
    const changed=structuredClone(original);edit(changed);
    assert.ok(protectedContentChanged(wrap(original),wrap(changed)));
    assert.notEqual(await definitionRevision(original),await definitionRevision(changed));
  }
  const metadata=structuredClone(original);
  metadata.annotations.push({
    ...structuredClone(original.annotations[0]),
    id:'ann-draft',
    status:'draft'
  });
  metadata.comments.push({...makeLibComment({id:'draft',libraryType:'assignment',entryId:'lib-assign-1',itemId:'lib-assign-1',text:'Private'}),status:'draft'});
  Object.assign(metadata,{title:'Other',tags:[],favorite:false,expected_response_format:'written'});
  assert.equal(protectedContentChanged(original,metadata),false);
  assert.equal(await definitionRevision(original),await definitionRevision(metadata));
});

test('nested linked class and unit copies survive repeated refresh, closed and removed-only splits',async()=>{
  const entries=[makeAssignmentLibraryEntry(),makeLessonLibraryEntry(),makeUnitLibraryEntry(),makeClassLibraryEntry()];
  const librariesById=new Map(entries.map(e=>[e.id,e]));
  const course=await instantiateFromLibrary(entries[3],{mode:'link',librariesById});
  const [direct,,closed]=course.units[0].items,owned=course.units[1].items[0];
  closed.closes_at=4000;closed.close_origin='manual_close';
  const read=async(_,ids)=>ids.map(id=>({id,retained:true,authorized:['a','b'],
    started:id===owned.id?['a','b']:id===direct.id?[]:['a']}));
  const sync=course=>prepareLibrarySync({course,librariesById,now:5000},read);
  entries[0].comments[0].content.richText[0].children[0].text='New';
  entries[3].units[1].items[0].comments[0].content.richText[0].children[0].text='New owned';
  const first=await sync(course);
  assert.equal(first.sync_ops.length,3);
  assert.equal(first.sync_ops.filter(op=>op.newId).length,1);
  const sibling=first.course.units[0].items.find(item=>item.template_slot_id===direct.template_slot_id);
  assert.notEqual(sibling.id,direct.id);assert.equal(sibling.id,sibling.group_id);
  const second=await sync(first.course),third=await sync(second.course);
  assert.equal(third.unchanged,true);
  for(const source of [direct,closed,owned]){
    const original=third.course.units.flatMap(u=>u.items).filter(item=>item.id===source.id);
    assert.equal(original.length,1);assert.deepEqual(original[0].comments,source.comments);
    assert.equal(original[0].source_deleted,undefined);
    assert.equal(original[0].source_chain,undefined);
  }
  entries[0].comments[0].content.richText[0].children[0].text=direct.comments[0].content.richText[0].children[0].text;
  entries[3].units[1].items[0].comments[0].content.richText[0].children[0].text=owned.comments[0].content.richText[0].children[0].text;
  assert.equal((await sync(course)).sync_ops.length,0);
  assert.equal((await sync(third.course)).sync_ops.length,1);
});

test('saved work discovery retains removed and changed work and isolates accounts',()=>{
  const keys=[['written-response-blob','s','a','old'],['written-response-blob','another','a','old']].map(k=>JSON.stringify(k));
  const rows=savedWorkRows('s',[{id:'a',definition_revision:'new'}],{b:{pending_quiz:{assignment_version:'old',answers:[{answer:'A'}]}}},
    {length:2,key:i=>keys[i],getItem:()=> 'Draft'});
  assert.deepEqual(rows.map(r=>r.kind),['Quiz','Writing']);
});
