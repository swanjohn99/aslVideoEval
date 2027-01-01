import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAddInstructionPatch,
  buildDeleteInstructionPatch,
  buildEditInstructionPatch,
  buildReplaceVideoPatch,
  formatAuthoringTimestamp,
  isAuthoringVideoFile
} from '../../web/studio-authoring-mutations.js';
import {supportsEmbeddedClassesAuthoring} from '../../web/classes-data/classes-authoring-source.js';
import {commentDisplayText,createRichTextParagraph} from '../../shared/classes-data/studio-records.js';

test('Instruction mutation builders support add, edit, delete, video replacement, timestamps and idempotent retry', () => {
  assert.equal(formatAuthoringTimestamp(0), '00:00');
  assert.equal(formatAuthoringTimestamp(125.8), '02:05');
  assert.equal(formatAuthoringTimestamp(-1), '');
  assert.equal(formatAuthoringTimestamp(null), '');
  assert.equal(isAuthoringVideoFile({type: 'video/webm', name: 'a.bin'}), true);
  assert.equal(isAuthoringVideoFile({type: '', name: 'clip.mp4'}), true);
  assert.equal(isAuthoringVideoFile({type: 'image/png', name: 'pic.png'}), false);
  assert.equal(isAuthoringVideoFile(null), false);

  assert.equal(supportsEmbeddedClassesAuthoring({kind: 'lesson'}), true);
  assert.equal(supportsEmbeddedClassesAuthoring({kind: 'assignment'}), true);
  assert.equal(supportsEmbeddedClassesAuthoring({kind: 'unit'}), false);

  const owner = {scope: 'class', classId: 'class-1', itemId: 'lesson-1'};
  const item = {
    id: 'lesson-1',
    class_id: 'class-1',
    type: 'lesson',
    comments: [],
    annotations: []
  };

  // Add text instruction with rich text.
  const added = buildAddInstructionPatch(item, {
    id: 'inst-1',
    richText: createRichTextParagraph('Watch the handshape.')
  }, {owner, now: 1000});
  assert.equal(added.unchanged, false);
  assert.equal(added.comment.purpose, 'instruction');
  assert.equal(commentDisplayText(added.comment), 'Watch the handshape.');
  item.comments = added.patch.comments;

  // Idempotent retry with the same ID returns unchanged without duplicating.
  const retryAdd = buildAddInstructionPatch(item, {id: 'inst-1', body: 'Watch the handshape.'}, {owner});
  assert.equal(retryAdd.unchanged, true);
  assert.equal(retryAdd.patch, null);

  // Reject blank content or mixed text+video content.
  assert.throws(() => buildAddInstructionPatch(item, {id: 'inst-2', body: '   '}, {owner}), /Enter instruction text/);
  assert.throws(() => buildAddInstructionPatch(item, {id: 'inst-3', body: 'Caption', assetId: 'asset-a'}, {owner}), /stored separately/);

  // Edit preserves createdAt and identity.
  const edited = buildEditInstructionPatch(item, 'inst-1', {
    richText: createRichTextParagraph('Watch the handshape closely.')
  }, {now: 1500});
  assert.equal(edited.unchanged, false);
  assert.equal(edited.comment.createdAt, 1000);
  assert.equal(edited.comment.updatedAt, 1500);
  assert.equal(commentDisplayText(edited.comment), 'Watch the handshape closely.');
  item.comments = edited.patch.comments;

  // Unchanged edit returns unchanged: true.
  const noopEdit = buildEditInstructionPatch(item, 'inst-1', {
    richText: createRichTextParagraph('Watch the handshape closely.')
  });
  assert.equal(noopEdit.unchanged, true);

  assert.throws(() => buildEditInstructionPatch(item, 'missing', {body: 'x'}), /not found/);
  assert.throws(() => buildDeleteInstructionPatch(item, 'inst-1', {readOnly: true}), /authoring mode/);

  // Add video instruction and replace video minting a fresh videoInstanceId.
  const addedVideo = buildAddInstructionPatch(item, {id: 'vid-1', assetId: 'asset-a', videoInstanceId: 'vi-1'}, {owner, now: 2000});
  item.comments = addedVideo.patch.comments;
  assert.throws(() => buildEditInstructionPatch(item, 'vid-1', {body: 'Nope'}), /disabled on video/);

  // Dependent timedInstruction annotation blocks replacement until detachAnnotations is confirmed.
  item.annotations = [{
    id: 'ann-1',
    owner,
    authorId: 'teacher',
    authorRole: 'teacher',
    purpose: 'timedInstruction',
    videoInstanceId: 'vi-1',
    timestampMs: 5000,
    content: {richText: createRichTextParagraph('Look here'), videos: []},
    status: 'published',
    createdAt: 2100,
    updatedAt: 2100
  }];
  assert.throws(() => buildReplaceVideoPatch(item, 'vid-1', {assetId: 'asset-b', now: 3000}), err => err.code === 'DEPENDENT_ANNOTATIONS');

  const replaced = buildReplaceVideoPatch(item, 'vid-1', {assetId: 'asset-b', detachAnnotations: true, now: 3000});
  assert.equal(replaced.unchanged, false);
  assert.equal(replaced.comment.content.videos[0].assetId, 'asset-b');
  assert.notEqual(replaced.videoInstanceId, 'vi-1');
  assert.deepEqual(replaced.patch.annotations, []);
  item.comments = replaced.patch.comments;
  item.annotations = replaced.patch.annotations;

  assert.throws(() => buildReplaceVideoPatch(item, 'vid-1', {assetId: ''}), /assetId is required/);
  assert.throws(() => buildReplaceVideoPatch(item, 'missing', {assetId: 'asset-c'}), /not found/);

  // Delete permitted study comment.
  const deleted = buildDeleteInstructionPatch(item, 'inst-1');
  assert.equal(deleted.patch.comments.some(c => c.id === 'inst-1'), false);
  assert.equal(deleted.patch.comments.some(c => c.id === 'vid-1'), true);
});
