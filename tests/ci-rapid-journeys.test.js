import test from 'node:test';
import assert from 'node:assert/strict';
import {outcome} from '../scripts/ci-rapid-proof.mjs';
import {quizJourney} from './fixtures/ci-rapid/quiz.mjs';

const original={type:'video',questions:[]};
const question={id:'fixture-one',prompt:'Choose an answer'};
test('[652-quiz-cancel] cancellation preserves the saved assignment',t=>{
  const ui=quizJourney();
  ui.requestSwitch();
  outcome(t,ui.inspect().view,'confirm','switch opens confirmation');
  ui.cancel();
  outcome(t,ui.inspect().view,'assignment','cancellation returns to assignment');
  outcome(t,ui.read(),original,'no persisted changes');
});

function confirmJourney(t, ui) {
  ui.requestSwitch();
  outcome(t,ui.inspect().view,'confirm','switch opens confirmation');
  ui.confirm();
  outcome(t,ui.inspect().type,'quiz','confirmation changes the draft type');
  outcome(t,ui.inspect().toolbar,'quiz-controls','quiz toolbar is active');
  outcome(t,ui.inspect().panel,'shared-questions','shared Questions panel opens');
  ui.addQuestion(question);
  ui.save();
  ui.reopen();
  outcome(t,ui.inspect().questions,[question],'saved question survives reopening');
}

test('[652-quiz-confirm] switches mode and persists a question',t=>{
  confirmJourney(t,quizJourney({noOp:process.env.CI_RAPID_NEGATIVE==='noop'}));
});

test('[652-quiz-deny] ineligible assignment explains the block',t=>{
  const ui=quizJourney({eligible:false});
  ui.requestSwitch();
  outcome(t,ui.inspect().explanation,'Submitted responses prevent switching','preservation reason is visible');
  outcome(t,ui.inspect().view,'assignment','no confirmation is available');
  outcome(t,ui.read(),original,'existing record preserved');
});

test('[652-quiz-atomic] a rejected save leaves the original record intact',t=>{
  const ui=quizJourney({rejectSave:true,partialSave:process.env.CI_RAPID_NEGATIVE==='partial'});
  ui.requestSwitch();
  ui.confirm();
  ui.addQuestion(question);
  try {
    ui.save();
  } catch(error) {
    assert.match(error.message,/Save failed/);
    outcome(t,ui.read(),original,'failed save preserves the full record');
    return;
  }
  assert.fail('Expected a rejected save');
});
