import test from 'node:test';
import assert from 'node:assert/strict';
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
