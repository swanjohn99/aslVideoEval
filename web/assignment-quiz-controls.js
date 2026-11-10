// A new file replaces any previous attachment only after its media metadata is verified.
export function canCreateAssignmentQuiz({isAssignment, isTimed, savedAssetId, candidateFile, candidateValidated}) {
  if (!isAssignment || isTimed) return false;
  return candidateFile ? Boolean(candidateValidated) : Boolean(savedAssetId);
}
