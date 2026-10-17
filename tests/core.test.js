import test from 'node:test';
import assert from 'node:assert/strict';
import {searchClips, makeFeedback, isFinished, videoInSelectedFolder} from '../web/core.js';

const entries = [
  {id: 'a', title: 'Question face', tags: ['question'], description: 'Facial marker demonstration', category: 'Facial marker', used_at: 1},
  {id: 'b', title: 'Example sentence', tags: ['question', 'face'], description: 'Practice example', category: 'General feedback', used_at: 10, favorite: true},
  {id: 'c', title: 'Palm orientation', tags: ['palm'], aliases: ['turn hand'], description: 'Observer side view', category: 'Orientation'},
  {id: 'd', title: 'Question face archived', tags: ['question', 'face'], archived: true},
  {id: 'e', title: '', inbox: true}
];
test('multiword queries match across metadata and rank exact title ahead of recent clips', () => {
  assert.deepEqual(searchClips(entries, 'QUESTION, FACE').map(entry => entry.id), ['a', 'b']);
  assert.deepEqual(searchClips(entries, 'turn hand').map(entry => entry.id), ['c']);
  assert.equal(searchClips(entries, 'question palm').length, 0);
});
test('favorites, inbox and archive remain distinct', () => {
  assert.deepEqual(searchClips(entries, '', 'favorites').map(entry => entry.id), ['b']);
  assert.deepEqual(searchClips(entries, '', 'inbox').map(entry => entry.id), ['e']);
  assert.deepEqual(searchClips(entries, '', 'archived').map(entry => entry.id), ['d']);
  assert.equal(searchClips(entries, '', 'all', 'Orientation')[0].id, 'c');
});
test('signed feedback can complete a review without typing, empty feedback cannot', () => {
  const item = makeFeedback(2, 4); const submission = {feedback: [item]};
  assert.equal(isFinished(submission), false);
  item.clips.push({asset_id: 'saved-recording'});
  assert.equal(isFinished(submission), true);
  assert.equal(item.start, 2); assert.equal(item.end, 4);
});
