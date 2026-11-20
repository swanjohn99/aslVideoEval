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
import {
  replacementLockStatement,lockReviewedSubmissionStatement,
  setReplacementNotAllowed,replacementNotAllowed
} from './media-replacement-locks.js';

export const VIDEO_LIFECYCLE_EVENTS = Object.freeze({
  UPLOAD_STARTED: 'UPLOAD_STARTED',
  UPLOAD_COMPLETED: 'UPLOAD_COMPLETED',
  REPLACEMENT_STARTED: 'REPLACEMENT_STARTED',
  REPLACEMENT_COMPLETED: 'REPLACEMENT_COMPLETED',
  REPLACEMENT_NOT_ALLOWED: 'REPLACEMENT_NOT_ALLOWED',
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

/**
 * The single server-side lifecycle integration API for video destinations.
 * Future interfaces provide only their destination identity and conditional
 * D1 acceptance/ready predicates. They do NOT reimplement event SQL.
 *
 * START and COMPLETION statements must be included in the same D1 batch as
 * their authoritative state transitions. For a permanent lock, the database
 * trigger appends the fifth event in the transaction that first sets the lock.
 * Authentication/authorization belongs to the calling application service.
 */
export function createVideoLifecycleService(env) {
  if (!env?.DB?.prepare || !env?.DB?.batch)
    throw new TypeError('Video lifecycle requires a D1 DB binding');
  return Object.freeze({
    events: VIDEO_LIFECYCLE_EVENTS,
    startStatement: options => mediaStartedStatement(env,options),
    completeStatement: options => mediaCompletedStatement(env,options),
    lockStatement: options => replacementLockStatement(env,options),
    reviewLockStatement: options => lockReviewedSubmissionStatement(env,options),
    lockReplacement: options => setReplacementNotAllowed(env,options),
    isReplacementLocked: destinationKey => replacementNotAllowed(env,destinationKey),
    async listEvents(destinationKey,{limit=100}={}) {
      if (typeof destinationKey !== 'string' || !destinationKey.trim() ||
          !Number.isSafeInteger(limit) || limit < 1 || limit > 500)
        throw new TypeError('A destination and limit 1–500 are required');
      const result = await env.DB.prepare(
        'SELECT id,event_type,destination_key,workflow_id,generation,actor_id,' +
        'asset_id,superseded_asset_id,trigger_kind,occurred_at ' +
        'FROM media_lifecycle_events WHERE destination_key=? ORDER BY id DESC LIMIT ?'
      ).bind(destinationKey,limit).all();
      return result.results || [];
    }
  });
}
