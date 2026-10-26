import test from 'node:test';
import assert from 'node:assert/strict';
import {searchClips, makeFeedback, feedbackNoteEnd, feedbackTimestamp, studentPreviewTimeline, previewStudentTime, previewOutputTime, keepOneSectionClip, isFinished, canExport, videoInSelectedFolder, visibleInSelectedFolder, isEvaluatedFolder, pathUnderVideo} from '../web/core.js';

const entries = [
  {id: 'a', title: 'Question face', tags: ['question'], description: 'Facial marker demonstration', category: 'Facial marker', used_at: 1},
  {id: 'b', title: 'Example sentence', tags: ['question', 'face'], description: 'Practice example', category: 'General feedback', used_at: 10, favorite: true},
  {id: 'c', title: 'Palm orientation', tags: ['palm'], aliases: ['turn hand'], description: 'Observer side view', category: 'Orientation'},
  {id: 'd', title: 'Question face archived', tags: ['question', 'face'], archived: true},
  {id: 'e', title: '', inbox: true}
];
test('evaluated folders are read-only across platform paths and nested folders', () => {
  for (const folder of ['/Class videos/evaluated', '/Class videos/evaluated/', 'C:\\Class videos\\Evaluated', '//server/videos/evaluated', '/videos/evaluated/section']) {
    assert.equal(isEvaluatedFolder(folder), true, folder);
  }
  for (const folder of ['', undefined, '/Class videos', '/Class videos/not-evaluated', '/evaluated-videos']) {
    assert.equal(isEvaluatedFolder(folder), false, folder);
  }
});
test('multiword queries match across metadata and rank exact title ahead of recent clips', () => {
  assert.deepEqual(searchClips(entries, 'QUESTION, FACE').map(entry => entry.id), ['a', 'b']);
  assert.deepEqual(searchClips(entries, 'turn hand').map(entry => entry.id), ['c']);
  assert.equal(searchClips(entries, 'question palm').length, 0);
});
test('favorites stay separate, all clips include inbox and archive, and tags match any selected tag', () => {
  assert.deepEqual(searchClips(entries, '', 'favorites').map(entry => entry.id), ['b']);
  assert.deepEqual(searchClips(entries, '', 'recent').map(entry => entry.id), ['b', 'a', 'c']);
  assert.deepEqual(searchClips(entries, '', 'all').map(entry => entry.id), ['b', 'a', 'e', 'c', 'd']);
  assert.deepEqual(searchClips(entries, '', 'all', ['palm', 'question']).map(entry => entry.id), ['b', 'a', 'c', 'd']);
  assert.deepEqual(searchClips(entries, '', 'recent', ['Question']).map(entry => entry.id), ['b', 'a']);
  assert.deepEqual(searchClips(entries, '', 'favorites', ['palm']).map(entry => entry.id), []);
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
test('folder matching handles Windows shares and preserves POSIX case', () => {
  const folder = String.raw`\\Server\Class videos\Week 1`;
  assert.equal(videoInSelectedFolder({source_path: String.raw`\\server\class videos\week 1\Student.mp4`}, folder), true);
  assert.equal(videoInSelectedFolder({source_path: '//server/class videos/week 1/Student.mp4'}, folder), true);
  assert.equal(videoInSelectedFolder({source_folder: '//server/class videos/week 1'}, folder), true);
  assert.equal(videoInSelectedFolder({source_path: '//server/class videos/week 10/Student.mp4'}, folder), false);
  assert.equal(videoInSelectedFolder({source_path: '/Classes/Week 1/Student.mp4'}, '/classes/week 1'), false);
  assert.equal(videoInSelectedFolder({source_path: '/classes/week 1/Student.mp4'}, 'classes/week 1'), false);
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
test('missing source videos disappear while cleaned reviews remain available', () => {
  const asset = {source_path: '/class/Student.mp4', source_missing: true};
  assert.equal(visibleInSelectedFolder({}, asset, '/class'), false);
  assert.equal(visibleInSelectedFolder({cleaned_at: 1}, asset, '/class'), true);
  assert.equal(visibleInSelectedFolder({}, {...asset, source_missing: false}, '/class'), true);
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
test('preview timestamps match export minutes, seconds, and ranges', () => {
  assert.equal(feedbackTimestamp(makeFeedback(65.9)), '1:05');
  assert.equal(feedbackTimestamp(makeFeedback(65, 132)), '1:05 – 2:12');
  assert.equal(feedbackTimestamp(makeFeedback(3601)), '60:01');
  assert.equal(feedbackTimestamp(makeFeedback(0)), '0:00');
});

test('student preview starts three seconds before completed feedback and ends with it', () => {
  const note = {...makeFeedback(8), note: 'Practice'};
  const timeline = studentPreviewTimeline([{...makeFeedback(.2)}, note], 20, () => 0);
  assert.equal(timeline.start, 0);
  assert.equal(timeline.end, 5);
  assert.deepEqual(previewStudentTime(timeline, 0, 20), {student: 5, holding: false});
  assert.deepEqual(previewStudentTime(timeline, 4.5, 20), {student: 9.5, holding: false});
  assert.equal(studentPreviewTimeline([makeFeedback(1)], 20, () => 0), null);
});
test('written-only preview uses the marked range or two seconds and stops with the note', () => {
  for (const [start, end] of [[0, 0], [1, 1], [.53, 3.45], [3.45, 3.45], [4, 4]]) {
    const note = {...makeFeedback(start, end), note: 'Practice'};
    const timeline = studentPreviewTimeline([note], 4, () => {throw new Error('No response video should be needed');});
    const sourceStart = Math.max(0, start - 3);
    assert.equal(timeline.start, 0);
    assert.equal(timeline.end, Math.max(end, start + 2) - sourceStart);
    if (start + 2 > 4) assert.deepEqual(previewStudentTime(timeline, timeline.end - .1, 4), {student: 4, holding: true});
  }
});
test('final written feedback follows an earlier response hold in preview', () => {
  const response = {...makeFeedback(.53), clips: [{asset_id: 'earlier'}]};
  const note = {...makeFeedback(3.45), note: 'Practice'};
  const timeline = studentPreviewTimeline([response, note], 4, () => .5);
  assert.equal(timeline.items[1].start, 4.03);
  assert.equal(timeline.end, 6.03);
  assert.deepEqual(previewStudentTime(timeline, 5.8, 4), {student: 4, holding: true});
});
test('student preview pauses the student frame while a long correction finishes', () => {
  const item = {...makeFeedback(2, 4), clips: [{asset_id: 'long'}]};
  const timeline = studentPreviewTimeline([item], 4, () => 3);
  assert.equal(timeline.start, 0);
  assert.equal(timeline.items[0].end, 5);
  assert.equal(timeline.end, 5);
  assert.deepEqual(previewStudentTime(timeline, 4.5, 4), {student: 4, holding: true});
});
test('point feedback at the student end plays the full clip after the final three seconds', () => {
  const item = {...makeFeedback(4), clips: [{asset_id: 'end'}]};
  const timeline = studentPreviewTimeline([item], 4, () => 3);
  assert.equal(timeline.start, 0);
  assert.equal(timeline.items[0].start, 3);
  assert.equal(timeline.items[0].end, 6);
  assert.equal(timeline.end, 6);
  assert.deepEqual(previewStudentTime(timeline, 5.5, 4), {student: 4, holding: true});
});
test('student preview replays nearby context after a response hold', () => {
  const first = {...makeFeedback(.2, .8), clips: [{asset_id: 'long'}]};
  const second = {...makeFeedback(1.6, 2.2), clips: [{asset_id: 'short'}]};
  const timeline = studentPreviewTimeline([first, second], 3, clip => clip.asset_id === 'long' ? 2 : .5);
  assert.deepEqual(previewStudentTime(timeline, 1.5, 3), {student: .8, holding: true});
  assert.ok(Math.abs(previewStudentTime(timeline, 2.5, 3).student - .3) < 1e-6);
  assert.ok(Math.abs(timeline.items[1].start - 3.8) < 1e-6);
  assert.ok(Math.abs(timeline.end - 4.4) < 1e-6);
});

test('final point feedback stops before the remaining student footage', () => {
  const item = {...makeFeedback(8), clips: [{asset_id: 'last'}]};
  const timeline = studentPreviewTimeline([item], 10, () => 5);
  assert.equal(timeline.start, 0);
  assert.equal(timeline.end, 8);
  assert.deepEqual(previewStudentTime(timeline, 7.9, 10), {student: 8, holding: true});
  assert.deepEqual(previewStudentTime(timeline, timeline.end, 10), {student: 8, holding: true});
});

test('preview skips gaps and tail footage in timestamp order like export', () => {
  const early = {...makeFeedback(8), note: 'First'};
  const late = {...makeFeedback(30), note: 'Second'};
  const timeline = studentPreviewTimeline([late, makeFeedback(12), early], 60, () => 0);
  assert.deepEqual(timeline.items.map(row => row.item), [early, late]);
  assert.equal(timeline.end, 10);
  assert.deepEqual(previewStudentTime(timeline, 5, 60), {student: 27, holding: false});
  assert.deepEqual(previewStudentTime(timeline, 10, 60), {student: 32, holding: true});
  assert.equal(previewOutputTime(timeline, 30, 0, late.id), 8);
});

test('overlapping feedback gets full independent responses and repeated context', () => {
  const first = {...makeFeedback(8, 12), clips: [{asset_id: 'long'}]};
  const second = {...makeFeedback(9, 10), clips: [{asset_id: 'short'}]};
  const timeline = studentPreviewTimeline([first, second], 20, clip => clip.asset_id === 'long' ? 6 : .5);
  assert.equal(timeline.items[0].end - timeline.items[0].start, 6);
  assert.equal(timeline.items[1].start, 12);
  assert.equal(timeline.end, 13);
  assert.deepEqual(previewStudentTime(timeline, 8.5, 20), {student: 12, holding: true});
  assert.deepEqual(previewStudentTime(timeline, 9, 20), {student: 6, holding: false});
  assert.equal(previewOutputTime(timeline, 8, 10), 11, 'Native seeks use the current repeated section');
  assert.equal(previewOutputTime(timeline, 8, 10, first.id), 3, 'Feedback selection identifies its own section');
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
