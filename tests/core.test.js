import test from 'node:test';
import assert from 'node:assert/strict';
import {searchClips, makeFeedback, feedbackNoteEnd, keepOneSectionClip, isFinished, canExport, videoInSelectedFolder, visibleInSelectedFolder, pathUnderVideo} from '../web/core.js';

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
test('only a video directly inside the selected folder is included', () => {
  const folder = 'C:\\Classes\\Week 1';
  const other = 'C:\\Classes\\Week 10';
  assert.equal(videoInSelectedFolder({source_path: folder + '\\Student.mp4'}, folder), true);
  assert.equal(videoInSelectedFolder({source_path: 'c:\\classes\\week 1\\Student.mp4'}, folder), true);
  assert.equal(videoInSelectedFolder({source_path: folder + '\\nested\\Other.mp4'}, folder), false);
  assert.equal(videoInSelectedFolder({source_path: other + '\\Student.mp4'}, folder), false);
  assert.equal(videoInSelectedFolder({source_folder: folder}, folder), true);
  assert.equal(videoInSelectedFolder({source_folder: other}, folder), false);
  assert.equal(videoInSelectedFolder({source_path: '/classes/week 1/Student.mp4'}, '/classes/week 1'), true);
  assert.equal(videoInSelectedFolder({source_path: '/classes/week 1 extra/Student.mp4'}, '/classes/week 1'), false);
  assert.equal(videoInSelectedFolder({}, ''), true);
  assert.equal(videoInSelectedFolder({source_path: folder + '\\Student.mp4'}, ''), false);
  assert.equal(videoInSelectedFolder({}, folder), false);
});
test('a selected folder hides demo videos stored outside it', () => {
  const folder = 'C:\\Classes\\Week 1';
  const inside = {source_path: folder + '\\Student.mp4'};
  const demo = {demo: true};
  assert.equal(visibleInSelectedFolder(demo, {}, folder, true), false);
  assert.equal(visibleInSelectedFolder({}, inside, folder, true), true);
  assert.equal(visibleInSelectedFolder({}, {source_path: 'C:\\Classes\\Week 10\\Other.mp4'}, folder, true), false);
  assert.equal(visibleInSelectedFolder(demo, {}, '', true), true);
  assert.equal(visibleInSelectedFolder({}, inside, '', true), true);
  assert.equal(visibleInSelectedFolder({}, inside, '', false), false);
});
test('header path keeps only the hierarchy under the video folder', () => {
  assert.equal(pathUnderVideo('C:\\Users\\borai\\Downloads\\LMS\\video\\learn.vccs.edu'), 'learn.vccs.edu');
  assert.equal(pathUnderVideo('C:\\Users\\borai\\Downloads\\LMS\\video\\learn.vccs.edu\\ASL\\unit\\clip.mp4'), 'learn.vccs.edu / ASL / unit');
  assert.equal(pathUnderVideo('/home/me/LMS/video/learn.vccs.edu/a.mp4'), 'learn.vccs.edu');
  assert.equal(pathUnderVideo('C:\\Users\\borai\\Downloads\\LMS\\video\\clip.mp4'), 'clip.mp4');
  assert.equal(pathUnderVideo('C:\\Users\\borai\\Downloads\\LMS\\Video\\learn.vccs.edu'), 'learn.vccs.edu');
  assert.equal(pathUnderVideo('C:\\no\\match\\file.mp4'), '');
  assert.equal(pathUnderVideo(''), '');
});
test('feedback text stays up for at least two seconds', () => {
  assert.equal(feedbackNoteEnd(1, 1.4), 3);
  assert.equal(feedbackNoteEnd(1, 1), 3);
  assert.equal(feedbackNoteEnd(1, 3), 3);
  assert.equal(feedbackNoteEnd(1, 5), 5);
  assert.equal(feedbackNoteEnd(1, 1.2, 8), 8);
  assert.equal(feedbackNoteEnd(1, 1.2, 1.5), 3);
});
test('a feedback section keeps only its latest clip', () => {
  const item = makeFeedback(1, 2);
  item.clips.push({asset_id: 'first'}, {asset_id: 'latest'});
  assert.equal(keepOneSectionClip({submissions: [{feedback: [item]}]}), true);
  assert.deepEqual(item.clips, [{asset_id: 'latest'}]);
  assert.equal(keepOneSectionClip({submissions: [{feedback: [item]}]}), false);
});
test('signed feedback can complete a review without typing, empty feedback cannot', () => {
  const item = makeFeedback(2, 4); const submission = {feedback: [item]};
  assert.equal(isFinished(submission), false);
  item.clips.push({asset_id: 'saved-recording'});
  assert.equal(isFinished(submission), true);
  assert.equal(item.start, 2); assert.equal(item.end, 4);
});
test('export needs a note, clip, or untimed correction', () => {
  assert.equal(canExport(null), false);
  assert.equal(canExport({feedback: []}), false);
  assert.equal(canExport({feedback: [makeFeedback(0)]}), false);
  const noted = makeFeedback(0);
  noted.note = '  hello';
  assert.equal(canExport({feedback: [noted]}), true);
  const signed = makeFeedback(0);
  signed.clips.push({asset_id: 'clip'});
  assert.equal(canExport({feedback: [signed]}), true);
  assert.equal(canExport({feedback: [], correction: {asset_id: 'whole'}}), true);
});
