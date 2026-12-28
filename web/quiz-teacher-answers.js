// Teacher video quiz answer sheet — DEFERRED integration point.
// Disconnected from retired /api/assignments/:id/quiz/answers endpoint.

export const QUIZ_DEFERRED_REASON =
  'Video quiz answer sheets are temporarily unavailable while Studio is updated.';

export async function mountTeacherQuizAnswers(root, _assignment = null) {
  void _assignment;
  if (!root) return;
  const heading = document.createElement('h2');
  heading.textContent = 'Quiz answer sheet';
  const notice = document.createElement('p');
  notice.className = 'muted';
  notice.setAttribute('role', 'status');
  notice.textContent = QUIZ_DEFERRED_REASON;
  root.replaceChildren(heading, notice);
}
