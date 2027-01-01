import test from 'node:test';
import assert from 'node:assert/strict';
import {commentDisplayText, createRichTextParagraph, validateComment} from '../../shared/classes-data/studio-records.js';

test('Canonical instruction records retain order, stable selection identity and text previews', () => {
  const owner = {scope: 'class', classId: 'c1', itemId: 'l1'};
  const make = (id, content, createdAt) => validateComment({
    id, owner, authorId: 'teacher', authorRole: 'teacher', purpose: 'instruction',
    content, status: 'published', parentId: null, videoInstanceId: null, timestampMs: null,
    createdAt, updatedAt: createdAt
  }, {allowedPurposes: ['instruction']});

  const records = [
    make('z', {richText: createRichTextParagraph(' <b>Safe</b> preview '), videos: []}, 1000),
    make('a', {richText: [], videos: [{instanceId: 'vi-a', assetId: 'asset'}]}, 1001),
    make('c', {richText: createRichTextParagraph('x'.repeat(181)), videos: []}, 1002)
  ];
  assert.deepEqual(records.map(r => r.id), ['z', 'a', 'c']);
  assert.equal(commentDisplayText(records[0]), '<b>Safe</b> preview');
  assert.equal(commentDisplayText(records[1]), '');
  assert.equal(records[1].content.videos[0].assetId, 'asset');
  assert.equal(commentDisplayText(records[2]).length, 181);
});
