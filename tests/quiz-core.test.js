import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nextUnansweredQuestion, clampQuizSeek, extractVideoQuestionCheckpoints} from '../web/quiz-core.js';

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

test('extractVideoQuestionCheckpoints extracts published question comments and tracks student answers', () => {
  const thread = [
    {id:'q2',is_teacher:true,comment_kind:'question',timestamp:25,status:'published',body:'Second?',question:{prompt:'Second?',choices:['X','Y']}},
    {id:'q1',is_teacher:true,comment_kind:'question',timestamp:8,status:'published',body:'First?',question:{prompt:'First?',choices:['A','B']}},
    {id:'q-draft',is_teacher:true,comment_kind:'question',timestamp:4,status:'draft',body:'Draft Q',question:{prompt:'Draft',choices:['1']}},
    {id:'note',is_teacher:true,comment_kind:'text',timestamp:12,status:'published',body:'Regular note'},
    {id:'ans-1',is_teacher:false,author_id:'student-a',parent_comment_id:'q1',timestamp:8,status:'published',body:'A'},
    {id:'ans-other',is_teacher:false,author_id:'student-b',parent_comment_id:'q2',timestamp:25,status:'published',body:'X'}
  ];
  const {questions, answeredIds, answersByQuestionId} = extractVideoQuestionCheckpoints(thread, {
    parentCommentId: null,
    studentId: 'student-a'
  });
  assert.deepEqual(questions.map(q=>q.id), ['q1','q2']);
  assert.equal(answeredIds.has('q1'), true);
  assert.equal(answeredIds.has('q2'), false);
  assert.equal(answersByQuestionId.get('q1'), 'A');
  const next = nextUnansweredQuestion(questions, answeredIds);
  assert.equal(next?.id, 'q2');
  assert.equal(clampQuizSeek(60, next, 120), 25);
});
