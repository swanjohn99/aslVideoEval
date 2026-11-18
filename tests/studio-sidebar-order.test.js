import test from 'node:test';
import assert from 'node:assert/strict';
import {sortTeacherSidebarEntries} from '../web/studio-sidebar-order.js';

const video = (id, assignment_id, activity_at) => ({id, assignment_id, activity_at});
const quiz = (id, quiz_latest_activity_at = 0) => ({id, quiz_question_count: 2, quiz_latest_activity_at});
const order = options => sortTeacherSidebarEntries(options).map(entry => entry.type + ':' + entry.item.id);

test('quiz and video assignment groups share latest-activity order', () => {
  assert.deepEqual(order({
    submissions: [video('old', 'videoA', 10), video('new', 'videoA', 40), video('other', 'videoB', 30)],
    quizAssignments: [quiz('quizA', 50), quiz('quizB', 20)],
  }), ['quiz:quizA', 'submission:new', 'submission:old', 'submission:other', 'quiz:quizB']);
});

test('breadcrumb selection promotes quiz and video assignments without splitting groups', () => {
  const options = {
    submissions: [video('one', 'videoA', 100), video('two', 'videoA', 80), video('three', 'videoB', 60)],
    quizAssignments: [quiz('quizA', 10)],
  };
  assert.deepEqual(order({...options, activeAssignmentId: 'quizA'}),
    ['quiz:quizA', 'submission:one', 'submission:two', 'submission:three']);
  assert.deepEqual(order({...options, activeAssignmentId: 'videoB'}),
    ['submission:three', 'submission:one', 'submission:two', 'quiz:quizA']);
});

test('unanswered quizzes have deterministic assignment-label fallback order', () => {
  assert.deepEqual(order({
    quizAssignments: [quiz('quizZ'), quiz('quizA')],
    submissions: [video('pending', 'videoB', 0)],
    assignmentLabel: id => ({quizZ: 'Zulu Quiz', quizA: 'Alpha Quiz', videoB: 'Bravo Video'})[id],
  }), ['quiz:quizA', 'submission:pending', 'quiz:quizZ']);
});

test('quiz entry and legacy submission of one assignment are kept together', () => {
  assert.deepEqual(order({
    submissions: [video('submitted', 'quizA', 30), video('separate', 'videoB', 20)],
    quizAssignments: [quiz('quizA', 40)],
  }), ['quiz:quizA', 'submission:submitted', 'submission:separate']);
});

test('not-submitted entries and non-quiz assignments stay in the same ordering model', () => {
  const entries = sortTeacherSidebarEntries({
    submissions: [{id: 'missing', assignment_id: 'videoA', notSubmitted: true}, video('uploaded', 'videoA', 20)],
    quizAssignments: [quiz('quizB', 15), {id: 'notAQuiz', quiz_question_count: 0}],
  });
  assert.deepEqual(entries.map(entry => entry.type + ':' + entry.item.id),
    ['submission:uploaded', 'missing:missing', 'quiz:quizB']);
});
