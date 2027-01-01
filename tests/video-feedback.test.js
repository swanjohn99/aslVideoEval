import test from 'node:test';
import assert from 'node:assert/strict';
import {createRichTextParagraph, validateAnnotation, validateInstructionRecords} from '../shared/classes-data/studio-records.js';
import {collectStudentAssetIds, projectStudentClass} from '../shared/classes-data/class-projection.js';
import {collectStudentPrefetchAssets} from '../web/student-media-prefetch.js';

const owner = {scope: 'class', classId: 'class1', itemId: 'lesson'};
const instruction = {
  id: 'instruction', owner, authorId: 'teacher', authorRole: 'teacher', purpose: 'instruction',
  status: 'published', parentId: null, videoInstanceId: null, timestampMs: null, createdAt: 1000, updatedAt: 1000,
  content: {richText: [], videos: [{instanceId: 'video1', assetId: 'source-asset'}]}
};
const entry = {
  id: 'feedback', owner, authorId: 'teacher', authorRole: 'teacher', purpose: 'timedInstruction',
  videoInstanceId: 'video1', timestampMs: 1500, endTimestampMs: 2000, category: 'Correction', status: 'published',
  content: {richText: createRichTextParagraph('Watch'), videos: [{instanceId: 'clip1', assetId: 'clip-public', title: 'Example'}]},
  createdAt: 1000, updatedAt: 1000, responseLibraryId: 'library-source'
};

test('canonical timed instructions retain their content and reject invalid ranges or duplicate entries', () => {
  assert.deepEqual(validateAnnotation(entry), entry);
  assert.throws(() => validateAnnotation({...entry, endTimestampMs: 1000}), /timestamp/i);
  assert.throws(() => validateInstructionRecords({comments: [instruction], annotations: [entry, entry]}, owner), /Duplicate instruction Annotation ID/);
});

test('student projection and prefetch retain public instruction clips and exclude drafts and private metadata', () => {
  const draft = {...entry, id: 'draft', status: 'draft', content: {
    richText: [], videos: [{instanceId: 'clip2', assetId: 'clip-draft'}]
  }};
  const item = {id: 'lesson', type: 'lesson', title: 'Lesson', publication_state: 'published',
    comments: [instruction], annotations: [{...entry, privateNote: 'Teacher only'}, draft]};
  const course = {id: 'class1', title: 'Class', publication_state: 'published',
    units: [{id: 'unit', title: 'Unit', publication_state: 'published', items: [item]}]};
  const projected = projectStudentClass(course);
  const [visible] = projected.units[0].items;
  assert.deepEqual(visible.annotations.map(annotation => annotation.id), [entry.id]);
  assert.deepEqual(visible.annotations[0].content, entry.content);
  assert.equal(Object.hasOwn(visible.annotations[0], 'privateNote'), false);
  assert.equal(Object.hasOwn(visible.annotations[0], 'responseLibraryId'), false);
  assert.equal(item.annotations[0].privateNote, 'Teacher only');
  assert.deepEqual(collectStudentAssetIds(projected), ['clip-public', 'source-asset']);
  assert.deepEqual(collectStudentPrefetchAssets({
    unitVideos: [visible], knownAssetIds: ['source-asset', 'clip-public', 'clip-draft']
  }), ['source-asset', 'clip-public']);
});
