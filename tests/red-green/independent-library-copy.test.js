import test from 'node:test';
import assert from 'node:assert/strict';
import {createLibraryWorkspace} from '../../web/classes-data/library-workspace.js';
import {createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';
import {prepareLibraryCopy} from '../../shared/classes-data/library-model.js';

const message = 'RED-GREEN: createLibraryWorkspace exposes addCopy for independent Library copies';

test('Independent Library copy queues and syncs without holding the destination editor lock', async () => {
  const storage = createMemoryClassStorage();
  const commits = [];
  const ws = createLibraryWorkspace({
    accountId: 'teacher-rg',
    type: 'lesson',
    storage,
    canWrite: () => false,
    canAddCopy: () => true,
    authorize: async () => true,
    online: () => true,
    encode: async entry => new TextEncoder().encode(JSON.stringify(entry)),
    decode: async bytes => JSON.parse(new TextDecoder().decode(bytes)),
    transport: {
      commit: async box => {
        commits.push(box);
        return {entry_id: box.id, save_id: box.save_id, library_type: 'lesson', revision: 1, library_revision: 1};
      },
      manifest: async () => ({library_revision: 1, entries: []}),
      read: async () => null
    }
  });
  try {
    assert.equal(typeof ws.addCopy, 'function', message);
    const entry = prepareLibraryCopy({id: 'l-rg', title: 'RG Lesson', type: 'lesson', comments: []}, 'lesson');
    const result = await ws.addCopy(entry);
    assert.equal(result.status, 'saved', message);
    assert.equal(commits.length, 1, message);
    assert.equal(commits[0].addCopy, true, message);
  } finally {
    ws.close();
  }
});
