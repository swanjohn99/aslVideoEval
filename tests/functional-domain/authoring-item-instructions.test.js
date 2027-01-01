import test from 'node:test';
import assert from 'node:assert/strict';
import {instructionSnapshot} from '../../shared/classes-data/protected-instructions.js';
import {instantiateFromLibrary} from '../../shared/classes-data/library-model.js';
import {createRichTextParagraph} from '../../shared/classes-data/studio-records.js';

function canonicalInstruction(owner, id, {text = null, assetId = null, instanceId = null, status = 'published'} = {}) {
  return {
    id,
    owner,
    authorId: 'teacher',
    authorRole: 'teacher',
    purpose: 'instruction',
    status,
    content: {
      richText: text ? createRichTextParagraph(text) : [],
      videos: assetId ? [{instanceId: instanceId || 'vi-' + id, assetId}] : []
    },
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt: 1000,
    updatedAt: 1000
  };
}

test('Authoring item snapshot maps canonical published instructions, copies, and excludes drafts and submissions', async () => {
  assert.deepEqual(instructionSnapshot(null), {type: 'assignment'});
  assert.deepEqual(instructionSnapshot({id: 'l-blank', type: 'lesson', comments: []}), {type: 'assignment'});

  const owner = {scope: 'class', classId: 'c1', itemId: 'a1'};
  const item = {
    id: 'a1',
    type: 'assignment',
    title: 'Fingerspelling',
    publication_state: 'published',
    comments: [
      canonicalInstruction(owner, 'inst-text', {text: 'Watch carefully and practice.'}),
      canonicalInstruction(owner, 'inst-vid', {assetId: 'vid-assign'}),
      canonicalInstruction(owner, 'inst-draft', {text: 'Hidden draft', status: 'draft'}),
      {
        id: 'sub-1',
        owner: {...owner, studentId: 's1'},
        authorId: 's1',
        authorRole: 'student',
        purpose: 'writtenSubmission',
        status: 'published',
        content: {richText: createRichTextParagraph('Private student submission'), videos: []},
        parentId: null,
        videoInstanceId: null,
        timestampMs: null,
        createdAt: 1001,
        updatedAt: 1001
      }
    ]
  };

  const snap = instructionSnapshot(item);
  const projected = snap.comments.map(c => JSON.parse(c));
  assert.deepEqual(projected.map(c => c.id).sort(), ['inst-text', 'inst-vid']);

  // Instantiating from a Library lesson remaps IDs and preserves canonical instructions on copies.
  const libOwner = {scope: 'library', libraryType: 'lesson', entryId: 'lib-1', itemId: 'lib-1'};
  const libLesson = {
    id: 'lib-1',
    library_type: 'lesson',
    title: 'Library Lesson',
    revision: 1,
    tags: [],
    favorite: false,
    comments: [canonicalInstruction(libOwner, 'lib-inst', {text: 'Library instruction'})]
  };
  const copied = await instantiateFromLibrary(libLesson, {mode: 'copy', parentCourseId: 'c1'});
  assert.equal(copied.comments.length, 1);
  assert.notEqual(copied.comments[0].id, 'lib-inst');
  assert.deepEqual(copied.comments[0].owner, {scope: 'class', classId: 'c1', itemId: copied.id});
});
