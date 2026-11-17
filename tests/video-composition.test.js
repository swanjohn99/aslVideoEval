import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {videoComposition, compositionPlan, fitFeedbackRow, formatExportTime, drawFeedbackAt, wrapCaption, MIN_CAPTION_SECONDS, FRAME_RATE} from '../web/video-composition.js';

const assets = new Map([
  ['student', {duration: 60, width: 1920, height: 1080}],
  ['teacher', {duration: 3, width: 640, height: 480}],
]);
const row = (start, end, note = '', clips = []) => ({id: String(start) + ':' + String(end) + ':' + note, start, end, note, clips, private_note: 'PRIVATE'});
const submission = feedback => ({id: 'review', asset_id: 'student', feedback});
const clip = {asset_id: 'teacher', library_id: 'saved'};
const planFor = feedback => compositionPlan(videoComposition(submission(feedback), assets, []));

test('media assets preserve trim ranges and pinned subtitles; private notes stay out of downloads', () => {
  const trimmed = new Map(assets);
  trimmed.set('teacher', {duration: 5, trim_start: 1, trim_end: 3, width: 640, height: 480});
  const file = new Blob(['clip']);
  const item = submission([row(8, 8, '', [{...clip, subtitle: 'Pinned historical subtitle'}])]);
  const snapshot = videoComposition(item, trimmed, [{id: 'saved', description: 'New subtitle'}], id => id === 'teacher' ? {file} : {url: '/student'});
  assert.equal(snapshot.feedback[0].clips[0].media.duration, 2);
  assert.equal(snapshot.feedback[0].clips[0].media.trimStart, 1);
  assert.equal(snapshot.feedback[0].clips[0].subtitle, 'Pinned historical subtitle');
  assert.equal(snapshot.feedback[0].clips[0].media.file, file);
  assert.ok(!JSON.stringify(snapshot).includes('PRIVATE'));
  assert.ok(!JSON.stringify(snapshot).includes('buffer_seconds'));
});

test('all of the original footage survives; feedback adds time instead of trimming or replaying context', () => {
  const plan = planFor([row(30, 30, 'Later'), row(8, 10, '', [clip]), row(9, 11, 'Nearby'), row(20, 20)]);
  const source = plan.sections.filter(part => part.kind === 'source');
  assert.deepEqual(source.map(part => [part.sourceStart, part.frames / FRAME_RATE]), [
    [0, 8], [8, 1], [9, 21], [30, 30]
  ]);
  assert.equal(source.reduce((sum, part) => sum + part.frames, 0), 60 * FRAME_RATE);
  assert.deepEqual(plan.chapters.map(chapter => chapter.time), [8, 12, 35]);
  assert.equal(plan.duration, 67);
  assert.equal(plan.frames, 67 * FRAME_RATE);
});

test('feedback videos are shown beside a frozen original frame with subtitles for at least two seconds', () => {
  const short = new Map(assets);
  short.set('teacher', {duration: .6, width: 640, height: 480});
  const plan = compositionPlan(videoComposition(submission([row(8, 8, 'Helpful text', [clip])]), short, []));
  const insert = plan.sections.find(part => part.kind === 'feedback');
  assert.equal(MIN_CAPTION_SECONDS, 2);
  assert.equal(insert.sourceTime, 8);
  assert.equal(insert.frames, 2 * FRAME_RATE);
  assert.equal(insert.caption, 'Helpful text');
  assert.deepEqual([insert.sw, insert.sh, insert.tw, insert.th], [854, 480, 640, 480]);
  assert.deepEqual([plan.width, plan.height], [1280, 720]);
  const layout = fitFeedbackRow(insert, plan.width, plan.height);
  assert.ok(layout.student.x >= 0 && layout.student.y >= 0);
  assert.ok(layout.teacher.x + layout.teacher.width <= plan.width + .001);
  assert.ok(layout.teacher.y + layout.teacher.height <= plan.height + .001);
  assert.ok(Math.abs(layout.student.width / layout.student.height - insert.sw / insert.sh) < 1e-10);
  assert.ok(Math.abs(layout.teacher.width / layout.teacher.height - insert.tw / insert.th) < 1e-10);
  assert.equal(plan.duration, 62);
});

test('text-only feedback inserts a readable hold without losing subsequent original footage', () => {
  const plan = planFor([row(10, 10, 'Note'), row(59, 59, 'Last')]);
  assert.deepEqual(plan.sections.filter(part => part.kind === 'feedback').map(part => [part.sourceTime, part.frames]), [
    [10, 60], [59, 60]
  ]);
  assert.equal(plan.duration, 64);
  assert.deepEqual(plan.chapters.map(chapter => chapter.time), [10, 61]);
});

test('nearby and identical feedback positions produce stable, ordered exported timestamps', () => {
  const plan = planFor([row(8, 8, 'First'), row(8, 8, 'Second'), row(9, 9, 'Third')]);
  assert.deepEqual(plan.chapters.map(chapter => chapter.time), [8, 10, 13]);
  assert.equal(plan.duration, 66);
  assert.equal(plan.sections.filter(part => part.kind === 'source').reduce((sum, part) => sum + part.frames, 0), 1800);
});

test('feedback at the beginning or end includes all original frames', () => {
  const plan = planFor([row(-1, -1, 'Before'), row(999, 999, 'After')]);
  assert.deepEqual(plan.chapters.map(chapter => chapter.time), [0, 62]);
  assert.equal(plan.duration, 64);
  assert.equal(plan.sections.filter(part => part.kind === 'source').reduce((sum, part) => sum + part.frames, 0), 1800);
});

test('a final correction follows all source frames and gets an exported chapter marker', () => {
  const item = {...submission([row(10, 10, 'Point')]), correction: {...clip, note: 'Final caption'}};
  const plan = compositionPlan(videoComposition(item, assets, []));
  assert.equal(plan.duration, 65);
  assert.deepEqual(plan.chapters.map(chapter => [chapter.time, chapter.label]), [
    [10, 'Feedback 1'], [62, 'Final correction']
  ]);
  assert.equal(plan.tailFrames, 90);
});

test('a review with no feedback preserves the full video and has no index overlay', () => {
  const plan = planFor([]);
  assert.equal(plan.duration, 60);
  assert.equal(plan.frames, 1800);
  assert.deepEqual(plan.chapters, []);
  assert.equal(plan.sections.length, 1);
});

test('output timecodes use the expanded video clock, including fractional seconds and hours', () => {
  assert.equal(formatExportTime(0), '0:00');
  assert.equal(formatExportTime(8.533), '0:08.5');
  assert.equal(formatExportTime(93), '1:33');
  assert.equal(formatExportTime(3661.2), '1:01:01.2');
});

test('Feedback at is burned in as outlined text without reserving a panel or canvas space', () => {
  const labels = [], outlines = [];
  const context = {
    save() {}, restore() {},
    fillRect() {throw new Error('An opaque index panel must not be drawn');},
    fillText(value, x, y) {labels.push({value, x, y});},
    strokeText(value, x, y) {outlines.push({value, x, y});}
  };
  const chapters = [{id: 'a', time: 8}, {id: 'b', time: 33.5}];
  drawFeedbackAt(context, chapters, 40, 1280, 720);
  assert.ok(labels.some(item => item.value === 'Feedback at'));
  assert.ok(!labels.some(item => /Feedback Act/.test(item.value)));
  assert.ok(labels.some(item => item.value === '01  0:08'));
  assert.ok(labels.some(item => item.value === '02  0:33.5'));
  assert.deepEqual(outlines, labels, 'Every caption is outlined over the picture for contrast');
  assert.ok(labels.every(item => item.x >= 0 && item.y >= 0 && item.y < 720));
  labels.length = 0;
  outlines.length = 0;
  drawFeedbackAt(context, [], 40, 1280, 720);
  assert.deepEqual(labels, []);
  assert.deepEqual(outlines, []);
});

test('source footage keeps its full canvas when teacher video or correction has a different aspect ratio', () => {
  const original = planFor([row(8, 8, 'Note', [clip])]);
  const source = original.sections.find(section => section.kind === 'source');
  assert.deepEqual([source.sw, source.sh], [original.width, original.height]);
  const tail = {...submission([]), correction: {...clip, note: 'Afterward'}};
  const corrected = compositionPlan(videoComposition(tail, assets, []));
  assert.deepEqual([corrected.width, corrected.height], [1280, 720]);
});

test('the cloud download hook renders locally and does not trigger a cloud upload or replace the source', () => {
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  assert.ok(!html.includes('feedback-buffer'));
  assert.ok(!html.includes('Before feedback'));
  assert.ok(!app.includes('buffer_seconds'));
  const start = app.indexOf('if (renderFeedback) {');
  const end = app.indexOf('if (cloudStorage) return storage.videoBlob(item.asset_id);', start);
  assert.ok(start > 0 && end > start);
  const download = app.slice(start, end);
  assert.ok(download.includes('renderExportVideo(composition)'));
  assert.ok(!download.includes('storage.saveExport'));
  assert.ok(!download.includes('storage.publishReview'));
  assert.ok(!download.includes('storage.request('));
});

test('caption wrapping preserves paragraphs and breaks oversized words within the measured width', () => {
  const context = {measureText: text => ({width: [...text].length})};
  assert.deepEqual(wrapCaption(context, 'a longword\nnext line', 5), ['a', 'longw', 'ord', 'next', 'line']);
});
