// Universal, monotonic destination lock. Trigger wiring is intentionally external.
export function replacementDestination(kind, resourceId, actorId = null) {
  if (!resourceId || !['submission', 'assignment'].includes(kind)) throw new TypeError('Unsupported video lock destination');
  if (kind === 'submission') {
    if (!actorId) throw new TypeError('Submission lock requires an owner');
    return 'submission:' + resourceId + ':' + actorId;
  }
  return 'assignment:' + resourceId;
}

export const replacementAllowedSQL = expression =>
  'NOT EXISTS(SELECT 1 FROM media_replacement_locks l WHERE l.destination_key=' + expression + ')';

export async function replacementNotAllowed(env, destinationKey) {
  return !!await env.DB.prepare(
    'SELECT 1 FROM media_replacement_locks WHERE destination_key=? LIMIT 1'
  ).bind(destinationKey).first();
}

// Can be called by any authorized future timer, teacher action or service.
// Permission checks belong to the caller, NOT to the generic lock primitive.
export async function setReplacementNotAllowed(env, {destinationKey, triggerKind, triggeredBy = null}) {
  if (!destinationKey || !triggerKind) throw new TypeError('Lock destination and trigger are required');
  await env.DB.prepare(
    'INSERT OR IGNORE INTO media_replacement_locks(destination_key,locked_at,trigger_kind,triggered_by) VALUES(?,?,?,?)'
  ).bind(destinationKey, Date.now(), triggerKind, triggeredBy).run();
  return {destination_key:destinationKey,replacement_not_allowed:true};
}

// Insert alongside the successful D1 review mutation in the same batch.
// The source asset fences against grading a superseded video.
export function lockReviewedSubmissionStatement(env, {reviewId,assetId,triggeredBy,triggerKind,stamp = Date.now(),writeToken = null,revision = null}) {
  const writeFence = writeToken === null ? '' : ' AND s.review_write_token=? AND s.review_edit_revision=?';
  return env.DB.prepare(
    'INSERT OR IGNORE INTO media_replacement_locks(destination_key,locked_at,trigger_kind,triggered_by) ' +
    "SELECT 'submission:' || s.assignment_id || ':' || s.participant_id,?,?,? FROM submissions s " +
    'WHERE s.id=? AND s.asset_id=? AND s.in_progress_locked=1' + writeFence
  ).bind(stamp,triggerKind,triggeredBy,reviewId,assetId,...(writeToken===null?[]:[writeToken,revision]));
}
