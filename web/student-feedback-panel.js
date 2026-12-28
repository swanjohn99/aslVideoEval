// Student feedback visibility follows the currently selected published
// submission over canonical published_feedback_data Comments and Annotations.
export function isPublishedReviewViewer({cloud, student, teacher, submission}) {
  return Boolean(cloud && (student || teacher) && submission?.published_at);
}

export function hasPublishedStudentFeedback(submission) {
  if (!submission?.published_at) return false;
  const pub = submission.published_feedback_data;
  if (!pub || typeof pub !== 'object') return false;
  return Boolean(
    (Array.isArray(pub.comments) && pub.comments.length > 0) ||
    (Array.isArray(pub.annotations) && pub.annotations.length > 0)
  );
}

export function resetStudentFeedbackPanel({
  panel, workspace, editor, empty, note, cancelPlayback, clearPreview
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
