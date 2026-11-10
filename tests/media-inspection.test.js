import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectVideoBlob} from '../web/media-inspection.js';

function fixture({track = {id: 'video'}, inputError} = {}) {
  const disposed = [];
  class Input {
    constructor(options) { this.options = options; }
    async getPrimaryVideoTrack() {
      if (inputError) throw inputError;
      return track;
    }
    dispose() { disposed.push(this); }
  }
  class BlobSource { constructor(blob) { this.blob = blob; } }
  return {disposed, loadModule: async () => ({Input, BlobSource, ALL_FORMATS: ['test']})};
}

test('video inspection returns callback results and disposes its input', async () => {
  const media = fixture();
  const blob = new Blob(['video']);
  const result = await inspectVideoBlob(blob, async ({input, track}) => {
    assert.equal(input.options.source.blob, blob);
    assert.deepEqual(track, {id: 'video'});
    return {duration: 3};
  }, media);
  assert.deepEqual(result, {duration: 3});
  assert.equal(media.disposed.length, 1);
});

test('video inspection disposes its input when loading or validation fails', async t => {
  await t.test('track lookup fails', async () => {
    const media = fixture({inputError: new Error('unreadable')});
    await assert.rejects(inspectVideoBlob(new Blob(), () => {}, media), /unreadable/);
    assert.equal(media.disposed.length, 1);
  });
  await t.test('consumer validation fails', async () => {
    const media = fixture();
    await assert.rejects(inspectVideoBlob(new Blob(), () => { throw new Error('empty'); }, media), /empty/);
    assert.equal(media.disposed.length, 1);
  });
});
