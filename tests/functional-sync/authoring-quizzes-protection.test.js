import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRichTextParagraph,
  hasCanonicalQuizQuestions,
  projectAnnotationForStudent,
  validateAnnotation
} from '../../shared/classes-data/studio-records.js';
import {protectedContentChanged} from '../../shared/classes-data/protected-instructions.js';
import {evaluateStudioPolicy} from '../../shared/classes-data/studio-policy.js';
import {defaultAssessment, summarizeAssignmentNotice, validateAssessment} from '../../shared/classes-data/instructional-content.js';

const OWNER = {scope: 'class', classId: 'c-1', itemId: 'a-1'};

function makeQuizQuestion(id, prompt, {timestampMs = 3000, status = 'published', format = 'multiple_choice'} = {}) {
  return validateAnnotation({
    id,
    owner: OWNER,
    authorId: 't-1',
    authorRole: 'teacher',
    purpose: 'quizQuestion',
    videoInstanceId: 'v-1',
    timestampMs,
    content: {richText: createRichTextParagraph(prompt), videos: []},
    question: format === 'written'
      ? {format: 'written'}
      : {format: 'multiple_choice', options: [{id: 'o-1', text: 'Yes'}, {id: 'o-2', text: 'No'}], correctOptionId: 'o-1'},
    status,
    createdAt: 1000,
    updatedAt: 1000
  });
}

test('Canonical quizQuestion annotations strip answer keys for students and trigger participation protection', () => {
  const q1 = makeQuizQuestion('q-1', 'Which sign opens the greeting?');
  const projected = projectAnnotationForStudent(q1);
  assert.equal(projected.purpose, 'quizQuestion');
  assert.equal(projected.question.format, 'multiple_choice');
  assert.equal(projected.question.options.length, 2);
  assert.equal('correctOptionId' in projected.question, false);

  const base = {
    id: 'a-1',
    type: 'assignment',
    assessment: defaultAssessment('submission'),
    comments: [],
    annotations: [q1]
  };
  assert.equal(hasCanonicalQuizQuestions(base), true);
  assert.equal(summarizeAssignmentNotice(base).summaryText, '');

  const edited = structuredClone(base);
  edited.annotations[0].content.richText = createRichTextParagraph('Updated prompt');
  assert.equal(protectedContentChanged(base, edited), true);
});

test('Studio policy authorizes canonical quiz actions and blocks ordinary submissions on quiz assignments', () => {
  const authoring = evaluateStudioPolicy({
    role: 'teacher',
    mode: 'authoring',
    itemType: 'assignment',
    isOwnerEditable: true,
    selectedRecord: {purpose: 'instruction'},
    selectedVideoInstanceId: 'v-1',
    isQuizMode: true
  });
  assert.equal(authoring.can('quizMode'), true);
  assert.equal(authoring.can('addQuizQuestion'), true);

  const student = evaluateStudioPolicy({
    role: 'student',
    mode: 'participation',
    itemType: 'assignment',
    isPublished: true,
    hasAccess: true,
    participationOpen: true,
    isQuizAssignment: true
  });
  assert.equal(student.can('answerQuizQuestion'), true);
  assert.equal(student.can('addWrittenSubmission'), false);
  assert.equal(student.can('addVideoSubmission'), false);

  assert.throws(() => validateAssessment({type: 'quiz'}), /assessment type/i);
});
