import test from 'node:test';
import assert from 'node:assert/strict';
import {enqueueAssignmentMedia} from '../web/assignment-media-save.js';

test('assignment Save waits for IndexedDB acceptance, never for R2 completion', async () => {
  let reachedR2 = false;
  const transfer = new Promise(() => {}); // Would hang if Save accidentally awaited upload completion.
  const calls = [];
  const storage = {
    async waitForMediaQueue() {calls.push('queue-ready');},
    mediaSession: {
      queueAvailable: true,
      async enqueue(blob, destination) {
        calls.push('durably-enqueued');
        assert.equal(blob.size, 3);
        assert.equal(destination.assignment_id, 'assignment-1');
        return {pending:true, job_id:'job-1'};
      },
      awaitSynced() {reachedR2 = true; return transfer;},
    },
    queueThumbnailsForJob(id, blob) {calls.push('thumbnail-scheduled'); assert.equal(id, 'job-1'); assert.equal(blob.size, 3);}
  };
  const receipt = await enqueueAssignmentMedia(storage, new Blob(['hey']), {kind:'assignment', assignment_id:'assignment-1'});
  assert.deepEqual(receipt, {pending:true, job_id:'job-1'});
  assert.deepEqual(calls, ['queue-ready','durably-enqueued','thumbnail-scheduled']);
  assert.equal(reachedR2, false);
});

test('Save rejects unavailable durable storage instead of falling back to synchronous R2', async () => {
  const storage = {
    async waitForMediaQueue() {},
    mediaSession: {queueAvailable:false, enqueue() {throw new Error('must not enqueue');}},
  };
  await assert.rejects(enqueueAssignmentMedia(storage,new Blob(['hey']),{kind:'assignment'}),
    /Durable local video storage is unavailable/);
});

test('Save surfaces local queue write failure', async () => {
  const storage = {
    async waitForMediaQueue() {},
    mediaSession: {queueAvailable:true, async enqueue() {throw new Error('IndexedDB quota exceeded');}},
  };
  await assert.rejects(enqueueAssignmentMedia(storage,new Blob(['hey']),{kind:'assignment'}),
    /IndexedDB quota exceeded/);
});
