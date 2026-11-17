import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source = async path => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('teacher editor exposes continuous recording for eligible assignments', async () => {
  const html = await source('web/cloud-portal.html');
  const portal = await source('web/cloud-portal.js');
  assert.match(html, /id="assignment-continuous-recording" type="checkbox"/);
  assert.match(html, /Continuous recording only/);
  assert.match(portal, /current\?\.continuous_recording_only/);
  assert.match(portal, /!timedAssignmentEnabled && !\$('text-form'\)\.dataset\.hasQuiz/);
  assert.match(portal, /continuous_recording_only:!timedAssignmentEnabled/);
});

test('student initial recording and Re-Record both receive the restriction', async () => {
  const app = await source('web/app.js');
  assert.match(app, /title: 'Re-Record assignment video',[\s\S]*?continuousRecordingOnly:/);
  assert.match(app, /continuousRecordingOnly: !!context\.assignment\.continuous_recording_only && !timed/);
});

test('shared recorder shows Pause disabled and rejects pause clicks when restricted', async () => {
  const recorder = await source('web/student-recorder.js');
  assert.match(recorder, /continuousRecordingOnly \? 'Pause disabled'/);
  assert.match(recorder, /pause\.disabled = continuousRecordingOnly \|\| !active/);
  assert.match(recorder, /if \(continuousRecordingOnly\) return;/);
});

test('assignment setting is persisted with server-side timed and quiz exclusion', async () => {
  const lms = await source('cloudflare/lms.js');
  const migration = await source('migrations-personal/0025_continuous_recording.sql');
  assert.match(migration, /ALTER TABLE assignments ADD COLUMN continuous_recording_only/);
  assert.match(lms, /extraTime === null && !hasQuiz && body\.continuous_recording_only === true/);
  assert.match(lms, /UPDATE assignments SET title=\?,instructions=\?,extra_time_seconds=\?,max_attempts=\?,continuous_recording_only=\?/);
});
