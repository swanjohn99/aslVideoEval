// Universal, monotonic destination lock. Trigger wiring is intentionally external.
export function replacementDestination(kind, resourceId, actorId = null) {
  // Keep the destination ID independent of UI, role, and current R2 asset.
  // Future integrations may introduce e.g. library:<id> or unit_video:<id>.
  if (typeof kind !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(kind) ||
      typeof resourceId !== 'string' || !resourceId.trim() ||
      resourceId.includes(':') || resourceId.length > 150 ||
      (actorId !== null && (typeof actorId !== 'string' || !actorId.trim() ||
        actorId.includes(':') || actorId.length > 150)))
    throw new TypeError('Invalid logical video destination');
  if (kind === 'submission' && !actorId)
    throw new TypeError('Submission lock requires an owner');
  return kind + ':' + resourceId + (actorId === null ? '' : ':' + actorId);
}

export const replacementAllowedSQL = expression =>
  'NOT EXISTS(SELECT 1 FROM media_replacement_locks l WHERE l.destination_key=' + expression + ')';

export async function replacementNotAllowed(env, destinationKey) {
  return !!await env.DB.prepare(
    'SELECT 1 FROM media_replacement_locks WHERE destination_key=? LIMIT 1'
  ).bind(destinationKey).first();
}

/**
 * Generic lock transition for any logical video destination. This may be
 * appended to the SAME D1 batch as the operation that justifies the lock.
 * "acceptedSql" is a trusted server-authored SQL predicate, not user input.
 *
 * The D1 AFTER INSERT trigger journals REPLACEMENT_NOT_ALLOWED atomically.
 * Duplicate lock attempts write neither a new lock nor another event.
 */
export function replacementLockStatement(env, {
  destinationKey, triggerKind, triggeredBy = null, lockedAt = Date.now(),
  acceptedSql = '1=1', acceptedArgs = []
} = {}) {
  if (typeof destinationKey !== 'string' || !destinationKey.trim() ||
      typeof triggerKind !== 'string' || !triggerKind.trim() ||
      typeof acceptedSql !== 'string' || !acceptedSql.trim() || !Array.isArray(acceptedArgs))
    throw new TypeError('A destination, trigger, and trusted lock predicate are required');
  return env.DB.prepare(
    'INSERT OR IGNORE INTO media_replacement_locks(destination_key,locked_at,trigger_kind,triggered_by) ' +
    'SELECT ?,?,?,? WHERE (' + acceptedSql + ')'
  ).bind(destinationKey,lockedAt,triggerKind,triggeredBy,...acceptedArgs);
}

// An authorized human/timer/Worker may request this single atomic D1
// transition. Never expose it as an unguarded public HTTP endpoint.
export async function setReplacementNotAllowed(env, options) {
  const result = await replacementLockStatement(env,options).run();
  return {destination_key:options.destinationKey,replacement_not_allowed:true,
    newly_locked:Boolean(result?.meta?.changes)};
}

