import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAddInstructionPatch,
  buildDeleteInstructionPatch,
  buildEditInstructionPatch,
  buildReplaceVideoPatch,
  canDeleteInstruction,
  canEditInstruction,
  canReplaceInstructionVideo,
  finalizeAuthoringVideoJob,
  formatAuthoringTimestamp,
  isAuthoringVideoFile
} from '../../web/studio-authoring-mutations.js';
import {supportsEmbeddedClassesAuthoring} from '../../web/classes-data/classes-authoring-source.js';
import {authoringItemInstructions} from '../../web/studio-authoring-instructions.js';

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

  const item = {
    id: 'lesson-1',
    type: 'lesson',
    asset_id: 'prompt-vid-1',
    description: 'Intro',
    comments: []
  };

  // Add text instruction with timestamp and rich text.
  const added = buildAddInstructionPatch(item, {
    id: 'inst-1',
    body: 'Watch the handshape.',
    rich_text: [{type: 'p', children: [{type: 'text', text: 'Watch the handshape.'}]}],
    timestamp: 42,
    parent_comment_id: 'vid-parent'
  }, {now: 1000});
  assert.equal(added.unchanged, false);
  assert.equal(added.comment.timestamp, 42);
  assert.equal(added.comment.parent_comment_id, 'vid-parent');
  assert.equal(added.comment.comment_kind, 'text');
  item.comments = added.patch.comments;

  // Idempotent retry with the same ID returns unchanged without duplicating.
  const retryAdd = buildAddInstructionPatch(item, {id: 'inst-1', body: 'Watch the handshape.'});
  assert.equal(retryAdd.unchanged, true);
  assert.equal(retryAdd.patch, null);

  // Reject missing ID or blank content.
  assert.throws(() => buildAddInstructionPatch(item, {id: '', body: 'Hi'}), /ID is required/);
  assert.throws(() => buildAddInstructionPatch(item, {id: 'inst-2', body: '   '}), /Enter instruction text/);

  // Edit preserves timestamp, parent_comment_id, created_at, and identity.
  const edited = buildEditInstructionPatch(item, 'inst-1', {
    body: 'Watch the handshape closely.',
    rich_text: [{type: 'p', children: [{type: 'text', text: 'Watch the handshape closely.'}]}]
  });
  assert.equal(edited.unchanged, false);
  assert.equal(edited.comment.timestamp, 42);
  assert.equal(edited.comment.parent_comment_id, 'vid-parent');
  assert.equal(edited.comment.created_at, 1000);
  item.comments = edited.patch.comments;

  // Unchanged edit returns unchanged: true.
  const noopEdit = buildEditInstructionPatch(item, 'inst-1', {
    body: 'Watch the handshape closely.',
    rich_text: [{type: 'p', children: [{type: 'text', text: 'Watch the handshape closely.'}]}]
  });
  assert.equal(noopEdit.unchanged, true);

  // Prompt and quiz checkpoints cannot be edited or deleted as regular instructions.
  assert.equal(canEditInstruction({id: '__prompt__', is_prompt: true}), false);
  assert.equal(canEditInstruction({id: 'q1', comment_kind: 'question'}), false);
  assert.equal(canEditInstruction({id: 'inst-1', is_prompt: false}), true);
  assert.equal(canDeleteInstruction({id: 'inst-1', is_prompt: false}, {canDelete: false}), false);
  assert.equal(canReplaceInstructionVideo({id: '__prompt__', is_prompt: true, asset_id: 'prompt-vid-1'}), true);
  assert.equal(canReplaceInstructionVideo({id: 'inst-1', asset_id: null}), false);

  assert.throws(() => buildEditInstructionPatch(item, '__prompt__', {body: 'x'}), /Opening prompt/);
  assert.throws(() => buildEditInstructionPatch(item, 'missing', {body: 'x'}), /not found/);
  assert.throws(() => buildDeleteInstructionPatch(item, 'inst-1', {canDelete: false}), /permission/i);
  assert.throws(() => buildDeleteInstructionPatch(item, '__prompt__'), /Opening prompts/);

  // Add video instruction and replace video preserving video_replaced_at and timestamp.
  const addedVideo = buildAddInstructionPatch(item, {id: 'vid-1', asset_id: 'asset-a', timestamp: 15}, {now: 2000});
  item.comments = addedVideo.patch.comments;
  const projected = authoringItemInstructions(item);
  assert.equal(projected.find(c => c.id === 'vid-1').timestamp, 15);

  const replaced = buildReplaceVideoPatch(item, 'vid-1', {assetId: 'asset-b', now: 3000});
  assert.equal(replaced.unchanged, false);
  assert.equal(replaced.comment.asset_id, 'asset-b');
  assert.equal(replaced.comment.video_replaced_at, 3000);
  assert.equal(replaced.comment.timestamp, 15);
  item.comments = replaced.patch.comments;

  assert.equal(buildReplaceVideoPatch(item, 'vid-1', {assetId: 'asset-b'}).unchanged, true);
  const promptReplaced = buildReplaceVideoPatch(item, '__prompt__', {assetId: 'prompt-vid-2', now: 4000});
  assert.deepEqual(promptReplaced.patch, {asset_id: 'prompt-vid-2'});
  assert.equal(buildReplaceVideoPatch(item, '__prompt__', {assetId: 'prompt-vid-1'}).unchanged, true);
  assert.throws(() => buildReplaceVideoPatch(item, 'vid-1', {assetId: ''}), /asset ID is required/);
  assert.throws(() => buildReplaceVideoPatch(item, 'missing', {assetId: 'asset-c'}), /not found/);

  // Quiz comment guard.
  item.comments.push({id: 'q-1', comment_kind: 'question', body: 'Quiz?', asset_id: 'asset-q'});
  assert.throws(() => buildEditInstructionPatch(item, 'q-1', {body: 'Edited'}), /Quiz checkpoints/);
  assert.throws(() => buildReplaceVideoPatch(item, 'q-1', {assetId: 'asset-q2'}), /Quiz checkpoints/);
  assert.throws(() => buildDeleteInstructionPatch(item, 'q-1'), /Quiz checkpoints/);

  // Delete permitted study comment.
  const deleted = buildDeleteInstructionPatch(item, 'inst-1', {canDelete: true});
  assert.equal(deleted.patch.comments.some(c => c.id === 'inst-1'), false);
  assert.equal(deleted.patch.comments.some(c => c.id === 'vid-1'), true);
});

test('finalizeAuthoringVideoJob commits add and replace video patches idempotently', async () => {
  let item = {id: 'lesson-1', type: 'lesson', asset_id: 'prompt-1', comments: []};
  const saved = [];
  const media = {awaitVideoSynced: async id => ({asset_id: 'asset-' + id})};
  const savePatch = async patch => {
    saved.push(patch);
    item = {...item, ...patch};
    return item;
  };

  const added = await finalizeAuthoringVideoJob(
    {jobId: 'j1', mode: 'add', commentId: 'c1', body: 'Demo', timestamp: 5},
    {media, getItem: () => item, savePatch, now: () => 100}
  );
  assert.equal(added.aborted, false);
  assert.equal(added.unchanged, false);
  assert.equal(item.comments.length, 1);
  assert.equal(item.comments[0].asset_id, 'asset-j1');

  const replaced = await finalizeAuthoringVideoJob(
    {jobId: 'j2', mode: 'replace', targetId: 'c1'},
    {media, getItem: () => item, savePatch, now: () => 200}
  );
  assert.equal(replaced.unchanged, false);
  assert.equal(item.comments[0].asset_id, 'asset-j2');
  assert.equal(item.comments[0].video_replaced_at, 200);
  assert.equal(saved.length, 2);
});
