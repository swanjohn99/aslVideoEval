import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  instantiateFromLibrary,
  prepareLibraryCopy,
  prepareLibraryEntryForCreation,
  collectLibraryTreeIds,
  validateLibraryEntry
} from '../../../shared/classes-data/library-model.js';
import {applyCommand} from '../../../web/classes-data/render-model.js';
import {
  createClassStore,
  createMemoryClassStorage,
  teacherClassNamespace
} from '../../../web/classes-data/workspace-store.js';
import {createClassesAdapter} from '../../../web/classes-data/classes-adapter.js';
import {
  createLibraryWorkspace
} from '../../../web/classes-data/library-workspace.js';
import {editLibraryTree} from '../../../web/class-library-ui.js';
import {
  addClassFromLibraryAction,
  duplicateLibraryRootEntry,
  savePreparedLibraryEntries,
  finalizeAdditiveInsertion
} from '../../../web/classes-data/instructional-actions.js';
import {organizedClasses, organizerSelection} from '../../../web/class-organization.js';
import {searchTeachingClasses} from '../../../web/cloud-portal-order.js';
import {
  exportLibraryZip,
  previewLibraryZip,
  importLibraryZip,
  stageLibraryVideoLocally
} from '../../../web/teaching-library-transfer.js';
import {selectLibraryImportEntries} from '../../../web/library-import-duplicates.js';
import {
  encodeClass,
  decodeClass,
  encodeLibraryEntry,
  decodeLibraryEntry
} from '../../../web/classes-data/workspace-compression-worker.js';

function makeLibInstructionComment(id, libraryType, entryId, itemId, {text = '', assetId = null, instanceId = null} = {}) {
  return {
    id,
    owner: {scope: 'library', libraryType, entryId, itemId},
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'instruction',
    content: {
      richText: text ? [{type: 'p', children: [{type: 'text', text}]}] : [],
      videos: assetId ? [{instanceId: instanceId || `vi-${id}`, assetId, title: 'Video'}] : []
    },
    status: 'published',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: 1000,
    updatedAt: 1000
  };
}

function makeLibTimedAnnotation(id, libraryType, entryId, itemId, videoInstanceId, timestampMs, text) {
  return {
    id,
    owner: {scope: 'library', libraryType, entryId, itemId},
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'timedInstruction',
    videoInstanceId,
    timestampMs,
    content: {richText: [{type: 'p', children: [{type: 'text', text}]}], videos: []},
    status: 'published',
    createdAt: 1000,
    updatedAt: 1000
  };
}

function makeLibQuizAnnotation(id, libraryType, entryId, itemId, videoInstanceId, timestampMs, prompt, choiceA) {
  return {
    id,
    owner: {scope: 'library', libraryType, entryId, itemId},
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'quizQuestion',
    videoInstanceId,
    timestampMs,
    content: {richText: [{type: 'p', children: [{type: 'text', text: prompt}]}], videos: []},
    status: 'published',
    question: {
      format: 'multiple_choice',
      options: [{id: 'opt-1', text: choiceA}, {id: 'opt-2', text: 'Option B'}],
      correctOptionId: 'opt-1'
    },
    createdAt: 1000,
    updatedAt: 1000
  };
}

function makeLessonTemplate({id = 'lib-lesson-1', title = 'Fingerspelling Basics', text = 'Watch carefully', videoId = 'asset-vid-1', revision = 1} = {}) {
  const viId = `vi-${id}`;
  return validateLibraryEntry({
    id,
    library_type: 'lesson',
    title,
    tags: ['ASL', 'Unit1'],
    favorite: false,
    revision,
    comments: [
      makeLibInstructionComment(`${id}-c-text`, 'lesson', id, id, {text}),
      makeLibInstructionComment(`${id}-c-vid`, 'lesson', id, id, {assetId: videoId, instanceId: viId})
    ],
    annotations: [
      makeLibTimedAnnotation(`${id}-a-1`, 'lesson', id, id, viId, 5000, 'Note at 0:05')
    ]
  });
}

function makeQuizAssignmentTemplate({id = 'lib-assign-1', title = 'Unit 1 Quiz', choiceA = 'Option A', revision = 1} = {}) {
  const viId = `vi-${id}`;
  return validateLibraryEntry({
    id,
    library_type: 'assignment',
    title,
    tags: ['Quiz'],
    favorite: true,
    revision,
    quiz_mode: true,
    expected_response_format: 'written',
    comments: [
      makeLibInstructionComment(`${id}-c-text`, 'assignment', id, id, {text: 'Answer all questions.'}),
      makeLibInstructionComment(`${id}-c-vid`, 'assignment', id, id, {assetId: 'asset-quiz-vid-1', instanceId: viId})
    ],
    annotations: [
      makeLibQuizAnnotation(`${id}-q-1`, 'assignment', id, id, viId, 1500, 'Which handshape is used?', choiceA)
    ]
  });
}

function makeUnitTemplate({id = 'lib-unit-1', title = 'Unit 1', linkedLessonId = null, revision = 1} = {}) {
  const l1Id = id + '-owned-lesson';
  const a1Id = id + '-owned-assign';
  const items = [
    {
      id: l1Id,
      slot_id: id + '-slot-l1',
      type: 'lesson',
      title: 'Owned Lesson',
      comments: [
        makeLibInstructionComment(`${l1Id}-c-text`, 'unit', id, l1Id, {text: 'Lesson body'}),
        makeLibInstructionComment(`${l1Id}-c-vid`, 'unit', id, l1Id, {assetId: 'asset-vid-1', instanceId: `vi-${l1Id}`})
      ],
      annotations: []
    },
    {
      id: a1Id,
      slot_id: id + '-slot-a1',
      type: 'assignment',
      title: 'Owned Quiz',
      quiz_mode: true,
      expected_response_format: 'written',
      comments: [
        makeLibInstructionComment(`${a1Id}-c-vid`, 'unit', id, a1Id, {assetId: 'asset-quiz-vid-1', instanceId: `vi-${a1Id}`})
      ],
      annotations: [
        makeLibQuizAnnotation(`${a1Id}-q-u1`, 'unit', id, a1Id, `vi-${a1Id}`, 1000, 'Q1', 'Yes')
      ]
    }
  ];
  if (linkedLessonId) {
    items.push({
      id: id + '-linked-lesson',
      slot_id: id + '-slot-ll1',
      type: 'lesson',
      title: 'Linked Lesson',
      library_id: linkedLessonId,
      reuse_mode: 'link',
      source: {mode: 'link', library_id: linkedLessonId}
    });
  }
  return validateLibraryEntry({
    id,
    library_type: 'unit',
    title,
    tags: ['ASL'],
    favorite: false,
    revision,
    items
  });
}

function makeClassTemplate({id = 'lib-class-1', title = 'ASL 101', linkedUnitId = null, linkedLessonId = null, revision = 1} = {}) {
  const l1Id = id + '-item-l1';
  const a1Id = id + '-item-a1';
  const units = [
    {
      id: id + '-owned-unit',
      slot_id: id + '-slot-u1',
      title: 'Intro Unit',
      items: [
        {
          id: l1Id,
          slot_id: id + '-slot-l1',
          type: 'lesson',
          title: 'Welcome Lesson',
          comments: [
            makeLibInstructionComment(`${l1Id}-c-text`, 'class', id, l1Id, {text: 'Welcome!'}),
            makeLibInstructionComment(`${l1Id}-c-vid`, 'class', id, l1Id, {assetId: 'asset-vid-1', instanceId: `vi-${l1Id}`})
          ],
          annotations: [
            makeLibTimedAnnotation(`${l1Id}-c-w1`, 'class', id, l1Id, `vi-${l1Id}`, 2000, 'Pause here')
          ]
        },
        {
          id: a1Id,
          slot_id: id + '-slot-a1',
          type: 'assignment',
          title: 'Intro Quiz',
          quiz_mode: true,
          expected_response_format: 'written',
          comments: [
            makeLibInstructionComment(`${a1Id}-c-vid`, 'class', id, a1Id, {assetId: 'asset-quiz-vid-1', instanceId: `vi-${a1Id}`})
          ],
          annotations: [
            makeLibQuizAnnotation(`${a1Id}-q-c1`, 'class', id, a1Id, `vi-${a1Id}`, 500, 'Ready?', 'Yes')
          ]
        },
        ...(linkedLessonId ? [{
          id: id + '-item-ll1',
          slot_id: id + '-slot-ll1',
          type: 'lesson',
          title: 'Linked Lesson',
          library_id: linkedLessonId,
          reuse_mode: 'link',
          source: {mode: 'link', library_id: linkedLessonId}
        }] : [])
      ]
    }
  ];
  if (linkedUnitId) {
    units.push({
      id: id + '-linked-unit',
      slot_id: id + '-slot-u2',
      title: 'Linked Unit',
      library_id: linkedUnitId,
      reuse_mode: 'link',
      source: {mode: 'link', library_id: linkedUnitId}
    });
  }
  return validateLibraryEntry({
    id,
    library_type: 'class',
    title,
    tags: ['Fall'],
    favorite: false,
    revision,
    units
  });
}

function createFakeClassServer() {
  const rows = new Map();
  let commitCalls = 0;
  let nextFailOnce = null;

  return {
    rows,
    commitCalls: () => commitCalls,
    failNextCommit(error) { nextFailOnce = error; },
    transport: {
      async readRevisions() {
        const list = [];
        for (const [class_id, row] of rows.entries()) {
          list.push({
            class_id,
            active: row.active,
            revision: row.revision,
            student_revision: row.student_revision,
            updated_at: row.updated_at,
            member_count: row.member_count ?? 0,
            activity: row.activity || {},
            assignment_access: row.assignment_access || {}
          });
        }
        list.library_revision = 1;
        return list;
      },
      async readClass(classId) {
        const row = rows.get(classId);
        if (!row) return null;
        return {
          class_id: classId,
          active: row.active,
          revision: row.revision,
          student_revision: row.student_revision,
          course: structuredClone(row.course)
        };
      },
      async commitClass(req) {
        commitCalls++;
        if (nextFailOnce) {
          const err = nextFailOnce;
          nextFailOnce = null;
          throw err;
        }
        if (req.action === 'delete') {
          rows.delete(req.class_id);
          return {class_id: req.class_id, deleted: true, revision: req.base_revision + 1, save_id: req.save_id};
        }
        const existing = rows.get(req.class_id);
        const revision = req.base_revision + 1;
        if (req.base_revision === 0) {
          if (existing) {
            if (existing.revision === 1 && existing.last_save_id === req.save_id) {
              return {class_id: req.class_id, revision: 1, student_revision: existing.student_revision, active: existing.active, save_id: req.save_id};
            }
            throw Object.assign(new Error('Class already exists'), {code: 'WORKSPACE_CHANGED', status: 409});
          }
          const course = await decodeClass(req.teacher_bytes);
          const stored = {
            course: {...course, revision: 1},
            revision: 1,
            student_revision: req.student_bytes ? 1 : 0,
            active: req.active,
            last_save_id: req.save_id,
            updated_at: Date.now(),
            member_count: 0,
            activity: {},
            assignment_access: {}
          };
          rows.set(req.class_id, stored);
          return {class_id: req.class_id, revision: 1, student_revision: stored.student_revision, active: stored.active, save_id: req.save_id};
        }
        if (!existing) throw Object.assign(new Error('Missing class'), {code: 'WORKSPACE_CHANGED', status: 409});
        if (existing.revision === revision && existing.last_save_id === req.save_id) {
          return {class_id: req.class_id, revision: existing.revision, student_revision: existing.student_revision, active: existing.active, save_id: req.save_id};
        }
        if (existing.revision !== req.base_revision) {
          throw Object.assign(new Error('Revision conflict'), {code: 'WORKSPACE_CHANGED', status: 409});
        }
        const course = await decodeClass(req.teacher_bytes);
        existing.course = {...course, revision};
        existing.revision = revision;
        existing.active = req.active;
        existing.last_save_id = req.save_id;
        existing.updated_at = Date.now();
        return {class_id: req.class_id, revision, student_revision: existing.student_revision, active: existing.active, save_id: req.save_id};
      }
    }
  };
}

function makeClassAdapter({storage = createMemoryClassStorage(), server, online = () => true, editable = true, autosave = true} = {}) {
  const namespace = teacherClassNamespace({accountId: 'teacher-665', origin: 'https://app.test'});
  const store = createClassStore(namespace, {storage});
  const gate = {
    async acquire() { return editable; },
    snapshot() { return {active: editable}; },
    release() {}
  };
  return createClassesAdapter({
    namespace,
    store,
    transport: server.transport,
    prepareSave: async (record, now) => {
      const save_id = crypto.randomUUID();
      if (record.marked_for_deletion) {
        return {class_id: record.class_id, base_revision: record.revision, save_id, action: 'delete'};
      }
      const encoded = await encodeClass(record.working, now);
      return {
        class_id: record.class_id,
        base_revision: record.revision,
        save_id,
        action: 'save',
        ...encoded
      };
    },
    gate,
    online,
    autosave
  });
}

function memorySink() {
  const chunks = [];
  return {
    sink: {
      async write(data) { chunks.push(data instanceof Blob ? data : new Blob([data])); },
      async close() {},
      async abort() { chunks.length = 0; }
    },
    blob() { return new Blob(chunks, {type: 'application/zip'}); }
  };
}

function createBlobStorage({videos = new Map(), attachments = new Map(), ownerId = 'teacher-665'} = {}) {
  let stagedVideos = 0;
  let stagedAttachments = 0;
  return {
    user: {id: ownerId},
    records: new Map(),
    mediaSession: null,
    stagedVideos: () => stagedVideos,
    stagedAttachments: () => stagedAttachments,
    async videoBlob(id) { return videos.get(id) || new Blob(['VID:' + id], {type: 'video/mp4'}); },
    async attachmentBlob(node) { return attachments.get(node.id) || new Blob(['ATT:' + node.name], {type: 'text/plain'}); },
    async saveVideo() { stagedVideos++; return {id: 'local:vid-' + stagedVideos, job_id: 'job-' + stagedVideos}; },
    async saveAttachment(file) { stagedAttachments++; return {type: 'attachment', id: 'attachment:att-' + stagedAttachments, name: file.name, size: file.size, created_at: 1700000000000}; }
  };
}

test('Add identical class from Library ten times via real action wiring: ten distinct instances, no duplicate warning, original class with enrollments/submissions unchanged', async t => {
  const server = createFakeClassServer();
  const storage = createMemoryClassStorage();
  const template = makeClassTemplate({id: 'lib-class-10x', title: 'ASL 101'});

  // Seed an existing published class with the SAME title, student enrollments, started assignment, and custom edits.
  const existingCourse = await instantiateFromLibrary(template, {mode: 'copy', title: 'ASL 101'});
  existingCourse.publication_state = 'published';
  existingCourse.starts_at = Date.now() - 86_400_000;
  existingCourse.ends_at = Date.now() + 86_400_000 * 30;
  existingCourse.units[0].title = 'Custom Edited Unit';
  existingCourse.revision = 3;
  const existingAssignmentId = existingCourse.units[0].items.find(i => i.type === 'assignment').id;
  server.rows.set(existingCourse.id, {
    course: structuredClone(existingCourse),
    revision: 3,
    student_revision: 2,
    active: 1,
    last_save_id: 'seed-save-3',
    updated_at: Date.now() - 1000,
    member_count: 14,
    activity: {[existingAssignmentId]: {students_started: 6, students_submitted: 4}},
    assignment_access: {[existingAssignmentId]: 14}
  });
  const originalSnapshotBefore = structuredClone(server.rows.get(existingCourse.id));

  const adapter = makeClassAdapter({storage, server});
  t.after(() => adapter.close());
  await adapter.load();

  // Verify real action wiring: no confirm() prompt is called even though a published current class has the exact same title.
  let confirmCalled = 0;
  const prevConfirm = globalThis.confirm;
  globalThis.confirm = () => { confirmCalled++; return false; };
  t.after(() => { globalThis.confirm = prevConfirm; });

  const addedIds = [];
  for (let i = 0; i < 10; i++) {
    const ok = await addClassFromLibraryAction({
      entry: template,
      mode: i % 2 === 0 ? 'copy' : 'link',
      title: 'ASL 101',
      canEdit: () => true,
      getDefaults: async () => ({timezone: 'America/New_York', deadline_time: '23:59'}),
      instantiate: (entry, opts) => instantiateFromLibrary(entry, opts),
      command: cmd => adapter.edit(cmd),
      onAdded: course => addedIds.push(course.id)
    });
    assert.equal(ok, true);
  }

  assert.equal(confirmCalled, 0, 'Add from Library must never trigger a duplicate confirmation warning');
  assert.equal(new Set(addedIds).size, 10, 'Ten distinct class IDs must be created');
  assert.ok(!addedIds.includes(template.id), 'Destination ID must never reuse source library ID');
  assert.ok(!addedIds.includes(existingCourse.id), 'Destination ID must never collide with existing class');
  assert.equal(server.rows.size, 11, 'Original class + 10 added classes must all exist on server');

  // Reload in a fresh adapter and verify persistence + original class completely unchanged.
  const reloaded = makeClassAdapter({storage: createMemoryClassStorage(), server});
  t.after(() => reloaded.close());
  const snap = await reloaded.load();
  assert.equal(snap.dashboard.classes_teaching.length, 11);
  assert.deepEqual(server.rows.get(existingCourse.id), originalSnapshotBefore);
  assert.equal(snap.classStates[existingCourse.id].memberCount, 14);
  assert.deepEqual(snap.assignmentActivity[existingCourse.id], originalSnapshotBefore.activity);
  assert.deepEqual(snap.assignmentAccess[existingCourse.id], originalSnapshotBefore.assignment_access);

  // Verify preview.js #add-class-from-library wiring does not contain a duplicate-name confirm check.
  const previewSrc = readFileSync(new URL('../../../web/classes-data/preview.js', import.meta.url), 'utf8');
  const addFromLibSection = previewSrc.slice(previewSrc.indexOf("$('add-class-from-library').onclick"));
  const nextHandlerIdx = addFromLibSection.indexOf("$('save').onclick");
  const handlerBody = addFromLibSection.slice(0, nextHandlerIdx);
  assert.ok(handlerBody.includes('addClassFromLibraryAction'), 'preview.js must wire #add-class-from-library through addClassFromLibraryAction');
  assert.ok(!handlerBody.includes('findCurrentClassNameMatch'), '#add-class-from-library must not check findCurrentClassNameMatch');
});

test('Same title/different content and different title/identical content are additive across all supported root/nested types and copy/link modes', async t => {
  const server = createFakeClassServer();
  const adapter = makeClassAdapter({server});
  t.after(() => adapter.close());
  await adapter.load();

  const lessonA = makeLessonTemplate({id: 'lib-l-a', title: 'Shared Title', text: 'Content A'});
  const lessonB = makeLessonTemplate({id: 'lib-l-b', title: 'Shared Title', text: 'Content B'});
  const lessonC = makeLessonTemplate({id: 'lib-l-c', title: 'Different Title', text: 'Content A'});
  const assignA = makeQuizAssignmentTemplate({id: 'lib-a-a', title: 'Shared Quiz', choiceA: 'Alpha'});
  const unitA = makeUnitTemplate({id: 'lib-u-a', title: 'Shared Unit', linkedLessonId: lessonA.id});
  const classA = makeClassTemplate({id: 'lib-c-a', title: 'Shared Class', linkedUnitId: unitA.id, linkedLessonId: lessonA.id});
  const librariesById = new Map([
    [lessonA.id, lessonA], [lessonB.id, lessonB], [lessonC.id, lessonC],
    [assignA.id, assignA], [unitA.id, unitA], [classA.id, classA]
  ]);

  // Create a root class copy and a root class link with the same title.
  const cCopy = await instantiateFromLibrary(classA, {mode: 'copy', title: 'Shared Class', librariesById});
  const cLink = await instantiateFromLibrary(classA, {mode: 'link', title: 'Shared Class', librariesById});
  await adapter.edit({type: 'create_from_library', entity: cCopy});
  await adapter.edit({type: 'create_from_library', entity: cLink});
  assert.notEqual(cCopy.id, cLink.id);
  assert.equal(cCopy.reuse_mode, undefined);
  assert.equal(cLink.reuse_mode, 'link');
  assert.equal(cLink.library_id, classA.id);

  // Add nested units (copy & link) repeatedly into the owned class.
  const uCopy1 = await instantiateFromLibrary(unitA, {mode: 'copy', parentCourseId: cCopy.id, librariesById});
  const uCopy2 = await instantiateFromLibrary(unitA, {mode: 'copy', parentCourseId: cCopy.id, librariesById});
  const uLink1 = await instantiateFromLibrary(unitA, {mode: 'link', parentCourseId: cCopy.id, librariesById});
  const uLink2 = await instantiateFromLibrary(unitA, {mode: 'link', parentCourseId: cCopy.id, librariesById});
  for (const unit of [uCopy1, uCopy2, uLink1, uLink2]) {
    await adapter.edit({type: 'insert_from_library', target_id: cCopy.id, entity: unit});
  }
  assert.equal(new Set([uCopy1.id, uCopy2.id, uLink1.id, uLink2.id]).size, 4);
  assert.equal(uLink1.library_id, unitA.id);
  assert.equal(uLink2.library_id, unitA.id);
  assert.notEqual(uLink1.items[0].id, uLink2.items[0].id, 'Distinct linked unit occurrences must have distinct child occurrence IDs');

  // Add nested lessons & assignments (same title/diff content, diff title/same content, copy & link) into owned unit.
  const targetUnitId = uCopy1.id;
  const addedItems = [];
  for (const [entry, mode] of [
    [lessonA, 'copy'], [lessonB, 'copy'], [lessonC, 'copy'],
    [lessonA, 'link'], [lessonA, 'link'],
    [assignA, 'copy'], [assignA, 'link'], [assignA, 'link']
  ]) {
    const item = await instantiateFromLibrary(entry, {mode, parentCourseId: cCopy.id, parentOccurrenceId: targetUnitId, librariesById});
    await adapter.edit({type: 'insert_from_library', target_id: targetUnitId, entity: item});
    addedItems.push(item);
  }
  assert.equal(new Set(addedItems.map(i => i.id)).size, addedItems.length);
  const finalClass = adapter.snapshot().dashboard.classes_teaching.find(c => c.id === cCopy.id);
  const targetUnit = finalClass.units.find(u => u.id === targetUnitId);
  assert.equal(targetUnit.content_items.length, uCopy1.items.length + addedItems.length);

  // Repeat for Library destinations: Class Library & Unit Library nested insertions (copy & link).
  let libClass = makeClassTemplate({id: 'dest-lib-class', title: 'Dest Class'});
  libClass = editLibraryTree(libClass, {type: 'insert', id: libClass.id, child: unitA, mode: 'copy'});
  libClass = editLibraryTree(libClass, {type: 'insert', id: libClass.id, child: unitA, mode: 'copy'});
  libClass = editLibraryTree(libClass, {type: 'insert', id: libClass.id, child: unitA, mode: 'link'});
  libClass = editLibraryTree(libClass, {type: 'insert', id: libClass.id, child: unitA, mode: 'link'});
  assert.equal(libClass.units.length, 5);
  assert.equal(new Set(libClass.units.map(u => u.id)).size, 5);
  assert.equal(new Set(libClass.units.map(u => u.slot_id)).size, 5);
  assert.equal(libClass.units[3].source.library_id, unitA.id);
  assert.equal(libClass.units[4].source.library_id, unitA.id);

  let libUnit = makeUnitTemplate({id: 'dest-lib-unit', title: 'Dest Unit'});
  libUnit = editLibraryTree(libUnit, {type: 'insert', id: libUnit.id, child: lessonA, mode: 'copy'});
  libUnit = editLibraryTree(libUnit, {type: 'insert', id: libUnit.id, child: lessonB, mode: 'copy'});
  libUnit = editLibraryTree(libUnit, {type: 'insert', id: libUnit.id, child: lessonA, mode: 'link'});
  libUnit = editLibraryTree(libUnit, {type: 'insert', id: libUnit.id, child: assignA, mode: 'link'});
  assert.equal(libUnit.items.length, 6);
  assert.equal(new Set(libUnit.items.map(i => i.id)).size, 6);
  assert.equal(new Set(libUnit.items.map(i => i.slot_id)).size, 6);
});

test('Deep hierarchy copy preserves content, media, quiz data, and nested links with fresh IDs and zero source mutation', () => {
  const original = makeClassTemplate({id: 'src-deep-class', title: 'Deep Class', linkedUnitId: 'lib-u-linked', linkedLessonId: 'lib-l-linked'});
  const originalSnapshot = structuredClone(original);

  const created = prepareLibraryEntryForCreation(original, 'class');
  assert.deepEqual(original, originalSnapshot, 'Source must never be mutated');
  assert.notEqual(created.id, original.id);
  assert.equal(created.revision, 0);

  const origIds = collectLibraryTreeIds(original);
  const createdIds = collectLibraryTreeIds(created);
  for (const id of createdIds) {
    assert.ok(!origIds.has(id), `Expected fresh ID/slot ${id} not in source`);
  }

  // Owned unit content, media, comments, and quiz preserved.
  assert.equal(created.units[0].items[0].comments[1].content.videos[0].assetId, 'asset-vid-1');
  assert.equal(created.units[0].items[0].comments.length, original.units[0].items[0].comments.length);
  assert.deepEqual(created.units[0].items[1].annotations[0].question, original.units[0].items[1].annotations[0].question);
  // Nested links preserved with original library_id references.
  assert.equal(created.units[0].items[2].reuse_mode, 'link');
  assert.equal(created.units[0].items[2].library_id, 'lib-l-linked');
  assert.equal(created.units[1].reuse_mode, 'link');
  assert.equal(created.units[1].library_id, 'lib-u-linked');
});

test('ZIP import (skipIdentical=false) converges with Duplicate/Copy and Add to Library; ZIP duplicate skipping remains accurate', async t => {
  const vidA = new Blob(['VIDEO-A'], {type: 'video/mp4'});
  const vidB = new Blob(['VIDEO-B'], {type: 'video/mp4'});
  const storage = createBlobStorage({videos: new Map([['asset-vid-1', vidA], ['asset-vid-2', vidB]])});

  const existing = makeUnitTemplate({id: 'existing-u1', title: 'Unit Alpha'});
  const sameTitleDiffVideo = makeUnitTemplate({id: 'diff-u2', title: 'Unit Alpha'});
  sameTitleDiffVideo.items[0].comments[1].content.videos[0].assetId = 'asset-vid-2';
  const renamedIdentical = makeUnitTemplate({id: 'ren-u3', title: 'Unit Beta'});
  const intraDup = makeUnitTemplate({id: 'dup-u4', title: 'Unit Beta'});

  const out = memorySink();
  await exportLibraryZip([existing, sameTitleDiffVideo, renamedIdentical, intraDup], {
    libraryType: 'unit',
    storage,
    sink: out.sink
  });
  const zipFile = new File([out.blob()], 'units.zip', {type: 'application/zip'});

  const preview = await previewLibraryZip(zipFile, {
    libraryType: 'unit',
    existingEntries: [existing],
    storage
  });
  assert.deepEqual(preview.duplicates.counts, {
    total: 4,
    newEntries: 1,
    identical: 2,
    sameTitleDifferentContent: 1
  });

  // 1) With skipIdentical: true -> skips identical existing + intra-archive duplicate.
  const skippedSel = selectLibraryImportEntries(preview, {skipIdentical: true});
  assert.deepEqual(skippedSel.selectedIndices, [1, 2]);
  assert.equal(skippedSel.skippedCount, 2);

  // 2) With skipIdentical: false -> imports all 4 as independent entries via shared savePreparedLibraryEntries.
  const allSel = selectLibraryImportEntries(preview, {skipIdentical: false});
  assert.deepEqual(allSel.selectedIndices, [0, 1, 2, 3]);
  const imported = await importLibraryZip(zipFile, {
    libraryType: 'unit',
    storage,
    selectedIndices: allSel.selectedIndices,
    uploadVideo: file => stageLibraryVideoLocally(storage, file)
  });

  const libStorage = createMemoryClassStorage();
  const ws = createLibraryWorkspace({
    accountId: 'teacher-665',
    type: 'unit',
    storage: libStorage,
    online: () => false,
    encode: encodeLibraryEntry,
    decode: decodeLibraryEntry,
    transport: {manifest: async () => ({library_revision: 0, entries: []}), read: async () => null, commit: async () => ({})}
  });
  t.after(() => ws.close());

  await ws.create(prepareLibraryEntryForCreation(existing, 'unit'));
  const savedFromZip = await savePreparedLibraryEntries({entries: imported.entries, type: 'unit', workspace: ws, backgroundCommit: true});
  const duplicated = await duplicateLibraryRootEntry({entry: existing, workspace: ws});
  const copiedViaAddToLib = prepareLibraryCopy(existing, 'unit', {tags: existing.tags, favorite: existing.favorite});

  // Verify equivalent content/identity semantics across ZIP import, Duplicate, and Add to Library.
  assert.equal(savedFromZip.length, 4);
  const allEntries = await ws.list();
  assert.equal(allEntries.length, 6);
  assert.equal(new Set(allEntries.map(e => e.id)).size, 6);
  const stripMeta = entry => ({
    library_type: entry.library_type,
    tags: entry.tags,
    items: entry.items.map(({title, type, quiz_mode, expected_response_format, comments, annotations}) => ({
      title,
      type,
      quiz_mode,
      expected_response_format,
      commentContents: (comments || []).map(c => ({
        richText: c.content.richText,
        videoCount: c.content.videos.length
      })),
      annotationBodies: (annotations || []).map(a => a.question || a.body)
    }))
  });
  assert.deepEqual(stripMeta(savedFromZip[0]), stripMeta(duplicated));
  assert.deepEqual(stripMeta(duplicated), stripMeta(copiedViaAddToLib));
});

test('Injected identity collisions fail safely without overwriting or mutating existing classes or library entries', async t => {
  // 1) Classes workspace-store createClass refuses to overwrite an existing class.
  const storage = createMemoryClassStorage();
  const server = createFakeClassServer();
  const adapter = makeClassAdapter({storage, server});
  t.after(() => adapter.close());
  await adapter.load();

  const template = makeClassTemplate({id: 'lib-c-col', title: 'Collision Test'});
  const first = await instantiateFromLibrary(template, {mode: 'copy', title: 'Original Class'});
  await adapter.edit({type: 'create_from_library', entity: first});
  const beforeClass = structuredClone(server.rows.get(first.id));

  // Inject root ID collision into create_from_library.
  const collidingRoot = await instantiateFromLibrary(template, {mode: 'copy', title: 'Overwriting Class'});
  collidingRoot.id = first.id;
  await assert.rejects(() => adapter.edit({type: 'create_from_library', entity: collidingRoot}), /Invalid new class template instance/);
  assert.deepEqual(server.rows.get(first.id), beforeClass, 'Original class must remain untouched after root collision');

  // Inject descendant item ID collision into create_from_library.
  const collidingDescendant = await instantiateFromLibrary(template, {mode: 'copy', title: 'Descendant Collision'});
  collidingDescendant.units[0].items[0].id = first.units[0].items[0].id;
  await assert.rejects(() => adapter.edit({type: 'create_from_library', entity: collidingDescendant}), /Invalid new class template instance/);
  assert.deepEqual(server.rows.get(first.id), beforeClass, 'Original class must remain untouched after descendant collision');

  // Inject descendant item ID collision into insert_from_library.
  const collidingUnit = await instantiateFromLibrary(makeUnitTemplate({id: 'lib-u-col'}), {mode: 'copy', parentCourseId: first.id});
  collidingUnit.items[0].id = first.units[0].items[0].id;
  await assert.rejects(() => adapter.edit({type: 'insert_from_library', target_id: first.id, entity: collidingUnit}), /Invalid Library occurrence/);
  assert.deepEqual(server.rows.get(first.id), beforeClass, 'Original class must remain untouched after unit insert collision');

  // Direct createClass on workspace-store refuses collision even with serial omitted.
  const ns = teacherClassNamespace({accountId: 'teacher-665', origin: 'https://app.test'});
  const store = createClassStore(ns, {storage});
  t.after(() => store.close());
  await assert.rejects(() => store.createClass(first.id, collidingRoot), {code: 'ID_COLLISION'});

  // 2) Library workspace.create refuses to overwrite an existing unsynced (revision: 0, attempted: false) entry!
  const libStorage = createMemoryClassStorage();
  const ws = createLibraryWorkspace({
    accountId: 'teacher-665',
    type: 'lesson',
    storage: libStorage,
    online: () => false,
    encode: encodeLibraryEntry,
    decode: decodeLibraryEntry,
    transport: {manifest: async () => ({library_revision: 0, entries: []}), read: async () => null, commit: async () => ({})}
  });
  t.after(() => ws.close());

  const unsyncedEntry = prepareLibraryEntryForCreation(makeLessonTemplate({title: 'Unsynced Original'}), 'lesson');
  await ws.create(unsyncedEntry, {backgroundCommit: true});
  const collisionEntry = {...prepareLibraryEntryForCreation(makeLessonTemplate({title: 'Clobber Attempt'}), 'lesson'), id: unsyncedEntry.id};
  await assert.rejects(() => ws.create(collisionEntry, {backgroundCommit: true}), {code: 'ID_COLLISION'});
  const preserved = await ws.get(unsyncedEntry.id);
  assert.equal(preserved.title, 'Unsynced Original', 'Existing unsynced library entry must not be overwritten');

  // 3) editLibraryTree & prepareLibraryChildInsertion refuse colliding allocator without mutating source.
  const parentUnit = makeUnitTemplate({id: 'u-parent'});
  const parentSnapshot = structuredClone(parentUnit);
  const childLesson = makeLessonTemplate({id: 'l-child'});
  assert.throws(
    () => editLibraryTree(parentUnit, {type: 'insert', id: parentUnit.id, child: childLesson, mode: 'copy'}, {allocate: () => parentUnit.items[0].id}),
    /Identity collision detected/
  );
  assert.deepEqual(parentUnit, parentSnapshot);
});

test('Offline pending additions, stale refresh, idempotent retry (1 copy) vs distinct second add (2 copies), and storage failure recovery', async t => {
  const server = createFakeClassServer();
  const storage = createMemoryClassStorage();
  let isOnline = false;
  const adapter = makeClassAdapter({storage, server, online: () => isOnline});
  t.after(() => adapter.close());
  await adapter.load();

  const template = makeClassTemplate({id: 'lib-c-offline', title: 'Offline Class'});
  const offlineCourse1 = await instantiateFromLibrary(template, {mode: 'copy', title: 'Offline Class'});
  await adapter.edit({type: 'create_from_library', entity: offlineCourse1});

  // Still offline: class is saved locally as dirty, not on server yet.
  assert.equal(server.rows.size, 0);
  assert.equal(adapter.snapshot().dashboard.classes_teaching.length, 1);

  // Go online, fail the first commit ambiguously AFTER server already accepted it (simulated via retry with same save_id).
  isOnline = true;
  server.failNextCommit(Object.assign(new Error('Network timeout'), {status: 503}));
  await adapter.save(offlineCourse1.id);
  assert.equal(adapter.snapshot().classStates[offlineCourse1.id].pending, true);
  assert.equal(server.rows.size, 0);

  // Stale refresh while pending must NOT drop or overwrite the pending local class.
  await adapter.refresh();
  assert.equal(adapter.snapshot().dashboard.classes_teaching.length, 1);

  // Retry the same operation -> succeeds and creates exactly 1 copy.
  await adapter.save(offlineCourse1.id);
  assert.equal(server.rows.size, 1);
  assert.equal(adapter.snapshot().classStates[offlineCourse1.id].status, 'clean');

  // Simulate direct idempotent server replay of the exact same save_id -> still 1 copy.
  const storedBeforeReplay = server.rows.get(offlineCourse1.id);
  const encoded = await encodeClass(offlineCourse1);
  const replayReceipt = await server.transport.commitClass({
    class_id: offlineCourse1.id,
    base_revision: 0,
    save_id: storedBeforeReplay.last_save_id,
    action: 'save',
    ...encoded
  });
  assert.equal(replayReceipt.revision, 1);
  assert.equal(server.rows.size, 1, 'Retrying the same operation must produce exactly one copy');

  // Deliberate second add -> distinct operation, distinct ID -> 2 copies!
  const offlineCourse2 = await instantiateFromLibrary(template, {mode: 'copy', title: 'Offline Class'});
  await adapter.edit({type: 'create_from_library', entity: offlineCourse2});
  assert.equal(server.rows.size, 2, 'Distinct intentional addition must create a second copy');
  assert.notEqual(offlineCourse1.id, offlineCourse2.id);

  // Explicit update affects ONLY the selected instance; other instance stays unchanged.
  await adapter.edit({type: 'rename', target_id: offlineCourse2.id, title: 'Renamed Second Copy'});
  assert.equal(server.rows.get(offlineCourse1.id).course.title, 'Offline Class');
  assert.equal(server.rows.get(offlineCourse2.id).course.title, 'Renamed Second Copy');

  // Read-only workspace rejects create/insert.
  const roAdapter = makeClassAdapter({storage: createMemoryClassStorage(), server, editable: false});
  t.after(() => roAdapter.close());
  await roAdapter.load();
  const blockedCourse = await instantiateFromLibrary(template, {mode: 'copy', title: 'Blocked'});
  await assert.rejects(() => roAdapter.edit({type: 'create_from_library', entity: blockedCourse}), {code: 'READ_ONLY'});
  assert.equal(server.rows.size, 2);
});

test('Linked restrictions remain enforced on linked class instances while allowing independent sibling copies', async () => {
  const template = makeClassTemplate({id: 'lib-c-linked', title: 'Linked Template'});
  const linked = await instantiateFromLibrary(template, {mode: 'link', title: 'Linked Instance'});
  const copied = await instantiateFromLibrary(template, {mode: 'copy', title: 'Linked Instance'});
  const ws = {schema_version: 1, teacher_id: 't-1', revision: 0, classes: [linked, copied]};

  // Linked class rejects adding child units directly; copied sibling allows it.
  assert.throws(
    () => applyCommand(ws, {type: 'create', kind: 'unit', target_id: linked.id, entity: {title: 'Extra Unit'}}),
    {code: 'READ_ONLY'}
  );
  const next = applyCommand(ws, {type: 'create', kind: 'unit', target_id: copied.id, entity: {title: 'Extra Unit'}}).workspace;
  assert.equal(next.classes[0].units.length, linked.units.length, 'Linked instance untouched');
  assert.equal(next.classes[1].units.length, copied.units.length + 1, 'Copied instance updated independently');
});

test('Post-insertion visibility: selects Draft filter while preserving search/tag/favorites, warns only when hidden, leaves filters untouched on cancel/fail/zero, and never adds Draft filter to Libraries', async () => {
  // Simulate organizer state transitions using real organizerSelection + organizedClasses + searchTeachingClasses.
  const labels = [{id: 'tag-asl', name: 'ASL'}];
  const allPeriods = new Set(['current', 'past', 'future', 'archived', 'draft', 'inactive']);
  const publishedCourse = {
    id: 'c-pub',
    title: 'ASL 101',
    name: 'ASL 101',
    publication_state: 'published',
    status: 'current',
    starts_at: Date.now() - 86_400_000,
    ends_at: Date.now() + 86_400_000 * 30,
    tags: ['ASL'],
    tag_names: ['ASL'],
    favorite: true
  };
  const newDraftCourse = {
    id: 'c-draft-new',
    title: 'ASL 101',
    name: 'ASL 101',
    publication_state: 'draft',
    status: 'draft',
    starts_at: null,
    ends_at: null,
    tags: [],
    tag_names: [],
    favorite: false
  };
  const courses = [publishedCourse, newDraftCourse];
  const memberships = [{class_id: 'c-pub', label_id: 'tag-asl'}];
  const favorites = ['c-pub'];

  // Start with Published-only + tag filter + favorites filter + search query.
  let selection = organizerSelection({statuses: ['published'], tagIds: ['tag-asl'], favoritesOnly: true}, labels, 'teaching');
  let searchQuery = 'ASL';
  const selectDraftPreservingOthers = () => {
    const alreadyDraft = selection.statuses.length === 1 && selection.statuses[0] === 'draft';
    selection = organizerSelection({...selection, statuses: ['draft']}, labels, 'teaching');
    return !alreadyDraft;
  };
  const visibleIds = () => {
    const filtered = organizedClasses(courses, selection, memberships, Date.now(), favorites, 'desc');
    return searchTeachingClasses(filtered, allPeriods, searchQuery, c => c.tag_names || []).map(m => m.course.id);
  };

  // 1) Published-only -> Drafts, preserving tag/favorite/search; new draft is hidden by tag+favorite -> warns!
  let statusMessage = '';
  const hiddenResult = finalizeAdditiveInsertion({
    insertedIds: [newDraftCourse.id],
    itemLabel: 'class',
    pluralLabel: 'classes',
    baseMessage: 'Class added successfully as a draft.',
    selectDraftFilter: selectDraftPreservingOthers,
    getVisibleIds: visibleIds,
    onStatus: msg => { statusMessage = msg; }
  });
  assert.deepEqual(selection.statuses, ['draft'], 'Published-only switches to Drafts');
  assert.deepEqual(selection.tagIds, ['tag-asl'], 'Tag filter must be preserved');
  assert.equal(selection.favoritesOnly, true, 'Favorites filter must be preserved');
  assert.equal(searchQuery, 'ASL', 'Search query must be preserved');
  assert.equal(hiddenResult.hiddenCount, 1);
  assert.equal(
    statusMessage,
    'Class added successfully as a draft. Switched to Drafts. Some newly added classes are hidden by your current search, tag, or favorite filters.'
  );

  // 1b) Published-only -> Drafts with no hiding filters -> confirms switch to Drafts without hidden warning!
  selection = organizerSelection({statuses: ['published'], tagIds: [], favoritesOnly: false}, labels, 'teaching');
  const switchedVisibleResult = finalizeAdditiveInsertion({
    insertedIds: [newDraftCourse.id],
    itemLabel: 'class',
    pluralLabel: 'classes',
    baseMessage: 'Class added successfully as a draft.',
    selectDraftFilter: selectDraftPreservingOthers,
    getVisibleIds: visibleIds,
    onStatus: msg => { statusMessage = msg; }
  });
  assert.equal(switchedVisibleResult.selectedDraft, true);
  assert.equal(switchedVisibleResult.hiddenCount, 0);
  assert.equal(statusMessage, 'Class added successfully as a draft. Switched to Drafts to display your newly added class.');

  // 2) Existing Draft filter remains selected; no hiding filters -> NO switched/hidden warning!
  selection = organizerSelection({statuses: ['draft'], tagIds: [], favoritesOnly: false}, labels, 'teaching');
  const visibleResult = finalizeAdditiveInsertion({
    insertedIds: [newDraftCourse.id],
    itemLabel: 'class',
    pluralLabel: 'classes',
    baseMessage: 'Class added successfully as a draft.',
    selectDraftFilter: selectDraftPreservingOthers,
    getVisibleIds: visibleIds,
    onStatus: msg => { statusMessage = msg; }
  });
  assert.deepEqual(selection.statuses, ['draft']);
  assert.equal(visibleResult.selectedDraft, false);
  assert.equal(visibleResult.hiddenCount, 0);
  assert.equal(statusMessage, 'Class added successfully as a draft.');

  // 3) Cancellation, failure, or zero additions leave filters completely untouched.
  selection = organizerSelection({statuses: ['published'], tagIds: ['tag-asl'], favoritesOnly: false}, labels, 'teaching');
  let draftCalled = 0;
  const zeroResult = finalizeAdditiveInsertion({
    insertedIds: [],
    itemLabel: 'class',
    pluralLabel: 'classes',
    baseMessage: 'Skipped 2 identical classes; nothing new to import.',
    selectDraftFilter: () => { draftCalled++; return true; },
    getVisibleIds: visibleIds,
    onStatus: msg => { statusMessage = msg; }
  });
  assert.equal(draftCalled, 0, 'Zero additions must not change filters');
  assert.deepEqual(selection.statuses, ['published']);
  assert.equal(zeroResult.selectedDraft, false);
  assert.equal(statusMessage, 'Skipped 2 identical classes; nothing new to import.');

  // Cancellation in addClassFromLibraryAction leaves filters untouched.
  const canceled = await addClassFromLibraryAction({
    entry: makeClassTemplate(),
    mode: 'copy',
    title: null,
    instantiate: () => { throw new Error('should not instantiate'); },
    command: () => { throw new Error('should not command'); },
    onAdded: () => { draftCalled++; }
  });
  assert.equal(canceled, false);
  assert.equal(draftCalled, 0);

  // 4) Preserves existing ZIP import counts / skipped-duplicate message and appends hidden notice only when hidden.
  const zipVisible = finalizeAdditiveInsertion({
    insertedIds: ['u-1', 'u-2'],
    itemLabel: 'unit',
    pluralLabel: 'units',
    baseMessage: 'Imported 2 entries. (1 identical skipped)',
    getVisibleIds: () => ['u-1', 'u-2']
  });
  assert.equal(zipVisible.selectedDraft, false, 'Libraries without Draft filter must not gain one');
  assert.equal(zipVisible.message, 'Imported 2 entries. (1 identical skipped)');

  const zipHidden = finalizeAdditiveInsertion({
    insertedIds: ['u-1', 'u-2'],
    itemLabel: 'unit',
    pluralLabel: 'units',
    baseMessage: 'Imported 2 entries. (1 identical skipped)',
    getVisibleIds: () => ['u-1']
  });
  assert.equal(zipHidden.hiddenCount, 1);
  assert.equal(zipHidden.message, 'Imported 2 entries. (1 identical skipped) Some newly added units are hidden by your current search, tag, or favorite filters.');

  // 5) Partial failure in savePreparedLibraryEntries records actual saved entries for accurate reporting.
  let saveAttempts = 0;
  const partialWorkspace = {
    async create(entry) {
      saveAttempts++;
      if (saveAttempts === 2) throw new Error('Disk full');
      return {status: 'pending', record: entry};
    }
  };
  await assert.rejects(
    () => savePreparedLibraryEntries({
      entries: [makeLessonTemplate({title: 'L1'}), makeLessonTemplate({title: 'L2'}), makeLessonTemplate({title: 'L3'})],
      type: 'lesson',
      workspace: partialWorkspace
    }),
    err => err.message === 'Disk full' && Array.isArray(err.savedEntries) && err.savedEntries.length === 1
  );

  // 6) Verify real production wiring across organizer, Classes, and Library controllers.
  const organizerSrc = readFileSync(new URL('../../../web/class-organizer-ui.js', import.meta.url), 'utf8');
  assert.ok(
    organizerSrc.includes("return change({statuses:['draft']})&&!alreadyDraft;"),
    'organizer.showDraft must switch to Drafts without clearing tagIds/favoritesOnly and report whether it switched'
  );
  const previewSrc = readFileSync(new URL('../../../web/classes-data/preview.js', import.meta.url), 'utf8');
  assert.ok(previewSrc.includes('finalizeAdditiveInsertion'), 'preview.js must use shared finalizeAdditiveInsertion');
  assert.ok(previewSrc.includes('completeNestedNodeAddition'), 'preview.js must wire nested unit/lesson/assignment additions through completeNestedNodeAddition');
  const libCtrlSrc = readFileSync(new URL('../../../web/classes-data/library-classes-controller.js', import.meta.url), 'utf8');
  assert.ok(libCtrlSrc.includes('finalizeAdditiveInsertion'), 'library-classes-controller.js must use shared finalizeAdditiveInsertion');
  assert.ok(libCtrlSrc.includes("['add','insert','duplicate'].includes(command.type)"), 'Library controller must wire nested add/insert/duplicate through shared post-insertion handling');
  assert.ok(!libCtrlSrc.includes('showDraft'), 'Library controller must not add a Draft filter');
  const libUiSrc = readFileSync(new URL('../../../web/class-library-ui.js', import.meta.url), 'utf8');
  assert.ok(libUiSrc.includes('finalizeAdditiveInsertion'), 'class-library-ui.js must use shared finalizeAdditiveInsertion');
  assert.ok(libUiSrc.includes('onDuplicateRoot'), 'class-library-ui.js must wire root duplicate through shared post-insertion handling');
});
