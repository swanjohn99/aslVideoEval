// Pure checkpoint logic, shared by the player and unit tests.
export function nextUnansweredQuestion(questions, answeredIds) {
  return questions.find(question => !answeredIds.has(question.id)) || null;
}
export function clampQuizSeek(requested, nextQuestion, duration) {
  const end = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const limit = nextQuestion ? Math.max(0, Math.min(end, Number(nextQuestion.at_seconds) || 0)) : end;
  return Math.max(0, Math.min(Number(requested) || 0, limit));
}
