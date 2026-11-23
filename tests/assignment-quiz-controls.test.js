import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {canCreateAssignmentQuiz} from '../web/assignment-quiz-controls.js';

const enabled = overrides => canCreateAssignmentQuiz({
  isAssignment:true,isTimed:false,savedAssetId:'',candidateFile:null,candidateValidated:false,...overrides,
});

test('quiz button stays disabled without a completed or uploaded video', () => {
  assert.equal(enabled({}),false);
  assert.equal(enabled({candidateFile:{name:'file.mp4'},candidateValidated:false}),false);
  assert.equal(enabled({candidateFile:{name:'file.mp4'},candidateValidated:true}),true);
  assert.equal(enabled({savedAssetId:'asset-123'}),true);
});
test('unverified replacement cannot use saved-video readiness', () => {
  assert.equal(enabled({savedAssetId:'saved',candidateFile:{name:'bad.mp4'},candidateValidated:false}),false);
  assert.equal(enabled({savedAssetId:'saved',candidateFile:{name:'good.mp4'},candidateValidated:true}),true);
});
test('quizzes are unavailable for units and timed assignments', () => {
  assert.equal(enabled({isAssignment:false,savedAssetId:'asset'}),false);
  assert.equal(enabled({isTimed:true,savedAssetId:'asset'}),false);
  assert.equal(enabled({isTimed:true,candidateFile:{},candidateValidated:true}),false);
});

test('Create quiz sits below Record and Upload inside assignment video actions', async () => {
  const html = await readFile(new URL('../web/cloud-portal.html', import.meta.url), 'utf8');
  const block = html.match(/<div id="assignment-video-actions"[\s\S]*?<div id="assignment-evaluation-controls"/)?.[0];
  assert.ok(block, 'assignment video controls exist');
  // The assignment's single-lesson preview is cloned from the Unit editor.
  // Both Record and Upload appear in that shared source before the quiz options.
  const source=html.match(/<section id="unit-lesson-preview"[\\s\\S]*?<\\/section>/)?.[0]||'';
  const record=source.indexOf('id="unit-lesson-record"');
  const upload=source.indexOf('id="unit-lesson-upload"');
  const quiz=block.indexOf('id="create-quiz"');
  assert.ok(record>=0&&upload>record&&quiz>=0,'shared record/upload precede assignment quiz options');
  assert.ok(block.indexOf('id="assignment-lesson-host"') < quiz,
    'the cloned lesson editor sits above quiz controls');
  assert.match(block, /id="create-quiz"[^>]*disabled/);
  assert.equal(html.match(/id="create-quiz"/g).length, 1);
});

test('timed attempt limit sits below the toggle and restores saved settings', async () => {
  const html = await readFile(new URL('../web/cloud-portal.html', import.meta.url), 'utf8');
  const script = await readFile(new URL('../web/cloud-portal.js', import.meta.url), 'utf8');
  const toggle = html.indexOf('id="assignment-timed-toggle"');
  const attemptLabel = html.indexOf('id="assignment-attempts-label"');
  assert.ok(toggle >= 0 && attemptLabel > toggle, 'attempt limit appears below the timed mode toggle');
  assert.match(html, /id="assignment-max-attempts"[^>]*min="1"[^>]*max="100"/);
  assert.match(script, /\$\('assignment-attempts-label'\)\.hidden = !timedAssignmentEnabled/);
  assert.match(script, /\$\('assignment-max-attempts'\)\.value = current\?\.max_attempts \?\? 1/);
  assert.match(script, /toggle\.setAttribute\('aria-expanded', String\(timedAssignmentEnabled\)\)/);
});
