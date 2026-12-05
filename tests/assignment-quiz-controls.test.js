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

test('shared authoring mode and scheduling disclosure retain the main editor', async () => {
  const html = await readFile(new URL('../web/cloud-portal.html', import.meta.url), 'utf8');
  const script = await readFile(new URL('../web/cloud-portal.js', import.meta.url), 'utf8');
  const controls = await readFile(new URL('../web/assignment-draft-controls.js', import.meta.url), 'utf8');
  assert.ok(controls.includes("['submission','Submission'],['quiz','Quiz']"));
  for(const label of ['Video response only','Written response only','Video and written response','Time-limited video recording','Continuous video recording','Enable additional written response'])assert.ok(controls.includes(label),label);
  assert.ok(script.includes('typeHost:assignmentTypeHost'));
  assert.ok(script.includes('assignmentDraftControls.validate()'));
  assert.ok(html.includes('<details id="assignment-schedule-disclosure"'));
  assert.ok(script.includes("disclosure.open=false"));
  assert.ok(script.includes("$('assignment-schedule-disclosure').open=true"));
  assert.ok(script.includes('assignmentEmbeddedSchedule.saveForParent()'));
  assert.ok(script.includes('mountEmbeddedSchedule'));
});
