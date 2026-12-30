// Pure checkpoint logic, shared by the player and unit tests.
export function nextUnansweredQuestion(questions, answeredIds) {
  return questions.find(question => !answeredIds.has(question.id)) || null;
}
export function clampQuizSeek(requested, nextQuestion, duration) {
  const end = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const limit = nextQuestion ? Math.max(0, Math.min(end, Number(nextQuestion.at_seconds) || 0)) : end;
  return Math.max(0, Math.min(Number(requested) || 0, limit));
}

// Extracts sorted timestamped quiz-question comments for a given video
// (parentCommentId === null for the opening lesson/assignment video, or a video comment ID)
// along with the set of question IDs already answered by studentId.
export function extractVideoQuestionCheckpoints(comments, {parentCommentId = null, studentId = null} = {}) {
  const list = Array.isArray(comments) ? comments : [];
  const questions = list
    .filter(c =>
      c &&
      c.comment_kind === 'question' &&
      (c.status ?? 'published') !== 'draft' &&
      c.timestamp != null &&
      Number.isFinite(Number(c.timestamp)) &&
      (c.parent_comment_id || null) === (parentCommentId || null)
    )
    .map(c => ({
      id: c.id,
      at_seconds: Number(c.timestamp),
      prompt: c.question?.prompt || c.body || 'Question',
      choices: Array.isArray(c.question?.choices) ? c.question.choices : [],
      comment: c
    }))
    .sort((a, b) => a.at_seconds - b.at_seconds || String(a.id).localeCompare(String(b.id)));

  const questionIds = new Set(questions.map(q => q.id));
  const answeredIds = new Set();
  const answersByQuestionId = new Map();
  for (const c of list) {
    if (!c || c.is_teacher || !c.parent_comment_id || !questionIds.has(c.parent_comment_id)) continue;
    if (studentId && c.author_id !== studentId) continue;
    if ((c.status ?? 'published') === 'draft') continue;
    answeredIds.add(c.parent_comment_id);
    if (!answersByQuestionId.has(c.parent_comment_id)) {
      answersByQuestionId.set(c.parent_comment_id, c.body || '');
    }
  }
  return {questions, answeredIds, answersByQuestionId};
}
