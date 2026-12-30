// Student video quiz playback — DEFERRED integration point.
// Disconnected from rewritten Studio records; prevents calling retired quiz endpoints.
import {clearMediaPlayer} from './media-session.js';

export const QUIZ_DEFERRED_REASON =
  'Video quizzes are temporarily unavailable while Studio is updated.';

export async function mountStudentQuiz(root, _assignment = null, _storage = null) {
  void _assignment;
  void _storage;
  if (!root) return;
  delete root.dataset.quizUnsaved;
  delete root.dataset.quizSubmitting;
  clearMediaPlayer(root.querySelector('video'));
  const notice = document.createElement('p');
  notice.className = 'muted';
  notice.setAttribute('role', 'status');
  notice.textContent = QUIZ_DEFERRED_REASON;
  root.replaceChildren(notice);
}
