import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deterministicOccurrenceId,
  validateLibraryEntry,
  exportBranchToLibrary,
  prepareLibraryChildInsertion,
  instantiateFromLibrary,
  detachLinkInPlace,
  freezeClassLinks,
  reconcileClassAgainstLibraries,
  computeDeletionImpact
} from '../../shared/classes-data/library-model.js';
import {
  validateVideoPlacement,
  validateComment,
  validateAnnotation,
  validateAnnotationTarget,
  remapInstructionalRecords,
  responsePlacementContent
} from '../../shared/classes-data/studio-records.js';
import {newEntityId} from '../../shared/classes-data/model.js';

const NOW = Date.UTC(2026, 9, 10, 12, 0, 0);
const START = Date.UTC(2026, 8, 1, 0, 0, 0);
const END = Date.UTC(2026, 11, 1, 23, 59, 0);

function libComment(owner, {id = newEntityId(), text = 'Prompt', video = null} = {}) {
  return {
    id,
    owner,
    authorId: 't1',
    authorRole: 'teacher',
    purpose: 'instruction',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    status: 'published',
    content: {
      richText: video ? [] : [{type: 'p', children: [{type: 'text', text}]}],
      videos: video ? [video] : []
    },
    createdAt: 1000,
    updatedAt: 1000
  };
}

function libAnnotation(owner, videoInstanceId, {id = newEntityId(), responseLibraryId = undefined, text = 'Tip'} = {}) {
  return {
    id,
    owner,
    authorId: 't1',
    authorRole: 'teacher',
    purpose: 'timedInstruction',
    status: 'published',
    videoInstanceId,
    timestampMs: 500,
    ...(responseLibraryId ? {responseLibraryId} : {}),
    content: {richText: [{type: 'p', children: [{type: 'text', text}]}], videos: []},
    createdAt: 1000,
    updatedAt: 1000
  };
}

test('library-model.js covers instantiateFromLibrary, detachLinkInPlace, freezeClassLinks, reconcileClassAgainstLibraries, and computeDeletionImpact', async () => {
  const det = await deterministicOccurrenceId('c1', 'u1', 's1');
  assert.equal(typeof det, 'string');

  const respId = newEntityId();
  const responseEntry = {
    id: respId,
    library_type: 'response',
    title: 'Clear handshape',
    tags: [],
    favorite: false,
    revision: 1,
    description: [{type: 'p', children: [{type: 'text', text: 'Keep fingers clear'}]}],
    asset_id: 'asset-resp-1'
  };

  const assignLibId = newEntityId();
  const assignOwner = {scope: 'library', libraryType: 'assignment', entryId: assignLibId, itemId: assignLibId};
  const assignVidId = newEntityId();
  const assignEntry = {
    id: assignLibId,
    library_type: 'assignment',
    title: 'Signing Quiz',
    tags: ['Core'],
    favorite: false,
    revision: 1,
    expected_response_format: 'video',
    comments: [libComment(assignOwner, {video: {instanceId: assignVidId, assetId: 'asset-a1'}})],
    annotations: [libAnnotation(assignOwner, assignVidId, {responseLibraryId: respId})]
  };

  const lessonLibId = newEntityId();
  const lessonOwner = {scope: 'library', libraryType: 'lesson', entryId: lessonLibId, itemId: lessonLibId};
  const lessonEntry = {
    id: lessonLibId,
    library_type: 'lesson',
    title: 'Greetings Lesson',
    tags: [],
    favorite: false,
    revision: 1,
    comments: [libComment(lessonOwner, {text: 'Watch the wave'})]
  };

  const unitLibId = newEntityId();
  const unitSlotA = newEntityId();
  const unitSlotL = newEntityId();
  const unitEntry = {
    id: unitLibId,
    library_type: 'unit',
    title: 'Unit 1 Template',
    tags: [],
    favorite: false,
    revision: 1,
    items: [
      {id: newEntityId(), slot_id: unitSlotL, type: 'lesson', library_id: lessonLibId, reuse_mode: 'link', title: 'Greetings Lesson'},
      {id: newEntityId(), slot_id: unitSlotA, type: 'assignment', library_id: assignLibId, reuse_mode: 'link', title: 'Signing Quiz'}
    ]
  };

  const classLibId = newEntityId();
  const classOwner = {scope: 'library', libraryType: 'class', entryId: classLibId};
  const inlineUnitSlot = newEntityId();
  const linkedUnitSlot = newEntityId();
  const inlineItemSlot = newEntityId();
  const inlineItemId = newEntityId();
  const classEntry = {
    id: classLibId,
    library_type: 'class',
    title: 'ASL 101 Template',
    tags: ['Fall'],
    favorite: true,
    revision: 1,
    units: [
      {id: newEntityId(), slot_id: linkedUnitSlot, library_id: unitLibId, reuse_mode: 'link', title: 'Unit 1 Template'},
      {
        id: newEntityId(),
        slot_id: inlineUnitSlot,
        title: 'Inline Unit',
        items: [
          {
            id: inlineItemId,
            slot_id: inlineItemSlot,
            type: 'assignment',
            title: 'Inline Assign',
            expected_response_format: 'written',
            comments: [libComment({...classOwner, itemId: inlineItemId}, {text: 'Write summary'})]
          }
        ]
      }
    ]
  };

  const librariesById = new Map([
    [classLibId, classEntry],
    [unitLibId, unitEntry],
    [assignLibId, assignEntry],
    [lessonLibId, lessonEntry],
    [respId, responseEntry]
  ]);

  // Instantiate class in link mode and copy mode
  const linkedCourse = await instantiateFromLibrary(classEntry, {mode: 'link', librariesById});
  linkedCourse.starts_at = START;
  linkedCourse.ends_at = END;
  linkedCourse.publication_state = 'published';
  assert.equal(linkedCourse.library_id, classLibId);
  assert.equal(linkedCourse.units.length, 2);

  const copiedCourse = await instantiateFromLibrary(classEntry, {mode: 'copy', librariesById, title: 'Custom Copy'});
  assert.equal(copiedCourse.title, 'Custom Copy');
  assert.equal(copiedCourse.library_id, undefined);

  // Instantiate standalone unit, assignment, lesson
  const linkedUnit = await instantiateFromLibrary(unitEntry, {mode: 'link', parentCourseId: linkedCourse.id, librariesById});
  assert.equal(linkedUnit.library_id, unitLibId);
  const copiedUnit = await instantiateFromLibrary(unitEntry, {mode: 'copy', parentCourseId: linkedCourse.id, librariesById});
  assert.equal(copiedUnit.library_id, undefined);
  const linkedLeaf = await instantiateFromLibrary(assignEntry, {mode: 'link', parentCourseId: linkedCourse.id});
  assert.equal(linkedLeaf.library_id, assignLibId);
  const copiedLesson = await instantiateFromLibrary(lessonEntry, {mode: 'copy', parentCourseId: linkedCourse.id});
  assert.equal(copiedLesson.library_id, undefined);

  // Reconcile linked class: update response entry + update lesson + remove inline item + add new unit
  const updatedResp = {...responseEntry, description: [{type: 'p', children: [{type: 'text', text: 'Updated handshape tip'}]}], revision: 2};
  const updatedLesson = {...lessonEntry, title: 'Greetings v2', comments: [libComment(lessonOwner, {text: 'Updated watch'})], revision: 2};
  const updatedClass = structuredClone(classEntry);
  updatedClass.title = 'ASL 101 v2';
  updatedClass.units[1].items = [];
  const nextLibs = new Map(librariesById);
  nextLibs.set(respId, updatedResp);
  nextLibs.set(lessonLibId, updatedLesson);
  nextLibs.set(classLibId, updatedClass);

  const rec1 = await reconcileClassAgainstLibraries({
    course: linkedCourse,
    librariesById: nextLibs,
    startedAssignmentIds: new Set([linkedCourse.units[1].items[0].id]),
    libraryRevision: 5,
    now: NOW
  });
  assert.equal(rec1.changed, true);
  assert.equal(rec1.revisionUpdated, true);
  assert.equal(rec1.course.units[0].items[0].title, 'Greetings v2');

  // Reconcile linked class when source class entry is deleted
  const deletedLibs = new Map(nextLibs);
  deletedLibs.delete(classLibId);
  const recDeleted = await reconcileClassAgainstLibraries({course: rec1.course, librariesById: deletedLibs, now: NOW});
  assert.equal(recDeleted.course.source_deleted, true);

  // Reconcile ended class returns unchanged
  const ended = {...linkedCourse, ends_at: NOW - 1000};
  const recEnded = await reconcileClassAgainstLibraries({course: ended, librariesById: nextLibs, now: NOW});
  assert.equal(recEnded.changed, false);

  // detachLinkInPlace: class -> unit -> item, plus error cases
  assert.throws(() => detachLinkInPlace(linkedCourse, linkedCourse.units[0].id), e => e.code === 'LINKED_ANCESTOR');
  assert.throws(() => detachLinkInPlace(linkedCourse, linkedCourse.units[0].items[0].id), e => e.code === 'LINKED_ANCESTOR');
  const detachedClass = detachLinkInPlace(linkedCourse, linkedCourse.id);
  assert.equal(detachedClass.library_id, undefined);
  assert.throws(() => detachLinkInPlace(detachedClass, detachedClass.id));
  assert.throws(() => detachLinkInPlace(detachedClass, detachedClass.units[0].items[0].id), e => e.code === 'LINKED_ANCESTOR');

  // Reconcile unlinked class with linked unit and linked leaf, plus deleted unit source (started vs empty) and schedule conflict
  const recUnlinked = await reconcileClassAgainstLibraries({course: detachedClass, librariesById: nextLibs, now: NOW});
  assert.equal(recUnlinked.blocked, false);

  const withoutUnitLibs = new Map(nextLibs);
  withoutUnitLibs.delete(unitLibId);
  const startedUnitAssignId = detachedClass.units[0].items[1].id;
  const recUnitDeletedRetained = await reconcileClassAgainstLibraries({
    course: detachedClass,
    librariesById: withoutUnitLibs,
    startedAssignmentIds: new Set([startedUnitAssignId]),
    now: NOW
  });
  assert.equal(recUnitDeletedRetained.course.units[0].source_deleted, true);

  const recUnitDeletedEmpty = await reconcileClassAgainstLibraries({
    course: detachedClass,
    librariesById: withoutUnitLibs,
    startedAssignmentIds: new Set(),
    now: NOW
  });
  assert.equal(recUnitDeletedEmpty.removedLessonIds.length >= 1, true);

  // Schedule conflict during reconciliation returns blocked: true
  const badScheduleCourse = structuredClone(detachedClass);
  badScheduleCourse.units[0].starts_at = END + 86_400_000;
  const recBlocked = await reconcileClassAgainstLibraries({course: badScheduleCourse, librariesById: nextLibs, now: NOW});
  assert.equal(recBlocked.blocked, true);
  assert.equal(recBlocked.reason, 'SCHEDULE_CONFLICT');

  const detachedUnit = detachLinkInPlace(detachedClass, detachedClass.units[0].id);
  assert.equal(detachedUnit.units[0].library_id, undefined);
  const detachedItem = detachLinkInPlace(detachedUnit, detachedUnit.units[0].items[0].id);
  assert.equal(detachedItem.units[0].items[0].library_id, undefined);
  assert.throws(() => detachLinkInPlace(detachedItem, detachedItem.units[0].items[0].id));
  assert.throws(() => detachLinkInPlace(detachedItem, 'missing-id'));

  // freezeClassLinks
  const frozen = freezeClassLinks(linkedCourse);
  assert.equal(frozen.library_id, undefined);
  assert.equal(frozen.units[0].library_id, undefined);

  // computeDeletionImpact
  const impact = computeDeletionImpact({activeClasses: [linkedCourse], targetLibraryId: assignLibId, now: NOW});
  assert.equal(impact.class_count, 1);
  assert.equal(impact.assignment_occurrence_count, 1);

  // exportBranchToLibrary + prepareLibraryChildInsertion + validateLibraryEntry
  const exported = exportBranchToLibrary(linkedCourse, 'class');
  assert.equal(validateLibraryEntry(exported, {clone: false, canonicalize: false}).library_type, 'class');
  const inserted = prepareLibraryChildInsertion(lessonEntry, 'unit', {mode: 'copy', entryId: unitLibId});
  assert.equal(inserted.type, 'lesson');
});

test('studio-records.js covers responsePlacementContent, remapInstructionalRecords, and validation error branches', () => {
  const pid = newEntityId();
  const content = responsePlacementContent({
    description: [{type: 'p', children: [{type: 'text', text: 'Great sign'}]}],
    asset_id: 'asset-1',
    title: 'Clip'
  }, pid);
  assert.equal(content.videos.length, 1);
  assert.equal(content.videos[0].instanceId, 'clip-' + pid);
  assert.equal(responsePlacementContent({description: 'Plain'}, pid).videos.length, 0);

  // validateVideoPlacement error branches
  assert.throws(() => validateVideoPlacement({instanceId: newEntityId(), assetId: 'a1', trim: {startMs: 500, endMs: 100}}));

  const owner = {scope: 'class', classId: newEntityId(), itemId: newEntityId()};
  const vidId = newEntityId();
  const cm = libComment(owner, {video: {instanceId: vidId, assetId: 'a1'}});
  const ann = libAnnotation(owner, vidId);

  // validateComment error branches
  assert.throws(() => validateComment({...cm, purpose: 'bogus'}));
  assert.throws(() => validateComment({...cm, status: 'bogus'}));
  assert.throws(() => validateComment({...cm, authorRole: 'student', purpose: 'instruction'}));
  assert.throws(() => validateComment({...cm, parentId: newEntityId()}));
  assert.throws(() => validateComment({...cm, timestampMs: 100}));
  assert.throws(() => validateComment({...cm, content: {richText: [], videos: []}}));
  assert.throws(() => validateComment(cm, {expectedOwner: {scope: 'class', classId: newEntityId(), itemId: newEntityId()}}));
  assert.throws(() => validateComment({...cm, purpose: 'instruction'}, {allowedPurposes: ['discussion']}));

  // validateAnnotation & validateAnnotationTarget error branches
  assert.throws(() => validateAnnotation({...ann, purpose: 'bogus'}));
  assert.throws(() => validateAnnotation({...ann, status: 'bogus'}));
  assert.throws(() => validateAnnotation({...ann, timestampMs: -1}));
  assert.throws(() => validateAnnotation({...ann, endTimestampMs: 100}));
  assert.throws(() => validateAnnotation({...ann, purpose: 'quizQuestion'}));
  assert.throws(() => validateAnnotation({...ann, question: {format: 'written'}}));
  assert.throws(() => validateAnnotation({...ann, questionId: newEntityId()}));
  assert.throws(() => validateAnnotation({...ann, purpose: 'quizQuestion', question: {format: 'multiple_choice', options: [{id: newEntityId(), text: 'Only one'}]}}));
  assert.throws(() => validateAnnotation({...ann, purpose: 'quizQuestion', question: {format: 'multiple_choice', options: [{id: newEntityId(), text: 'A'}, {id: newEntityId(), text: 'B'}], correctOptionId: newEntityId()}}));
  assert.throws(() => validateAnnotation(ann, {expectedOwner: {scope: 'class', classId: newEntityId(), itemId: newEntityId()}}));
  assert.throws(() => validateAnnotation(ann, {allowedPurposes: ['quizQuestion']}));
  assert.throws(() => validateAnnotationTarget({...ann, videoInstanceId: newEntityId()}, [cm]));
  assert.throws(() => validateAnnotationTarget({...ann, timestampMs: 999999}, [{...cm, content: {richText: [], videos: [{instanceId: vidId, assetId: 'a1', durationMs: 5000}]}}]));

  // remapInstructionalRecords
  const remapped = remapInstructionalRecords([cm], [ann], {
    allocate: newEntityId,
    newOwner: {scope: 'class', classId: newEntityId(), itemId: newEntityId()}
  });
  assert.equal(remapped.comments.length, 1);
  assert.equal(remapped.annotations.length, 1);
  assert.notEqual(remapped.comments[0].id, cm.id);
});
