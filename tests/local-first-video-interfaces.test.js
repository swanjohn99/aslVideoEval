import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source = path => readFileSync(new URL('../' + path,import.meta.url),'utf8');

test('ordinary record interfaces use the shared generic recorder',()=>{
  const files=['web/app.js','web/lesson-content-editor.js','web/unit-discussion.js'];
  const portal=source('web/cloud-portal.js');
  const unit=source('web/unit-lesson-editor.js');
  assert.match(portal,/createLessonContentEditor\(/,
    'assignment authoring reuses the shared lesson content editor and recorder');
  assert.match(unit,/createLessonContentEditor\(/,
    'unit authoring reuses the same shared lesson content editor and recorder');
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
  const portal=source('web/cloud-portal.js');
  const discussion=source('web/unit-discussion.js');
  const quiz=source('web/quiz-editor.js');
  assert.match(app,/saveVideo\(file, \{kind: 'assignment_inbox'/);
  assert.match(app,/saveVideo\(file, \{kind:'reference'/);
  assert.match(app,/lifecycle\.stageFeedback\(file\)/);
  assert.match(portal,/videoStorage\.saveVideo\(file,\{/);
  // Existing assignments reserve their own logical video destination at OK/Save;
  // brand-new assignments continue to stage privately until an ID exists.
  assert.match(portal,/kind:'reference'/);
  assert.match(portal,/\/api\/media\/attachments/);
  assert.match(discussion,/saveVideo\(file, uploadDetails\)/);
  assert.match(discussion,/kind: 'reference'/);
  assert.match(discussion,/kind: 'unit_comment'/);
  assert.match(discussion,/saveCommentFile\(file, id, \{autoPublish: true\}\)/);
  assert.doesNotMatch(discussion,/saveVideo\(file, \{kind: 'unit_feedback'/,
    'timestamped discussion videos do not use archived unit_feedback destination');
  assert.match(quiz,/saveVideo\(file,\{kind:'assignment'/);
  for (const value of [app,portal,discussion,quiz]) assert.doesNotMatch(value,/\.uploadVideo\(file/);
});

test('safely queued uploads have no progress, manual retry, or close-warning UI',()=>{
  const app=source('web/app.js'),portal=source('web/cloud-portal.js');
  const lms=source('web/lms.js'),html=source('web/index.html');
  assert.doesNotMatch(html,/media-sync-slot/);
  assert.doesNotMatch(portal,/Retry upload|Video uploading in background|Video queued on this device/);
  assert.match(lms,/!cloudStorage && entry\.type === 'pending'/);
  assert.doesNotMatch(app,/button\('Retry upload'/);
});
