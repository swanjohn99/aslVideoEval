import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nextUnansweredQuestion, clampQuizSeek} from '../web/quiz-core.js';

test('quiz requires earliest unanswered question, including same-timestamp questions', () => {
  const questions = [
    {id:'a', at_seconds:10},{id:'b',at_seconds:10},{id:'c',at_seconds:28},
  ];
  assert.equal(nextUnansweredQuestion(questions,new Set())?.id,'a');
  assert.equal(nextUnansweredQuestion(questions,new Set(['a']))?.id,'b');
  assert.equal(nextUnansweredQuestion(questions,new Set(['a','b']))?.id,'c');
  assert.equal(nextUnansweredQuestion(questions,new Set(['a','b','c'])),null);
});
test('seeking cannot jump over an unanswered checkpoint', () => {
  const next = {id:'a',at_seconds:12.5};
  assert.equal(clampQuizSeek(100,next,120),12.5);
  assert.equal(clampQuizSeek(4,next,120),4);
  assert.equal(clampQuizSeek(-5,next,120),0);
  assert.equal(clampQuizSeek(90,null,120),90);
  assert.equal(clampQuizSeek(999,null,120),120);
  assert.equal(clampQuizSeek(100,{at_seconds:0},120),0);
});
