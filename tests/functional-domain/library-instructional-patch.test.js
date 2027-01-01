import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRichTextParagraph} from '../../shared/classes-data/studio-records.js';
import {patchLibraryEntryContent} from '../../web/classes-data/library-instructional-patch.js';
import {saveLibraryAuthoringPatch} from '../../web/classes-data/library-authoring-source.js';
import {createLibraryWorkspace} from '../../web/classes-data/library-workspace.js';
import {createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';
import {encodeLibraryEntry, decodeLibraryEntry} from '../../web/classes-data/workspace-compression-worker.js';

const classId = 'lib-class-1';
const assignmentId = 'lib-assign-1';
const lessonId = 'lesson-owned';

function instruction({entryId, libraryType, itemId, id, text = '', assetId = null}) {
  return {
    id, owner: {scope: 'library', libraryType, entryId, itemId}, authorId: 'teacher-1', authorRole: 'teacher',
    purpose: 'instruction', status: 'published', parentId: null, videoInstanceId: null, timestampMs: null,
    createdAt: 1000, updatedAt: 1000,
    content: {richText: createRichTextParagraph(text), videos: assetId ? [{instanceId: id + '-video', assetId}] : []}
  };
}

const assignmentInstruction = (id, text, assetId) => instruction({
  entryId: assignmentId, libraryType: 'assignment', itemId: assignmentId, id, text, assetId
});
const lessonInstruction = (id, text, assetId) => instruction({
  entryId: classId, libraryType: 'class', itemId: lessonId, id, text, assetId
});

function quizFor(comment, id, choices = ['A', 'B']) {
  return {
    id, owner: comment.owner, authorId: comment.authorId, authorRole: comment.authorRole,
    purpose: 'quizQuestion', status: 'published', videoInstanceId: comment.content.videos[0].instanceId,
    timestampMs: 2000, createdAt: 1000, updatedAt: 1000,
    content: {richText: createRichTextParagraph('Which sign?'), videos: []},
    question: {format: 'multiple_choice', options: choices.map((text, i) => ({id: 'choice-' + i, text})), correctOptionId: 'choice-0'}
  };
}

function assignmentDocument() {
  return {
    id: assignmentId, library_type: 'assignment', title: 'Original Assignment', tags: ['asl-1', 'week-1'],
    favorite: true, revision: 3, expected_response_format: 'video',
    comments: [assignmentInstruction('c-0', 'Existing instruction')]
  };
}

function classDocument() {
  return {
    id: classId, library_type: 'class', title: 'ASL 101 Template', tags: ['core'], favorite: false, revision: 0,
    units: [
      {id: 'unit-owned', slot_id: 'slot-unit', title: 'Owned Unit', items: [
        {id: lessonId, slot_id: 'slot-lesson', type: 'lesson', title: 'Owned Lesson', comments: [
          lessonInstruction('initial-video', '', 'vid-1'), lessonInstruction('initial-text', 'Lesson text')
        ]},
        {id: 'assignment-sibling', slot_id: 'slot-assignment', type: 'assignment', title: 'Sibling Assignment',
          expected_response_format: 'both', comments: []},
        {id: 'lesson-copied', slot_id: 'slot-copy', type: 'lesson', title: 'Copied Lesson',
          reuse_mode: 'copy', library_id: 'src-lesson-1', source: {mode: 'copy', library_id: 'src-lesson-1'}, comments: []},
        {id: 'lesson-linked', slot_id: 'slot-link', type: 'lesson', title: 'Linked Lesson',
          reuse_mode: 'link', library_id: 'src-lesson-2'}
      ]},
      {id: 'unit-linked', slot_id: 'slot-unit-link', title: 'Linked Unit', reuse_mode: 'link', library_id: 'src-unit-1'}
    ]
  };
}

test('patching a direct Library target preserves the canonical quiz, metadata and defaults', () => {
  const entry = assignmentDocument();
  const untouched = patchLibraryEntryContent(entry);
  assert.notEqual(untouched, entry);
  assert.deepEqual(untouched, entry);

  const video = assignmentInstruction('video', '', 'vid-1');
  const text = assignmentInstruction('text', 'Updated instructions');
  const quiz = quizFor(video, 'q-2');
  const patched = patchLibraryEntryContent(entry, {
    title: 'Updated Assignment', comments: [video, text], annotations: [quiz], quiz_mode: true
  });
  assert.equal(patched.title, 'Updated Assignment');
  assert.deepEqual(patched.comments, [video, text]);
  assert.deepEqual(patched.annotations, [quiz]);
  assert.equal(patched.quiz_mode, true);
  assert.deepEqual(patched.tags, entry.tags);
  assert.equal(patched.favorite, true);
  assert.equal(patched.revision, 3);
  assert.equal(patched.expected_response_format, 'video');
});

test('patching a nested owned or copied node leaves its siblings and parent metadata untouched', () => {
  const doc = classDocument();
  const snapshot = structuredClone(doc);
  const comments = [doc.units[0].items[0].comments[0], lessonInstruction('revised', 'Revised')];
  const patched = patchLibraryEntryContent(doc, {title: 'Renamed Owned Lesson', comments}, {nodeId: lessonId});
  assert.equal(patched.title, doc.title);
  assert.deepEqual(patched.tags, doc.tags);
  assert.equal(patched.favorite, doc.favorite);
  assert.equal(patched.revision, doc.revision);
  assert.equal(patched.units[0].title, doc.units[0].title);
  assert.equal(patched.units[0].items[0].title, 'Renamed Owned Lesson');
  assert.deepEqual(patched.units[0].items[0].comments, comments);
  assert.deepEqual(patched.units[0].items.slice(1), doc.units[0].items.slice(1));
  assert.deepEqual(patched.units[1], doc.units[1]);
  assert.deepEqual(doc, snapshot);

  const copied = patchLibraryEntryContent(doc, {title: 'Edited Copy'}, {nodeId: 'lesson-copied'});
  assert.equal(copied.units[0].items[2].title, 'Edited Copy');
  assert.equal(copied.units[0].items[2].reuse_mode, 'copy');
  assert.equal(copied.units[0].items[2].library_id, 'src-lesson-1');
  assert.deepEqual(copied.units[0].items[0], doc.units[0].items[0]);
});

test('patches ignore inherited and non-allowlisted fields that could change identity or tenancy', () => {
  const doc = classDocument();
  const comments = [lessonInstruction('safe', 'Allowed change')];
  const payload = Object.assign(Object.create({title: 'Inherited Title'}), {
    comments, id: 'hijacked-id', type: 'assignment', library_type: 'unit', library_id: 'injected-link',
    reuse_mode: 'link', source: {mode: 'link', library_id: 'injected-link'}, revision: 999,
    tags: ['injected'], units: [], items: [], assessment: {type: 'quiz'}, video_replaced_at: 12345, extra: 'ignored'
  });
  const patched = patchLibraryEntryContent(doc, payload, {nodeId: lessonId});
  assert.deepEqual(patched.units[0].items[0], {...doc.units[0].items[0], comments});
  assert.deepEqual(patched.units[0].items.slice(1), doc.units[0].items.slice(1));
});

test('linked nodes, descendants of linked units and missing targets are rejected without mutation', () => {
  const doc = classDocument();
  const [ownedUnit, linkedUnit] = doc.units;
  ownedUnit.items.push({id: 'legacy-link', type: 'lesson', title: 'Legacy Link', library_id: 'legacy-template'});
  linkedUnit.items = [{id: 'linked-descendant', type: 'lesson', title: 'Linked Descendant'}];
  const snapshot = structuredClone(doc);
  for (const nodeId of ['lesson-linked', 'legacy-link', 'unit-linked', 'linked-descendant', 'missing-node']) {
    assert.throws(() => patchLibraryEntryContent(doc, {title: 'Should fail'}, {nodeId}), /Owned Library item is unavailable/);
  }
  assert.throws(() => patchLibraryEntryContent(null, {title: 'Should fail'}), /Owned Library item is unavailable/);
  assert.deepEqual(doc, snapshot);
});

test('canonical placements support unchanged video, replacement, explicit clearing and defensive copies', () => {
  const entry = assignmentDocument();
  const initial = assignmentInstruction('video', '', 'vid-1');
  const first = patchLibraryEntryContent(entry, {comments: [initial]});
  assert.deepEqual(first.comments, [initial]);
  assert.deepEqual(patchLibraryEntryContent(first, {comments: [initial]}), first);

  const replacement = assignmentInstruction('video', '', 'vid-2');
  const quiz = quizFor(replacement, 'question');
  const patch = {comments: [replacement], annotations: [quiz], quiz_mode: true};
  const expected = structuredClone(patch);
  const replaced = patchLibraryEntryContent(first, patch);
  replacement.content.videos[0].assetId = 'mutated-input';
  quiz.question.options[0].text = 'mutated input';
  assert.deepEqual(replaced.comments, expected.comments);
  assert.deepEqual(replaced.annotations, expected.annotations);
  assert.equal(replaced.comments[0].content.videos[0].instanceId, initial.content.videos[0].instanceId);

  const swept = patchLibraryEntryContent(replaced, {title: '', comments: [], annotations: [], quiz_mode: false});
  assert.equal(swept.title, '');
  assert.deepEqual(swept.comments, []);
  assert.deepEqual(swept.annotations, []);
  assert.equal(swept.quiz_mode, undefined);
  assert.deepEqual(patchLibraryEntryContent(swept, {comments: [], annotations: []}), swept);
  replaced.tags.push('mutated-output');
  assert.deepEqual(entry.tags, ['asl-1', 'week-1']);
  assert.deepEqual(entry.comments, [assignmentInstruction('c-0', 'Existing instruction')]);
});

test('the owner workspace writes an owned patch once and leaves rejected lookups unsaved', async t => {
  const commits = [];
  const workspace = createLibraryWorkspace({
    accountId: 'teacher-1', type: 'class', storage: createMemoryClassStorage(),
    transport: {
      manifest: async () => ({library_revision: commits.length, entries: []}),
      read: async () => null,
      commit: async box => {
        commits.push(box);
        return {entry_id: box.id, library_type: 'class', revision: commits.length, library_revision: commits.length, save_id: box.save_id};
      }
    },
    online: () => true, canWrite: () => true, encode: encodeLibraryEntry, decode: decodeLibraryEntry
  });
  t.after(() => workspace.close());
  const initial = classDocument();
  initial.units[0].items = initial.units[0].items.filter(item => item.id !== 'lesson-copied');
  await workspace.save(initial);
  const stored = await workspace.get(classId);
  const initialCommitCount = commits.length;
  let saveCalls = 0;
  const monitored = {get: id => workspace.get(id), save: doc => { saveCalls++; return workspace.save(doc); }};
  const options = {accountId: 'teacher-1', workspace: monitored, entryId: classId};
  for (const nodeId of ['lesson-linked', 'unit-linked', 'missing-node']) {
    await assert.rejects(saveLibraryAuthoringPatch({...options, nodeId, patch: {title: 'Blocked'}}), /Owned Library item is unavailable/);
  }
  await assert.rejects(saveLibraryAuthoringPatch({...options, nodeId: lessonId, isActive: () => false}), /read-only/);
  assert.equal(saveCalls, 0);
  assert.equal(commits.length, initialCommitCount);
  assert.deepEqual(await workspace.get(classId), stored);

  const comments = [lessonInstruction('saved', '', 'vid-2')];
  const saved = await saveLibraryAuthoringPatch({...options, nodeId: lessonId, patch: {title: 'Saved Owned Lesson', comments}});
  assert.equal(saveCalls, 1);
  assert.equal(commits.length, initialCommitCount + 1);
  assert.equal(saved.item.title, 'Saved Owned Lesson');
  assert.deepEqual(saved.item.comments, comments);
  assert.deepEqual(saved.entry.units[0].items[1], stored.units[0].items[1]);
  assert.deepEqual(saved.entry.tags, ['core']);
  assert.deepEqual(await workspace.get(classId), saved.entry);
});

test('the authoring adapter applies the canonical patch before saving and reloads the saved Library document', () => {
  const adapter = readFileSync(new URL('../../web/classes-data/library-authoring-source.js', import.meta.url), 'utf8');
  const body = adapter.slice(adapter.indexOf('export async function saveLibraryAuthoringPatch('));
  const patchAt = body.indexOf('patchLibraryEntryContent(entry, patch, {nodeId, now})');
  const saveAt = body.indexOf('workspace.save(next,');
  const reloadAt = body.indexOf('workspace.get(entryId)', saveAt);
  assert.ok(patchAt >= 0 && saveAt > patchAt && reloadAt > saveAt);
  const app = readFileSync(new URL('../../web/app.js', import.meta.url), 'utf8');
  assert.doesNotMatch(app, /studioBlobLibrary|openBlobLibrary|saveLibraryEntryContent/);
});
