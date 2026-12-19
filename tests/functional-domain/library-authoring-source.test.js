import test from 'node:test';
import assert from 'node:assert/strict';
import {authoringKey} from '../../web/studio-authoring.js';
import {libraryNode,libraryStudioUrl,resolveLibraryAuthoringSource} from '../../web/classes-data/library-catalog.js';

function sampleDocuments(){
  const lessonEntry={id:'lib-lesson-1',library_type:'lesson',title:'Standalone Lesson',tags:[],favorite:false,revision:1};
  const assignmentEntry={id:'lib-assign-1',library_type:'assignment',title:'Standalone Assignment',tags:[],favorite:false,revision:1};
  const unitLesson={id:'u-lesson-1',type:'lesson',title:'Unit Lesson'};
  const unitAssignment={id:'u-assign-1',type:'assignment',title:'Unit Assignment'};
  const unitLinked={id:'u-linked-1',type:'lesson',title:'Linked Lesson',library_id:'lib-lesson-1',reuse_mode:'link',source:{mode:'link',library_id:'lib-lesson-1'}};
  const unitSourceLinkOnly={id:'u-source-link',type:'assignment',title:'Source Link Only',reuse_mode:'copy',source:{mode:'link'}};
  const unitBareLink={id:'u-bare-link',type:'lesson',title:'Bare Link',library_id:'lib-lesson-1'};
  const unitCopiedReuse={id:'u-copy-reuse',type:'lesson',title:'Copied Reuse',reuse_mode:'copy',library_id:'lib-lesson-1'};
  const unitCopiedSource={id:'u-copy-source',type:'assignment',title:'Copied Source',source:{mode:'copy',library_id:'lib-assign-1'},library_id:'lib-assign-1'};
  const unitEntry={
    id:'lib-unit-1',
    library_type:'unit',
    title:'Unit Template',
    tags:[],
    favorite:false,
    revision:1,
    items:[null,unitLesson,unitAssignment,unitLinked,unitSourceLinkOnly,unitBareLink,unitCopiedReuse,unitCopiedSource]
  };
  const classOwnedLesson={id:'c-lesson-1',type:'lesson',title:'Class Lesson'};
  const classOwnedAssignment={id:'c-assign-1',type:'assignment',title:'Class Assignment'};
  const classOwnedUnit={id:'c-unit-owned',title:'Owned Unit',library_type:'lesson',items:[classOwnedLesson,classOwnedAssignment]};
  const classCopiedUnitLesson={id:'c-copy-u-lesson',type:'lesson',title:'Lesson In Copied Unit'};
  const classCopiedUnit={id:'c-unit-copy',title:'Copied Unit',source:{mode:'copy',library_id:'lib-unit-1'},library_id:'lib-unit-1',items:[classCopiedUnitLesson]};
  const classLinkedUnitChild={id:'c-link-u-child',type:'assignment',title:'Child In Linked Unit'};
  const classLinkedUnit={id:'c-unit-link',title:'Linked Unit',reuse_mode:'link',library_id:'lib-unit-1',items:[classLinkedUnitChild]};
  const classEntry={
    id:'lib-class-1',
    library_type:'class',
    title:'Class Template',
    tags:[],
    favorite:false,
    revision:1,
    units:[classOwnedUnit,classCopiedUnit,classLinkedUnit]
  };
  return {
    lessonEntry,
    assignmentEntry,
    unitEntry,
    unitLesson,
    unitAssignment,
    unitLinked,
    unitSourceLinkOnly,
    unitBareLink,
    unitCopiedReuse,
    unitCopiedSource,
    classEntry,
    classOwnedUnit,
    classOwnedLesson,
    classOwnedAssignment,
    classCopiedUnit,
    classCopiedUnitLesson,
    classLinkedUnit,
    classLinkedUnitChild
  };
}

test('resolves all four Library roots with saved document workspace and preserves general lookup',()=>{
  const docs=sampleDocuments();

  const directLesson=resolveLibraryAuthoringSource({accountId:'teacher-1',entry:docs.lessonEntry});
  assert.equal(directLesson.kind,'lesson');
  assert.equal(directLesson.node,docs.lessonEntry);
  assert.deepEqual(directLesson.source,{
    accountId:'teacher-1',
    workspace:'lesson',
    documentId:'lib-lesson-1',
    nodeId:'lib-lesson-1'
  });
  const lessonUrl=new URL(libraryStudioUrl(docs.lessonEntry),'https://example.test');
  assert.equal(lessonUrl.pathname,'/studio');
  assert.equal(lessonUrl.searchParams.get('view'),'teaching');
  assert.equal(lessonUrl.searchParams.get('edit'),'1');
  assert.equal(lessonUrl.searchParams.get('from'),'library');
  assert.equal(lessonUrl.searchParams.get('library_workspace'),'lesson');
  assert.equal(lessonUrl.searchParams.get('library_entry'),'lib-lesson-1');
  assert.equal(lessonUrl.searchParams.get('library_node'),'lib-lesson-1');
  assert.equal(lessonUrl.searchParams.get('tab'),'lessons');

  const directAssignment=resolveLibraryAuthoringSource({accountId:'teacher-1',entry:docs.assignmentEntry});
  assert.equal(directAssignment.kind,'assignment');
  assert.equal(directAssignment.node,docs.assignmentEntry);
  assert.deepEqual(directAssignment.source,{
    accountId:'teacher-1',
    workspace:'assignment',
    documentId:'lib-assign-1',
    nodeId:'lib-assign-1'
  });
  const assignUrl=new URL(libraryStudioUrl(docs.assignmentEntry),'https://example.test');
  assert.equal(assignUrl.searchParams.get('library_workspace'),'assignment');
  assert.equal(assignUrl.searchParams.get('tab'),'assignments');

  // Unit root itself is not directly authorable, even if a rogue type field is present,
  // but general-purpose libraryNode lookup still finds it.
  const unitWithRogueType={...docs.unitEntry,type:'lesson'};
  assert.equal(libraryNode(unitWithRogueType),unitWithRogueType);
  assert.throws(()=>resolveLibraryAuthoringSource({accountId:'teacher-1',entry:unitWithRogueType}),/Owned Library item/);
  assert.equal(libraryStudioUrl(unitWithRogueType),null);

  const nestedUnitLesson=resolveLibraryAuthoringSource({accountId:'teacher-1',entry:docs.unitEntry,nodeId:docs.unitLesson.id});
  assert.equal(nestedUnitLesson.kind,'lesson');
  assert.equal(nestedUnitLesson.node,docs.unitLesson);
  assert.deepEqual(nestedUnitLesson.source,{
    accountId:'teacher-1',
    workspace:'unit',
    documentId:'lib-unit-1',
    nodeId:'u-lesson-1'
  });
  const unitLessonUrl=new URL(libraryStudioUrl(docs.unitEntry,docs.unitLesson),'https://example.test');
  assert.equal(unitLessonUrl.searchParams.get('library_workspace'),'unit');
  assert.equal(unitLessonUrl.searchParams.get('library_entry'),'lib-unit-1');
  assert.equal(unitLessonUrl.searchParams.get('library_node'),'u-lesson-1');
  assert.equal(unitLessonUrl.searchParams.get('tab'),'lessons');

  // Class root and nested unit are not authorable, while owned class descendants use workspace: 'class'.
  assert.equal(libraryNode(docs.classEntry),docs.classEntry);
  assert.equal(libraryNode(docs.classEntry,docs.classOwnedUnit.id),docs.classOwnedUnit);
  assert.throws(()=>resolveLibraryAuthoringSource({accountId:'teacher-1',entry:docs.classEntry}),/Owned Library item/);
  assert.throws(()=>resolveLibraryAuthoringSource({accountId:'teacher-1',entry:docs.classEntry,nodeId:docs.classOwnedUnit.id}),/Owned Library item/);
  assert.equal(libraryStudioUrl(docs.classEntry),null);
  assert.equal(libraryStudioUrl(docs.classEntry,docs.classOwnedUnit),null);

  const nestedClassAssignment=resolveLibraryAuthoringSource({accountId:'teacher-1',entry:docs.classEntry,nodeId:docs.classOwnedAssignment.id});
  assert.equal(nestedClassAssignment.kind,'assignment');
  assert.equal(nestedClassAssignment.node,docs.classOwnedAssignment);
  assert.deepEqual(nestedClassAssignment.source,{
    accountId:'teacher-1',
    workspace:'class',
    documentId:'lib-class-1',
    nodeId:'c-assign-1'
  });
  const classAssignUrl=new URL(libraryStudioUrl(docs.classEntry,docs.classOwnedAssignment),'https://example.test');
  assert.equal(classAssignUrl.searchParams.get('library_workspace'),'class');
  assert.equal(classAssignUrl.searchParams.get('library_entry'),'lib-class-1');
  assert.equal(classAssignUrl.searchParams.get('library_node'),'c-assign-1');
  assert.equal(classAssignUrl.searchParams.get('tab'),'assignments');
});

test('rejects linked targets matching requested ID and linked unit ancestry while allowing copied nodes',()=>{
  const docs=sampleDocuments();

  // Linked targets matching the requested ID
  for(const linked of [docs.unitLinked,docs.unitSourceLinkOnly,docs.unitBareLink]){
    assert.throws(()=>libraryNode(docs.unitEntry,linked.id),/Owned Library item/);
    assert.throws(()=>resolveLibraryAuthoringSource({accountId:'teacher-1',entry:docs.unitEntry,nodeId:linked.id}),/Owned Library item/);
    assert.equal(libraryStudioUrl(docs.unitEntry,linked),null);
  }

  // Linked root entry
  const linkedRoot={...docs.lessonEntry,reuse_mode:'link',library_id:'other-lesson'};
  assert.throws(()=>libraryNode(linkedRoot),/Owned Library item/);
  assert.throws(()=>resolveLibraryAuthoringSource({accountId:'teacher-1',entry:linkedRoot}),/Owned Library item/);
  assert.equal(libraryStudioUrl(linkedRoot),null);

  // Linked unit ancestry
  assert.throws(()=>libraryNode(docs.classEntry,docs.classLinkedUnit.id),/Owned Library item/);
  assert.throws(()=>libraryNode(docs.classEntry,docs.classLinkedUnitChild.id),/Owned Library item/);
  assert.throws(()=>resolveLibraryAuthoringSource({accountId:'teacher-1',entry:docs.classEntry,nodeId:docs.classLinkedUnitChild.id}),/Owned Library item/);
  assert.equal(libraryStudioUrl(docs.classEntry,docs.classLinkedUnitChild),null);

  // Copied nodes follow library-model.js copy semantics
  for(const copied of [docs.unitCopiedReuse,docs.unitCopiedSource]){
    assert.equal(libraryNode(docs.unitEntry,copied.id),copied);
    const resolved=resolveLibraryAuthoringSource({accountId:'teacher-1',entry:docs.unitEntry,nodeId:copied.id});
    assert.equal(resolved.node,copied);
    assert.equal(resolved.source.workspace,'unit');
    assert.notEqual(libraryStudioUrl(docs.unitEntry,copied),null);
  }

  // Owned descendant inside a copied unit
  assert.equal(libraryNode(docs.classEntry,docs.classCopiedUnitLesson.id),docs.classCopiedUnitLesson);
  const inCopiedUnit=resolveLibraryAuthoringSource({accountId:'teacher-1',entry:docs.classEntry,nodeId:docs.classCopiedUnitLesson.id});
  assert.equal(inCopiedUnit.node,docs.classCopiedUnitLesson);
  assert.equal(inCopiedUnit.source.workspace,'class');
  assert.notEqual(libraryStudioUrl(docs.classEntry,docs.classCopiedUnitLesson),null);
});

test('rejects detached caller objects, route aliases, and missing IDs while keeping distinct entry IDs separate',()=>{
  const docs=sampleDocuments();

  // Detached caller objects (missing from entry, cloned with same ID, or spoofed linked ID)
  assert.equal(libraryStudioUrl(docs.unitEntry,{id:'detached-1',type:'lesson',title:'Detached'}),null);
  assert.equal(libraryStudioUrl(docs.unitEntry,{...docs.unitLesson}),null);
  assert.equal(libraryStudioUrl(docs.unitEntry,{id:docs.unitLinked.id,type:'lesson',title:'Spoofed'}),null);
  assert.equal(libraryStudioUrl(docs.unitEntry,null),null);

  // Route aliases are never accepted as saved document types
  for(const alias of ['classes','units','lessons','assignments','']){
    const badEntry={...docs.lessonEntry,library_type:alias};
    assert.throws(()=>resolveLibraryAuthoringSource({accountId:'teacher-1',entry:badEntry}),/Owned Library item/);
    assert.equal(libraryStudioUrl(badEntry),null);
  }

  // Missing or invalid IDs and inputs
  assert.throws(()=>resolveLibraryAuthoringSource(),/Missing instructional source/);
  assert.throws(()=>resolveLibraryAuthoringSource({accountId:'   ',entry:docs.lessonEntry}),/Missing instructional source/);
  assert.throws(()=>resolveLibraryAuthoringSource({accountId:'teacher-1',entry:null}),/Owned Library item/);
  assert.throws(()=>resolveLibraryAuthoringSource({accountId:'teacher-1',entry:{...docs.lessonEntry,id:' '}}),/Owned Library item/);
  assert.throws(()=>resolveLibraryAuthoringSource({accountId:'teacher-1',entry:docs.unitEntry,nodeId:'missing-id'}),/Owned Library item/);
  assert.throws(()=>resolveLibraryAuthoringSource({accountId:'teacher-1',entry:docs.unitEntry,nodeId:' '}),/Owned Library item/);
  assert.throws(()=>libraryNode(null,'any'),/Owned Library item/);
  assert.throws(()=>libraryNode(docs.unitEntry,' '),/Owned Library item/);
  assert.equal(libraryStudioUrl(null),null);
  assert.equal(libraryStudioUrl({...docs.lessonEntry,id:''}),null);

  // Two different entry IDs containing the same nested node ID stay distinct
  const unitA={id:'unit-a',library_type:'unit',title:'Unit A',items:[{id:'shared-node',type:'lesson',title:'Lesson A'}]};
  const unitB={id:'unit-b',library_type:'unit',title:'Unit B',items:[{id:'shared-node',type:'lesson',title:'Lesson B'}]};
  const sourceA=resolveLibraryAuthoringSource({accountId:'teacher-1',entry:unitA,nodeId:'shared-node'});
  const sourceB=resolveLibraryAuthoringSource({accountId:'teacher-1',entry:unitB,nodeId:'shared-node'});
  assert.notEqual(sourceA.source.documentId,sourceB.source.documentId);
  assert.notEqual(authoringKey(sourceA.source),authoringKey(sourceB.source));
  assert.notEqual(libraryStudioUrl(unitA,unitA.items[0]),libraryStudioUrl(unitB,unitB.items[0]));
});
