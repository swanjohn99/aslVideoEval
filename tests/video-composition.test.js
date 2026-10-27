import test from 'node:test';
import assert from 'node:assert/strict';
import {videoComposition, compositionPlan, wrapCaption} from '../web/video-composition.js';

const assets = new Map([
  ['student', {duration: 60, width: 1920, height: 1080}],
  ['teacher', {duration: 3, width: 640, height: 480}],
]);
const row = (start, end, note = '', clips = []) => ({id: String(start), start, end, note, clips, private_note: 'PRIVATE'});
const submission = feedback => ({id: 'review', asset_id: 'student', feedback});
const clip = {asset_id: 'teacher', library_id: 'saved'};
test('local file media and pinned subtitles retain non-destructive trim ranges', () => {
  const trimmed = new Map(assets);
  trimmed.set('teacher', {duration: 5, trim_start: 1, trim_end: 3, width: 640, height: 480});
  const file = new Blob(['clip']);
  const item = submission([row(8, 8, '', [{...clip, subtitle: 'Pinned historical subtitle'}])]);
  const snapshot = videoComposition(item, trimmed, [{id: 'saved', description: 'New subtitle'}], id => id === 'teacher' ? {file} : {url: '/student'});
  assert.equal(snapshot.feedback[0].clips[0].media.duration, 2);
  assert.equal(snapshot.feedback[0].clips[0].media.trimStart, 1);
  assert.equal(snapshot.feedback[0].clips[0].subtitle, 'Pinned historical subtitle');
  assert.equal(snapshot.feedback[0].clips[0].media.file, file);
});
test('composition repeats context, preserves full overlapping responses, skips drafts and holds at source end', () => {
  const composition = videoComposition(submission([row(30, 30, 'Later'), row(8, 10, '', [clip]), row(9, 11, 'Nearby'), row(60, 60, 'Last'), row(20, 20)]), assets, []);
  const plan = compositionPlan(composition);
  assert.deepEqual(plan.sections.map(section => [section.sourceStart, section.sourceEnd, section.sectionStart, section.start, section.end]), [
    [5, 10, 0, 3, 6], [6, 11, 6, 9, 11], [27, 32, 11, 14, 16], [57, 60, 16, 19, 21],
  ]);
  assert.equal(plan.frames, 630);
  assert.equal(plan.sections[0].timestamp, '0:08 – 0:10');
});
test('export snapshots include visible captions and exclude private notes', () => {
  const item = submission([row(8, 10, 'Written note', [clip])]);
  const snapshot = videoComposition(item, assets, [{id: 'saved', description: 'Clip subtitle'}]);
  assert.equal(compositionPlan(snapshot).sections[0].caption, 'Clip subtitle');
  assert.ok(!JSON.stringify(snapshot).includes('PRIVATE'));
  const key = JSON.stringify(snapshot);
  item.feedback[0].private_note = 'Changed private note';
  assert.equal(JSON.stringify(videoComposition(item, assets, [{id: 'saved', description: 'Clip subtitle'}])), key);
  assert.notEqual(JSON.stringify(videoComposition(item, assets, [{id: 'saved', description: 'Edited caption'}])), key);
});
test('teacher remains native while a larger student matches its height; written-only footage is capped at 720p', () => {
  const plan = compositionPlan(videoComposition(submission([row(8, 10, '', [clip]), row(30, 30, 'Note')]), assets, []));
  assert.deepEqual([plan.sections[0].sw, plan.sections[0].sh, plan.sections[0].tw, plan.sections[0].th], [854, 480, 640, 480]);
  assert.deepEqual([plan.sections[1].sw, plan.sections[1].sh], [1280, 720]);
  assert.deepEqual([plan.width, plan.height], [1494, 720]);
});
test('an untimed correction can stand alone or follow timestamped feedback', () => {
  const item = {...submission([]), correction: {...clip, note: 'Final caption'}};
  const snapshot = videoComposition(item, assets, []);
  assert.equal(compositionPlan(snapshot).duration, 3);
  assert.equal(snapshot.correction.subtitle, 'Final caption');
  item.feedback.push(row(10, 10, 'Point'));
  assert.equal(compositionPlan(videoComposition(item, assets, [])).duration, 8);
});
test('fractional feedback markers seek to the first encoded response frame', () => {
  const plan = compositionPlan(videoComposition(submission([row(.53, .53, '', [clip])]), assets, []));
  const section = plan.sections[0];
  assert.equal(section.start, 16 / 30);
  assert.equal(section.frames, 106);
  assert.equal(Math.round((section.end - section.start) * 30), 90, 'All three seconds of the response are retained');
});
test('caption wrapping preserves paragraphs and breaks oversized words within the measured width', () => {
  const context = {measureText: text => ({width: [...text].length})};
  assert.deepEqual(wrapCaption(context, 'a longword\nnext line', 5), ['a', 'longw', 'ord', 'next', 'line']);
});
