import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=path=>readFileSync(new URL('../web/'+path,import.meta.url),'utf8');
test('teacher, library and student entries share the same recorder',()=>{
  const app=source('app.js'),html=source('index.html'),shared=source('student-recorder.js');
  const recorder=source('unified-recorder.js');
  assert.match(app,/openRecorder\('library'\)/);
  assert.match(app,/openRecorder\('section'\)/);
  assert.match(app,/recordStudentSubmission\(\{/);
  assert.doesNotMatch(app,/function startRecording\(|function useRecording\(|storage\.trimAsset\(/);
  assert.doesNotMatch(html,/id="recorder-dialog"/);
  assert.match(shared,/recordCameraVideo as recordStudentSubmission/);
  assert.match(recorder,/createRecordingCountdown/);
  assert.match(recorder,/Do not record audio/);
  assert.match(recorder,/audio:!noAudio\.checked/);
  assert.match(recorder,/continuousRecordingOnly/);
});
