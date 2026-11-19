// Timestamp markers navigate between feedback sections without completing a review.
// This is deliberately separate from the seek/play/close Done boundary.
export function navigateTeacherFeedbackTimestamp({
  review, id, draft, captureInputs, hasContent, beforeStage, afterStage, select
}) {
  // A marker must refer to an existing section on the selected submission.
  if (!review?.feedback?.some(section => section.id === id)) return false;
  captureInputs();
  // A newly added feedback section is still a local draft. Keep it in the
  // review's local state before switching sections; Done remains explicit.
  const pending = draft?.submissionId === review.id ? draft.item : null;
  if (pending && hasContent(pending) && !review.feedback.some(section => section.id === pending.id)) {
    beforeStage();
    review.feedback.push(pending);
    afterStage();
  }
  return select(id);
}
