import test from 'node:test';
import assert from 'node:assert/strict';
import {loadLibraryAuthoringTarget} from '../../web/classes-data/library-authoring-source.js';

const message = 'RED-GREEN: loadLibraryAuthoringTarget must allow readOnly: true without edit ownership';

test('Read-only Library target loads and mounts Studio without edit ownership', async () => {
  const entry = {id: 'l-ro', library_type: 'lesson', title: 'Read-only Lesson', comments: []};
  let loaded;
  try {
    loaded = await loadLibraryAuthoringTarget({
      accountId: 'teacher-1',
      workspace: {isReadOnly: () => true, get: async () => entry},
      entryId: 'l-ro',
      readOnly: true,
      canEdit: () => false
    });
  } catch (error) {
    assert.fail(`${message}\n${error.message}`);
  }
  assert.equal(loaded.node.id, 'l-ro', message);
  assert.equal(loaded.kind, 'lesson', message);
});
