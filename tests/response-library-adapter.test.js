import test from 'node:test';
import assert from 'node:assert/strict';
import {exportBranchToLibrary} from '../shared/classes-data/library-model.js';
import {responsePlacementContent} from '../shared/classes-data/studio-records.js';
import {createLibraryMediaResolver} from '../web/classes-data/library-pending-media.js';
import {createLibraryTransport} from '../web/classes-data/library-workspace.js';

test('Feedback Library reuse preserves source identity, formatted text and asset references', () => {
  const rich = [{type: 'p', children: [{type: 'strong', children: [{type: 'text', text: 'Edited'}]}]}];
  const entry = exportBranchToLibrary({title: 'Reusable', description: rich, asset_id: 'asset1'}, 'response', {id: 'legacy'});
  const placement = responsePlacementContent(entry, 'timed-note');
  assert.equal(entry.id, 'legacy');
  assert.equal(entry.library_type, 'response');
  assert.deepEqual(placement.richText, rich);
  assert.deepEqual(placement.videos, [{instanceId: 'clip-timed-note', assetId: 'asset1'}]);
  placement.richText[0].children.length = 0;
  assert.deepEqual(entry.description, rich);

  const textOnly = exportBranchToLibrary({title: 'Text only', description: rich}, 'response', {id: 'text'});
  assert.deepEqual(responsePlacementContent(textOnly, 'text-placement').videos, []);
});

test('a pending response reuses its original upload job and becomes a saved asset after completion', async () => {
  const waits = [];
  const job = {id: 'original-job', mediaId: 'one', status: 'queued'};
  const storage = {
    user: {id: 'teacher'},
    mediaSession: {
      store: {listJobs: async owner => {
        assert.equal(owner, 'teacher');
        return [job];
      }},
      awaitSynced: async jobId => {
        waits.push(jobId);
        return {asset_id: 'synced-asset'};
      }
    }
  };
  const entry = {id: 'pending', asset_id: 'local:one'};
  const resolve = createLibraryMediaResolver({storage});
  const pending = await resolve(entry);
  assert.equal(pending.ready, false);
  assert.deepEqual(pending.entry, entry);
  assert.deepEqual(waits, []);
  const accepted = await resolve(entry, {wait: true});
  assert.equal(accepted.ready, true);
  assert.deepEqual(accepted.entry, {id: 'pending', asset_id: 'synced-asset'});
  assert.deepEqual(waits, [job.id]);
});

test('Feedback Library writes and deletes use the current entry revision without sending Studio session state', async () => {
  const studio = {assignment_id: 'a', submission_id: 's'};
  const requests = [];
  const library = createLibraryTransport({accountId: 'teacher', fetchImpl: async (path, options) => {
    requests.push({path, options});
    return Response.json({library_revision: requests.length + 3});
  }});
  const entry = {id: 'existing', type: 'response', revision: 3, save_id: 'update', bytes: new Uint8Array([1])};
  await library.commit({...entry, session: studio});
  await library.commit({...entry, revision: 4, save_id: 'remove', deleted: true, session: studio});
  assert.deepEqual(requests.map(({path, options}) => [path, options.method, options.headers['X-Base-Revision']]), [
    ['/api/classes-data/teacher/library/existing', 'PUT', '3'],
    ['/api/classes-data/teacher/library/existing', 'DELETE', '4']
  ]);
  assert.equal(requests[0].options.body, entry.bytes);
  assert.equal(requests[1].options.body, undefined);
  assert.deepEqual(studio, {assignment_id: 'a', submission_id: 's'});
});
