// Shared projection for Studio and the class page. Both surfaces consume one
// student controller snapshot rather than inventing independent Submit rules.
import {studentSubmissionView, teacherSubmissionTile} from './student-submission-controller.js';

export function projectStudentSubmissionSurface(snapshot = {}) {
  const model = studentSubmissionView(snapshot);
  return {...model, statusText:model.error ? model.label + ' · ' + model.error : model.label,
    showPlayer:model.canPlay, showRetry:!!model.error && model.final,
    attemptsText:snapshot.timed ? `Attempts: ${model.attemptsUsed} of ${model.maxAttempts}` : null};
}
export function projectTeacherSubmissionSurface({intent,server,error}={}) {
  return teacherSubmissionTile({intent,server,error});
}
export function applyStudentSubmissionSurface(elements, snapshot) {
  const model = projectStudentSubmissionSurface(snapshot);
  if (elements.status) elements.status.textContent = model.statusText;
  if (elements.submit) elements.submit.disabled = !model.canSubmit;
  if (elements.replace) elements.replace.disabled = !model.canReplace;
  if (elements.player) elements.player.hidden = !model.showPlayer;
  if (elements.attempts) {
    elements.attempts.hidden = !model.attemptsText;
    elements.attempts.textContent = model.attemptsText || '';
  }
  if (elements.retry) elements.retry.hidden = !model.showRetry;
  return model;
}
