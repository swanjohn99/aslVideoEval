// Teacher Feedback Library integration in Studio — DEFERRED integration point.
// Preserves the module contract while disabling Library pick/save inside Studio
// until Phase 2 canonical content-import integration.

export const FEEDBACK_LIBRARY_DEFERRED_REASON =
  'Teacher Feedback Library is temporarily unavailable while Studio is updated.';

export function workspaceResponses(_storage, _canWrite, status) {
  const notifyDisabled = () => {
    if (status) status.textContent = FEEDBACK_LIBRARY_DEFERRED_REASON;
    return false;
  };
  return {
    choose: notifyDisabled,
    save: notifyDisabled,
    busy: () => false
  };
}
