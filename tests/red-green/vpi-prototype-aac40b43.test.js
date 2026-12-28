import test from 'node:test';
import assert from 'node:assert/strict';
import {saveLibraryAuthoringPatch} from '../../web/classes-data/library-authoring-source.js';

const RED_GREEN_MSG = 'RED-GREEN: VPI prototype aac40b43 requires Library authoring quiz assessment patches to persist native quiz payload';

test('VPI prototype aac40b43 translates Library authoring assessment patches to native quiz field', async () => {
  let stored = {
    id: 'lib-assign-1',
    library_type: 'assignment',
    title: 'Quiz Assignment',
    description: [],
    asset_id: 'asset-1'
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
      assessment: {
        type: 'quiz',
        written_response_enabled: true,
        questions: [{
          id: 'q-1',
          timestamp_ms: 1500,
          type: 'multiple_choice',
          question: 'What sign is shown?',
          choices: ['Hello', 'Goodbye'],
          correct_choice: 0
        }]
      }
    }
  });
  assert.equal(result.entry.quiz?.written_response_enabled, true, RED_GREEN_MSG);
  assert.equal(result.entry.quiz?.questions?.length, 1, RED_GREEN_MSG);
});
