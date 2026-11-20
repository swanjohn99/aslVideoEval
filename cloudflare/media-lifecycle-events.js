/**
 * Generic D1 media lifecycle event journal.
 *
 * An event is an authoritative transition, NOT a transport-stage notification.
 * The caller MUST put these prepared statements in the same D1 batch as the
 * authoritative destination mutation. The trusted SQL guard references
 * media_workflows as "w" and proves that the destination mutation succeeded.
 * A new video interface only supplies its own destination guard.
 *
 * R2 bytes and local browser cache are never inspected here.
 */
export const VIDEO_LIFECYCLE_EVENTS = Object.freeze({
  UPLOAD_STARTED: 'UPLOAD_STARTED',
  UPLOAD_COMPLETED: 'UPLOAD_COMPLETED',
  REPLACEMENT_STARTED: 'REPLACEMENT_STARTED',
  REPLACEMENT_COMPLETED: 'REPLACEMENT_COMPLETED',
});
const starts = new Set([VIDEO_LIFECYCLE_EVENTS.UPLOAD_STARTED,VIDEO_LIFECYCLE_EVENTS.REPLACEMENT_STARTED]);
export function completionFor(startEvent) {
  if (startEvent === VIDEO_LIFECYCLE_EVENTS.UPLOAD_STARTED) return VIDEO_LIFECYCLE_EVENTS.UPLOAD_COMPLETED;
  if (startEvent === VIDEO_LIFECYCLE_EVENTS.REPLACEMENT_STARTED) return VIDEO_LIFECYCLE_EVENTS.REPLACEMENT_COMPLETED;
  throw new TypeError('A recognized media start event is required');
}

/** Build a start-event statement guarded by the *accepted* logical mutation. */
export function mediaStartedStatement(env,{
  eventType,workflowId,occurredAt=Date.now(),supersededAssetId=null,
  acceptedSql,acceptedArgs=[]
}) {
  if (!starts.has(eventType) || !workflowId || typeof acceptedSql !== 'string' || !acceptedSql.trim())
    throw new TypeError('An accepted media start event and trusted D1 guard are required');
  return env.DB.prepare(
    'INSERT OR IGNORE INTO media_lifecycle_events ' +
    '(event_type,destination_key,workflow_id,generation,actor_id,asset_id,superseded_asset_id,occurred_at) ' +
    'SELECT ?,w.destination_key,w.id,w.generation,w.owner_id,NULL,?,? FROM media_workflows w ' +
    'WHERE w.id=? AND w.generation>0 AND ('+acceptedSql+')'
  ).bind(eventType,supersededAssetId,occurredAt,workflowId,...acceptedArgs);
}

/** Build completion from its recorded start type, never from a caller guess.
 * No completion appears until the current authoritative destination is ready.
 */
export function mediaCompletedStatement(env,{
  workflowId,occurredAt=Date.now(),readySql,readyArgs=[]
}) {
  if (!workflowId || typeof readySql !== 'string' || !readySql.trim())
    throw new TypeError('A ready media destination and trusted D1 guard are required');
  return env.DB.prepare(
    'INSERT OR IGNORE INTO media_lifecycle_events ' +
    '(event_type,destination_key,workflow_id,generation,actor_id,asset_id,superseded_asset_id,occurred_at) ' +
    "SELECT CASE WHEN started.event_type='REPLACEMENT_STARTED' " +
    "THEN 'REPLACEMENT_COMPLETED' ELSE 'UPLOAD_COMPLETED' END," +
    'w.destination_key,w.id,w.generation,w.owner_id,w.asset_id,started.superseded_asset_id,? ' +
    'FROM media_workflows w JOIN media_lifecycle_events started ' +
    "ON started.workflow_id=w.id AND started.event_type IN ('UPLOAD_STARTED','REPLACEMENT_STARTED') " +
    'AND started.generation=w.generation ' +
    "WHERE w.id=? AND w.status='committed' AND w.asset_id IS NOT NULL AND ("+readySql+')'
  ).bind(occurredAt,workflowId,...readyArgs);
}
