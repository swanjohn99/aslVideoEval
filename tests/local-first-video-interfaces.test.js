import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source = path => readFileSync(new URL('../' + path,import.meta.url),'utf8');

test('ordinary record interfaces use the shared generic recorder',()=>{
  const files=['web/app.js','web/lesson-content-editor.js','web/unit-discussion.js'];
  for (const file of files) {
    const value=source(file);
    assert.match(value,/recordStudentSubmission\(\{/i,`${file} opens the shared recorder`);
    assert.doesNotMatch(value,/new MediaRecorder\(/,`${file} must not create a destination-specific recorder`);
  }
  const recorder=source('web/unified-recorder.js');
  for (const label of ['Record','Stop','Save','Record again','Close'])
    assert.match(recorder,new RegExp(`['"]${label}['"]`));
  assert.doesNotMatch(recorder,/Save to Library|Submit video|titleInput|tagInput|feedbackNote/);
});

test('record and upload entry points save locally without awaiting R2',()=>{
  const app=source('web/app.js');
  const discussion=source('web/unit-discussion.js');
  assert.match(app,/saveVideo\(file, \{kind:'reference'/);
  assert.match(app,/lifecycle\.stageFeedback\(file\)/);
  assert.match(discussion,/saveVideo\(file, uploadDetails\)/);
  assert.match(discussion,/kind: 'reference'/);
  assert.match(discussion,/saveCommentFile\(file, id, \{autoPublish: true\}\)/);
  assert.doesNotMatch(discussion,/saveVideo\(file, \{kind: 'unit_feedback'/,
    'timestamped discussion videos do not use archived unit_feedback destination');
  for (const value of [app,discussion]) assert.doesNotMatch(value,/\.uploadVideo\(file/);
});

test('safely queued uploads have no progress, manual retry, or close-warning UI',()=>{
  const app=source('web/app.js'),html=source('web/index.html');
  assert.doesNotMatch(html,/media-sync-slot/);
  assert.doesNotMatch(app,/button\('Retry upload'/);
});
