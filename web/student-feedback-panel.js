// Student feedback visibility follows the currently selected published
// submission. Assignment details and submissions without feedback do not
// keep the previous submission's panel or media alive.
// Published feedback is one read-only playback experience in both roles.
// The teacher's editable review still uses its separate Done workflow.
export function isPublishedReviewViewer({cloud, student, teacher, submission}) {
  return !!(cloud && (student || teacher) && submission?.published);
}

export function hasPublishedStudentFeedback(submission) {
  return !!(submission?.published && Array.isArray(submission.feedback) && submission.feedback.length);
}

export function resetStudentFeedbackPanel({
  panel, workspace, editor, empty, note, cancelPlayback, clearPreview,
}) {
  cancelPlayback();
  clearPreview();
  note.textContent = '';
  note.hidden = true;
  editor.hidden = true;
  empty.hidden = false;
  panel.hidden = true;
  workspace.classList.remove('with-feedback');
}
