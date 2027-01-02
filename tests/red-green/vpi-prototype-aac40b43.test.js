import test from 'node:test';
import assert from 'node:assert/strict';
import {saveLibraryAuthoringPatch} from '../../web/classes-data/library-authoring-source.js';

const RED_GREEN_MSG = 'RED-GREEN: VPI prototype aac40b43 requires Library authoring quiz assessment patches to persist native quiz payload';

test('VPI prototype aac40b43 translates Library authoring assessment patches to native quiz field', async () => {
  const owner = {scope: 'library', entryId: 'lib-assign-1', libraryType: 'assignment'};
  let stored = {
    id: 'lib-assign-1',
    library_type: 'assignment',
    title: 'Quiz Assignment',
    comments: [{
      id: 'c-inst-1', owner, authorId: 'teacher-1', authorRole: 'teacher', purpose: 'instruction', status: 'published',
      content: {richText: [], videos: [{instanceId: 'vi-1', assetId: 'asset-1'}]},
      parentId: null, videoInstanceId: null, timestampMs: null, createdAt: 1000, updatedAt: 1000
    }]
  };
  const workspace = {
    isReadOnly: () => false,
    records: async () => [],
    get: async id => (id === stored.id ? structuredClone(stored) : null),
    save: async next => {
      stored = structuredClone(next);
      return {status: 'clean'};
    }
  };
  const result = await saveLibraryAuthoringPatch({
    accountId: 'teacher-1',
    workspace,
    entryId: stored.id,
    patch: {
      quiz_mode: true,
      annotations: [{
        id: 'q-1', owner, authorId: 'teacher-1', authorRole: 'teacher', purpose: 'quizQuestion', status: 'published',
        videoInstanceId: 'vi-1', timestampMs: 1500,
        content: {richText: [{type: 'p', children: [{type: 'text', text: 'What sign is shown?'}]}], videos: []},
        question: {
          format: 'multiple_choice',
          options: [{id: 'opt-0', text: 'Hello'}, {id: 'opt-1', text: 'Goodbye'}],
          correctOptionId: 'opt-0'
        },
        createdAt: 1001, updatedAt: 1001
      }]
    }
  });
  assert.equal(result.entry.quiz_mode, true, RED_GREEN_MSG);
  assert.equal(result.entry.annotations?.length, 1, RED_GREEN_MSG);
});
