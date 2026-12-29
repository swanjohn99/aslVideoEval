import {liveMediaUsageSql} from './media-access.js';
import {retireDueMedia,processCanonicalMediaDeletions} from './media-deletion-service.js';
import {mediaReferenceSet,referenceUpdateParams} from './media-references.js';
import {canReadAssignmentVideo,canReadCommentVideo} from './response-comment-blobs.js';
import {sharedContentRoute} from './shared-content.js';
import {isAttachmentId,ATTACHMENT_MAX_BYTES,attachmentNameFailure} from '../shared/classes-data/rich-text-attachment.js';
import {uploadRichTextAttachment,attachmentPermission,serveRichTextAttachment,canonicalAttachmentFailure} from './rich-text-attachments.js';
import {replacementDestination,replacementNotAllowed} from './media-replacement-locks.js';
import {handleLifecycleRoute} from './lifecycle-routes.js';
import {validateContentManifest} from '../shared/lifecycle-contracts.js';
import {CHUNK_BYTES,hashChunk,DIGEST_ALG,computeContentFingerprint} from '../shared/media-fingerprint.js';
import {completeVerifiedMultipart,fingerprintVerifiedParts} from './media-verification.js';
import {canonicalResolutionStatements} from './media-canonical-resolution.js';
import {processTemporaryMediaDeletions} from './media-temporary-cleanup.js';
import {issueOfflineMediaGrant} from './offline-media-grants.js';
import {lifecycleLog,lifecycleErrorCode} from './lifecycle-observability.js';
import {inactivateEndedClasses,hasAuthorizedStudentClassAsset} from './class-blobs.js';
import {runLegacyLibraryRollout} from './library-blobs.js';

const DAY = 86400000;
const MAX_VIDEO = 2 * 1024 ** 3;
const PART_SIZE = CHUNK_BYTES;
const WORKFLOW_TTL = 30 * DAY;
const UPLOAD_SESSION_TTL = DAY;
const UPLOAD_CLAIM_TTL = 120000;
const WORKFLOW_KINDS = new Set(['submission', 'correction', 'reference', 'evaluated']);

const uid = () => crypto.randomUUID();
const json = (data, status = 200) => Response.json(data, {status, headers: {'Cache-Control': 'private, no-store'}});
const parse = value => JSON.parse(value || '{}');
const rows = async st => (await st.all()).results;
const statement = (env, sql, ...args) => env.DB.prepare(sql).bind(...args);
const first = (env, sql, ...args) => statement(env, sql, ...args).first();
const run = (env, sql, ...args) => statement(env, sql, ...args).run();
const changes = result => result.meta.changes;

export class HttpError extends Error {
  constructor(message, status = 400, code = null) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

class WorkflowError extends HttpError {
  constructor(code, message, status = 409) {
    super(message, status, code);
  }
}

const workflowFail = (code, message, status) => { throw new WorkflowError(code, message, status); };

function workflowException(error) {
  if (error.code && error.status) {
    return json({error: {code: error.code, message: error.message, ...(error.conflicting_ids ? {conflicting_ids: error.conflicting_ids} : {})}}, error.status);
  }
  if (error instanceof WorkflowError) return json({error: {code: error.code, message: error.message}}, error.status);
  if (error instanceof HttpError) {
    const code = error.status === 403 ? 'FORBIDDEN' : error.status === 404 ? 'WORKFLOW_NOT_FOUND' : error.status === 503 ? 'STORAGE_UNAVAILABLE' : error.status === 409 ? 'DESTINATION_LOCKED' : 'BAD_REQUEST';
    return json({error: {code, message: error.message}}, error.status);
  }
  throw error;
}

function text(value, max = 200) {
  if (typeof value !== 'string') throw new HttpError('A required text field is missing.');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) throw new HttpError(`Enter between 1 and ${max} characters.`);
  return trimmed;
}

function filename(value) {
  const cleaned = String(value || 'video.mp4').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(0, 120);
  return cleaned || 'video.mp4';
}

function metadata(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const duration = Number(value.duration);
  const width = Number(value.width);
  const height = Number(value.height);
  return {
    duration: Number.isFinite(duration) && duration >= 0 && duration < 86400 ? duration : 0,
    width: Number.isInteger(width) && width >= 0 && width <= 16384 ? width : 0,
    height: Number.isInteger(height) && height >= 0 && height <= 16384 ? height : 0
  };
}

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function workflowView(row) {
  return {
    id: row.id,
    workflow_id: row.id,
    client_request_id: row.client_request_id,
    kind: row.kind,
    destination_key: row.destination_key,
    generation: row.generation,
    status: row.status === 'reserved' && row.generation === 0 ? 'reserved' : row.status,
    upload_id: row.current_upload_id || null,
    asset_id: row.asset_id || null,
    expires_at: row.expires_at,
    protocol_version: row.protocol_version,
    workflow_generation: row.generation
  };
}

function workflowResult(row) {
  return {
    workflow_id: row.id,
    status: 'committed',
    asset_id: row.asset_id,
    destination_key: row.destination_key,
    generation: row.generation
  };
}

async function teacherState(env, userId) {
  await run(env, "INSERT OR IGNORE INTO workspace_states(user_id,revision,library_json,session_json) VALUES(?,0,'[]','{}')", userId);
  return first(env, 'SELECT * FROM workspace_states WHERE user_id=?', userId);
}

export async function visibleAsset(env, user, id, {allowExpired=false}={}) {
  const direct = await first(env, `SELECT v.*,o.object_key,o.digest_alg AS digestAlg,o.digest,${liveMediaUsageSql('v.id')} AS usage_live FROM assets v
    ${allowExpired?'LEFT JOIN':'JOIN'} media_objects o ON o.id=v.media_object_id AND o.state='ready'
    WHERE v.id=? AND ${allowExpired?'':"v.media_retired_at IS NULL AND "+liveMediaUsageSql('v.id')+' AND '}v.archive_deleted_at IS NULL ${allowExpired?'':'AND v.retention_deleted_at IS NULL'}
      AND NOT EXISTS (
        SELECT 1 FROM media_workflows mw
        WHERE mw.asset_id=v.id AND mw.status<>'committed'
      )
      AND (
      v.owner_id=?
      OR EXISTS(SELECT 1 FROM teaching_library_entries t JOIN authored_revisions r ON r.id=t.current_revision_id WHERE t.owner_id=? AND r.video_asset_id=v.id)
      OR EXISTS(
        SELECT 1 FROM media_references ba
        JOIN class_blobs b ON b.class_id=ba.source_id
        WHERE ${allowExpired?'':"ba.retired_at IS NULL AND (ba.expires_at IS NULL OR ba.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) AND "}ba.source_type='class' AND ba.asset_id=v.id AND b.teacher_id=? AND b.marked_for_deletion=0
      )
      OR EXISTS(
        SELECT 1 FROM media_references ba
        JOIN class_blobs b ON b.class_id=ba.source_id
        JOIN class_blob_memberships m ON m.class_id=b.class_id AND m.user_id=?
        WHERE ${allowExpired?'':"ba.retired_at IS NULL AND (ba.expires_at IS NULL OR ba.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)) AND "}ba.source_type='class'
          AND ba.asset_id=v.id AND b.student_data IS NOT NULL AND b.marked_for_deletion=0
          AND NOT EXISTS(
            SELECT 1 FROM class_blob_assignment_restrictions ar
            WHERE ar.class_id=b.class_id
              AND NOT EXISTS(
                SELECT 1 FROM class_blob_assignment_grants ag
                WHERE ag.class_id=b.class_id AND ag.assignment_id=ar.assignment_id AND ag.user_id=m.user_id
              )
          )
      )
    )`, id, user.id, user.id, user.id, user.id);
  if (direct) return direct;
  // Discussion, assignment response/feedback, and student class assets share
  // lifecycle guards; verify published student class references with assignment
  // restrictions before assignment responses and lesson comments.
  const candidate = await first(env, `SELECT a.*,o.object_key,o.digest_alg AS digestAlg,o.digest,${liveMediaUsageSql('a.id')} AS usage_live FROM assets a
    ${allowExpired?'LEFT JOIN':'JOIN'} media_objects o ON o.id=a.media_object_id AND o.state='ready'
    WHERE a.id=? AND ${allowExpired?'':"a.media_retired_at IS NULL AND "+liveMediaUsageSql('a.id')+' AND '}a.archive_deleted_at IS NULL ${allowExpired?'':'AND a.retention_deleted_at IS NULL'}
      AND NOT EXISTS (SELECT 1 FROM media_workflows mw
        WHERE mw.asset_id=a.id AND mw.status<>'committed')`, id);
  if (!candidate) return null;
  if (await hasAuthorizedStudentClassAsset(env.DB, user.id, id, {allowExpired})) return candidate;
  if (await canReadAssignmentVideo(env.DB, user.id, candidate, {allowExpired})) return candidate;
  return await canReadCommentVideo(env.DB,user.id,candidate,{allowExpired}) ? candidate : null;
}

async function deleteLibraryEntry(env, user, id, body) {
  const current = await teacherState(env, user.id);
  if (!Number.isSafeInteger(body?.revision) || body.revision !== current.revision)
    throw new HttpError('This Library changed in another window. Reload before deleting.', 409);
  const library = parse(current.library_json);
  if (!Array.isArray(library)) throw new HttpError('Library entries are unavailable.', 409);
  const index = library.findIndex(entry => entry?.id === id);
  if (index < 0) throw new HttpError('This Library clip no longer exists.', 404);
  const asset = await first(env, 'SELECT id,owner_id,kind FROM assets WHERE id=?', library[index].asset_id);
  if (library[index].asset_id && (!asset || asset.owner_id !== user.id || !['reference', 'correction'].includes(asset.kind)))
    throw new HttpError('You cannot delete this Library clip.', 403);
  const token = uid(), revision = current.revision + 1;
  const nextLibrary=library.filter((_,i)=>i!==index);
  const refs=await mediaReferenceSet(nextLibrary);
  const result = await env.DB.batch([
    statement(env, 'UPDATE workspace_states SET library_json=?,revision=?,write_token=?,asset_set_signature=?,asset_set_pending_ids=CASE WHEN asset_set_signature IS NOT ? THEN ? ELSE NULL END WHERE user_id=? AND revision=?',
      JSON.stringify(nextLibrary), revision, token,...referenceUpdateParams(refs), user.id, current.revision)
  ]);
  if (!changes(result[0])) throw new HttpError('This Library changed in another window. Reload before deleting.', 409);
  return json({ok: true, revision});
}

async function validateWorkflowIntent(env, user, body, requestId) {
  if (!env.VIDEOS) workflowFail('STORAGE_UNAVAILABLE', 'R2 storage is unavailable.', 503);
  if (!WORKFLOW_KINDS.has(body.kind)) workflowFail('BAD_REQUEST', 'Invalid video kind.', 400);
  if (!Number.isSafeInteger(body.size) || body.size < 1 || body.size > MAX_VIDEO)
    workflowFail('BAD_REQUEST', 'Choose a video no larger than 2 GB.', 400);
  filename(body.filename);
  metadata(body.metadata);
  const mime = body.kind === 'evaluated' ? 'video/mp4' : String(body.mime || 'video/mp4').split(';')[0];
  if (!/^video\/[a-zA-Z0-9.+-]+$/.test(mime)) workflowFail('BAD_REQUEST', 'A video file is required.', 400);
  return {
    assignmentId: null,
    expectedAssetId: null,
    destinationKey: body.kind + ':' + user.id + ':' + requestId,
    teacherId: null
  };
}

export async function beginMediaWorkflow(env, user, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    workflowFail('BAD_REQUEST', 'A JSON media intent is required.', 400);
  if (body.protocol_version !== 2) workflowFail('CLIENT_UPDATE_REQUIRED','A verified media manifest is required.',426);
  const manifest = validateContentManifest(body.manifest, {maxSize: MAX_VIDEO});
  if (manifest.total_size !== body.size) workflowFail('CONTENT_MISMATCH', 'Manifest size differs from video.', 422);
  const requestId = text(body.client_request_id, 100);
  const requestJson = canonicalJson(body);
  if (new TextEncoder().encode(requestJson).length > 32000)
    workflowFail('BAD_REQUEST', 'The media request is too large.', 400);
  const prior = await first(env, 'SELECT * FROM media_workflows WHERE owner_id=? AND client_request_id=?', user.id, requestId);
  if (prior) {
    if (prior.request_fingerprint !== requestJson)
      workflowFail('IDEMPOTENCY_CONFLICT', 'This client request ID belongs to a different media intent.');
    return {row: prior, created: false};
  }
  const intent = await validateWorkflowIntent(env, user, body, requestId);
  const id = uid(), now = Date.now();
  await env.DB.batch([
    statement(env, `INSERT OR IGNORE INTO media_workflows
      (id,owner_id,client_request_id,kind,assignment_id,destination_key,request_json,request_fingerprint,
       status,generation,expected_asset_id,expires_at,created_at,updated_at,protocol_version,content_manifest_json)
      VALUES(?,?,?,?,?,?,?,?,'reserved',0,?,?,?,?,?,?)`,
      id, user.id, requestId, body.kind, intent.assignmentId, intent.destinationKey,
      requestJson, requestJson, intent.expectedAssetId, now + WORKFLOW_TTL, now, now, 2, JSON.stringify(manifest)),
    statement(env, `INSERT INTO media_destination_heads(destination_key,generation,latest_workflow_id,updated_at)
      SELECT destination_key,1,id,? FROM media_workflows WHERE id=? AND generation=0
      ON CONFLICT(destination_key) DO UPDATE SET generation=generation+1,
        latest_workflow_id=excluded.latest_workflow_id,updated_at=excluded.updated_at`, now, id),
    statement(env, `UPDATE media_workflows SET generation=(
      SELECT generation FROM media_destination_heads WHERE destination_key=media_workflows.destination_key)
      WHERE id=? AND generation=0`, id),
    statement(env, `UPDATE media_workflows SET status='superseded',updated_at=?
      WHERE destination_key=? AND id<>? AND status IN ('reserved','uploading','ready')
        AND EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=? AND h.latest_workflow_id=?)`,
      now, intent.destinationKey, id, intent.destinationKey, id),
    statement(env, `INSERT OR IGNORE INTO media_workflow_grants(workflow_id,grantee_id,relationship,created_at)
      SELECT id,owner_id,'owner',? FROM media_workflows WHERE id=?`, now, id)
  ]);
  const row = await first(env, 'SELECT * FROM media_workflows WHERE owner_id=? AND client_request_id=?', user.id, requestId);
  if (!row) workflowFail('STALE_DESTINATION', 'This video destination no longer accepts new media.');
  if (row.request_fingerprint !== requestJson)
    workflowFail('IDEMPOTENCY_CONFLICT', 'This client request ID belongs to a different media intent.');
  return {row, created: row.id === id};
}

export async function getMediaWorkflow(env, user, id) {
  const row = await first(env, 'SELECT * FROM media_workflows WHERE id=? AND owner_id=?', id, user.id);
  if (!row) workflowFail('WORKFLOW_NOT_FOUND', 'This media workflow is unavailable.', 404);
  return row;
}

async function assertWorkflowCurrent(env, row, head = undefined) {
  if (row.status === 'discarded') workflowFail('WORKFLOW_DISCARDED', 'This media workflow was discarded.');
  if (row.status === 'expired' || row.expires_at <= Date.now())
    workflowFail('WORKFLOW_EXPIRED', 'This media workflow expired. Start a new workflow.', 410);
  if (row.status === 'superseded') workflowFail('STALE_DESTINATION', 'A newer media workflow owns this destination. Start a new workflow.');
  if (head === undefined) head = await first(env, 'SELECT * FROM media_destination_heads WHERE destination_key=?', row.destination_key);
  if (head?.latest_workflow_id !== row.id || head.generation !== row.generation)
    workflowFail('STALE_DESTINATION', 'A newer media workflow owns this destination. Start a new workflow.');
}

async function assertUploadSessionCurrent(env, workflow, uploadId, head = undefined) {
  if (workflow.current_upload_id === uploadId) return;
  await assertWorkflowCurrent(env, workflow, head);
  workflowFail('UPLOAD_EXPIRED', 'A newer media upload session replaced this one.');
}

export async function findUploadByClientRequest(env, user, requestId) {
  const row = await first(env, 'SELECT * FROM media_workflows WHERE owner_id=? AND client_request_id=?', user.id, text(requestId, 100));
  if (!row) workflowFail('WORKFLOW_NOT_FOUND', 'This media workflow is unavailable.', 404);
  const verifiedParts = row.status === 'uploading' && row.current_upload_id
    ? await rows(statement(env, `SELECT p.part_number,p.part_number AS number,p.size,p.etag,p.verified_sha256 AS sha256
      FROM upload_parts p JOIN media_workflows w ON w.current_upload_id=p.upload_id
      JOIN uploads u ON u.id=p.upload_id JOIN media_workflow_sessions s ON s.upload_id=u.id AND s.workflow_id=w.id
      LEFT JOIN media_destination_heads h ON h.destination_key=w.destination_key
      WHERE w.id=? AND w.owner_id=? AND w.generation=? AND w.current_upload_id=? AND w.status='uploading'
      AND u.state='pending' AND s.expires_at>? AND p.verified_sha256 IS NOT NULL AND p.verified_at IS NOT NULL
      AND h.latest_workflow_id=w.id AND h.generation=w.generation
      ORDER BY p.part_number`, row.id, user.id, row.generation, row.current_upload_id, Date.now())) : [];
  return {
    workflow_id: row.id,
    upload_id: row.current_upload_id || null,
    status: row.status,
    workflow_generation: row.generation,
    generation: row.generation,
    asset_id: row.asset_id || null,
    destination_key: row.destination_key,
    part_size: PART_SIZE,
    verified_parts: verifiedParts,
    bytes_complete: ['ready', 'committed'].includes(row.status)
  };
}

async function startUpload(env, user, body) {
  if (!env.VIDEOS) throw new HttpError('The private R2 bucket binding VIDEOS is not configured.', 503);
  const kind = body.kind;
  if (!WORKFLOW_KINDS.has(kind)) throw new HttpError('Invalid video kind.');
  if (!Number.isSafeInteger(body.size) || body.size < 1 || body.size > MAX_VIDEO) throw new HttpError('Choose a video no larger than 2 GB.');
  const details = metadata(body.metadata), id = uid(), assetId = uid();
  const recordingSource = kind === 'submission' ? (['uploaded', 'recorded'].includes(body.recording_source) ? body.recording_source : 'uploaded') : 'unknown';
  const name = filename(body.filename);
  const mime = kind === 'evaluated' ? 'video/mp4' : String(body.mime || 'video/mp4').split(';')[0];
  if (!/^video\/[a-zA-Z0-9.+-]+$/.test(mime)) throw new HttpError('A video file is required.');
  const objectKey = `objects/${uid()}`;
  const multipart = await env.VIDEOS.createMultipartUpload(objectKey, {customMetadata: {uploadId:id}});
  await run(env, `INSERT INTO uploads
    (id,owner_id,kind,assignment_id,submission_id,source_asset_id,expected_version,render_key,asset_id,object_key,multipart_id,
     filename,mime,size,metadata_json,state,created_at,recording_source)
    VALUES(?,?,?,NULL,NULL,NULL,NULL,NULL,?,?,?,?,?,?,?,'pending',?,?)`,
    id, user.id, kind, assetId, objectKey, multipart.uploadId, name, mime, body.size,
    JSON.stringify(details), Date.now(), recordingSource);
  return {id, asset_id: assetId, part_size: PART_SIZE};
}

export async function reserveDeferredUpload(env, user, workflowId) {
  return reserveDeferredUploadForWorkflow(env, user, await getMediaWorkflow(env, user, workflowId));
}

// Only callers with a server-loaded, owner-checked workflow may reuse it here.
async function reserveDeferredUploadForWorkflow(env, user, row) {
  if (row.status === 'committed') {
    const session = await first(env, 'SELECT * FROM media_workflow_sessions WHERE upload_id=? AND workflow_id=?', row.current_upload_id, row.id);
    return {body: {workflow_id: row.id, upload_id: row.current_upload_id, part_size: PART_SIZE, expires_at: session?.expires_at || row.expires_at}, created: false};
  }
  await assertWorkflowCurrent(env, row);
  if (row.current_upload_id) {
    const session = await first(env, `SELECT s.expires_at,u.state FROM media_workflow_sessions s
      JOIN uploads u ON u.id=s.upload_id WHERE s.upload_id=? AND s.workflow_id=?`, row.current_upload_id, row.id);
    if (session && ((session.expires_at > Date.now() && session.state === 'pending') || ['complete', 'attached'].includes(session.state)))
      return {body: {workflow_id: row.id, upload_id: row.current_upload_id, part_size: PART_SIZE, expires_at: session.expires_at}, created: false};
  }
  const now = Date.now(), token = uid();
  const claimed = await run(env, `UPDATE media_workflows SET lease_token=?,lease_until=? WHERE id=? AND owner_id=?
    AND status IN ('reserved','uploading') AND current_upload_id IS ? AND (lease_until IS NULL OR lease_until<?)
    AND EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=media_workflows.destination_key
      AND h.latest_workflow_id=media_workflows.id AND h.generation=media_workflows.generation)`,
    token, now + UPLOAD_CLAIM_TTL, row.id, user.id, row.current_upload_id, now);
  if (!changes(claimed)) workflowFail('WORKFLOW_BUSY', 'A media upload session is initializing. Retry this request.');
  const oldUpload = row.current_upload_id;
  let id;
  try {
    id = (await startUpload(env, user, JSON.parse(row.request_json))).id;
    const updated = await env.DB.batch([
      statement(env, 'INSERT INTO media_workflow_sessions(upload_id,workflow_id,expires_at,created_at) VALUES(?,?,?,?)',
        id, row.id, now + UPLOAD_SESSION_TTL, now),
      statement(env, `UPDATE media_workflows SET current_upload_id=?,asset_id=NULL,status='uploading',
        lease_token=NULL,lease_until=NULL,updated_at=?
        WHERE id=? AND owner_id=? AND lease_token=? AND status IN ('reserved','uploading')
        AND EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=media_workflows.destination_key
          AND h.latest_workflow_id=media_workflows.id AND h.generation=media_workflows.generation)`,
        id, now, row.id, user.id, token)
    ]);
    if (!changes(updated[1])) workflowFail('STALE_DESTINATION', 'A newer media workflow owns this destination. Start a new workflow.');
    if (oldUpload) {
      const old = await first(env, 'SELECT * FROM uploads WHERE id=? AND owner_id=?', oldUpload, user.id);
      if (old?.state === 'pending') {
        await run(env, "UPDATE uploads SET state='aborted' WHERE id=? AND state='pending'", old.id);
        await env.VIDEOS.resumeMultipartUpload(old.object_key, old.multipart_id).abort().catch(() => {});
      }
    }
    return {body: {workflow_id: row.id, upload_id: id, part_size: PART_SIZE, expires_at: now + UPLOAD_SESSION_TTL}, created: true};
  } catch (error) {
    await run(env, 'UPDATE media_workflows SET lease_token=NULL,lease_until=NULL WHERE id=? AND lease_token=?', row.id, token);
    if (id) {
      const orphan = await first(env, 'SELECT * FROM uploads WHERE id=?', id);
      if (orphan?.state === 'pending') {
        await run(env, "UPDATE uploads SET state='aborted' WHERE id=?", id);
        await env.VIDEOS.resumeMultipartUpload(orphan.object_key, orphan.multipart_id).abort().catch(() => {});
      }
    }
    throw error;
  }
}

async function ownedUpload(env, user, id) {
  const upload = await first(env, 'SELECT * FROM uploads WHERE id=? AND owner_id=?', id, user.id);
  if (!upload) throw new HttpError('The upload session could not be found.', 404);
  return upload;
}

async function missingUpload(env, user, id) {
  const session = await first(env, 'SELECT workflow_id FROM media_workflow_sessions WHERE upload_id=?', id);
  if (session) {
    const workflow = await first(env, 'SELECT * FROM media_workflows WHERE id=? AND owner_id=?', session.workflow_id, user.id);
    if (workflow) await assertUploadSessionCurrent(env, workflow, id);
  }
  throw new HttpError('The upload session could not be found.', 404);
}

// One owner-scoped snapshot per part/completion request. LEFT JOINs preserve
// the distinct missing-session, missing-workflow and stale-destination errors.
async function getUploadContext(env, user, id) {
  const row = await first(env, `SELECT u.*,
    s.workflow_id AS session_workflow_id, s.expires_at AS session_expires_at,
    w.id AS workflow_id, w.status AS workflow_status, w.expires_at AS workflow_expires_at,
    w.current_upload_id, w.destination_key, w.generation, w.protocol_version, w.content_manifest_json,
    h.latest_workflow_id AS head_workflow_id, h.generation AS head_generation
    FROM uploads u
    LEFT JOIN media_workflow_sessions s ON s.upload_id=u.id
    LEFT JOIN media_workflows w ON w.id=s.workflow_id AND w.owner_id=u.owner_id
    LEFT JOIN media_destination_heads h ON h.destination_key=w.destination_key
    WHERE u.id=? AND u.owner_id=?`, id, user.id);
  if (!row) return missingUpload(env, user, id);
  const {session_workflow_id, session_expires_at, workflow_id, workflow_status,
    workflow_expires_at, current_upload_id, destination_key, generation, protocol_version,
    content_manifest_json, head_workflow_id, head_generation, ...upload} = row;
  return {
    upload,
    deferred: session_workflow_id == null ? null : {workflow_id: session_workflow_id, expires_at: session_expires_at},
    workflow: workflow_id == null ? null : {id: workflow_id, status: workflow_status,
      expires_at: workflow_expires_at, current_upload_id, destination_key, generation, protocol_version, content_manifest_json},
    head: head_workflow_id == null ? null : {latest_workflow_id: head_workflow_id, generation: head_generation}
  };
}

async function persistUploadPart(env, {uploadId, workflowId, number, etag, size, digest}) {
  const authority = `EXISTS(SELECT 1 FROM media_workflows w JOIN media_workflow_sessions s ON s.workflow_id=w.id AND s.upload_id=uploads.id
        WHERE w.id=? AND w.current_upload_id=uploads.id AND w.status='uploading' AND s.expires_at>?
        AND EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=w.destination_key
          AND h.latest_workflow_id=w.id AND h.generation=w.generation))`;
  const authorityArgs = [workflowId, Date.now()];
  const stored = await run(env, `INSERT INTO upload_parts(upload_id,part_number,etag,size,verified_sha256,verified_at)
    SELECT id,?,?,?,?,? FROM uploads WHERE id=? AND state='pending' AND finalization_snapshot IS NULL AND (${authority})
    ON CONFLICT(upload_id,part_number) DO UPDATE SET etag=excluded.etag,size=excluded.size,
      verified_sha256=excluded.verified_sha256,verified_at=excluded.verified_at
    WHERE EXISTS(SELECT 1 FROM uploads WHERE id=upload_parts.upload_id AND state='pending' AND finalization_snapshot IS NULL AND (${authority}))`,
    number, etag, size, digest, Date.now(), uploadId, ...authorityArgs, ...authorityArgs);
  if (changes(stored)) return {accepted: true, meta: stored.meta};
  const equivalent = digest && await first(env, `SELECT 1 FROM upload_parts
    WHERE upload_id=? AND part_number=? AND etag=? AND size=? AND verified_sha256=? AND verified_at IS NOT NULL`,
    uploadId, number, etag, size, digest);
  return {accepted: Boolean(equivalent), meta: stored.meta};
}

// Freeze the exact verified part snapshot before completing R2. A concurrent
// part acknowledgement may not change it; a later retry uses the same ETags.
async function completeUploadBytes(env, upload, workflow, manifest, parts) {
  let snapshot = upload.finalization_snapshot;
  const authority = {
    sql: "EXISTS(SELECT 1 FROM uploads u JOIN media_workflow_sessions s ON s.upload_id=u.id JOIN media_workflows w ON w.id=s.workflow_id JOIN media_destination_heads h ON h.destination_key=w.destination_key WHERE u.id=? AND u.owner_id=? AND u.state='pending' AND w.id=? AND w.owner_id=u.owner_id AND w.current_upload_id=u.id AND w.status='uploading' AND w.generation=? AND h.latest_workflow_id=w.id AND h.generation=w.generation AND s.expires_at>? AND w.expires_at>?)",
    args: [upload.id,upload.owner_id,workflow.id,workflow.generation,Date.now(),Date.now()]
  };
  if (!snapshot) {
    // Invalid, incomplete or unverified manifests never reach R2 complete.
    try { await fingerprintVerifiedParts(upload.size,parts,manifest); }
    catch { workflowFail('CONTENT_MISMATCH','Verified parts do not match the frozen manifest.',422); }
    const candidate=JSON.stringify(parts);
    await run(env,"UPDATE uploads SET finalization_snapshot=? WHERE id=? AND finalization_snapshot IS NULL AND "+authority.sql+
      " AND (SELECT count(*) FROM upload_parts WHERE upload_id=?)=? AND NOT EXISTS(SELECT 1 FROM json_each(?) j WHERE NOT EXISTS(SELECT 1 FROM upload_parts p WHERE p.upload_id=? AND p.part_number=json_extract(j.value,'$.part_number') AND p.etag=json_extract(j.value,'$.etag') AND p.size=json_extract(j.value,'$.size') AND p.verified_sha256=json_extract(j.value,'$.verified_sha256') AND p.verified_at=json_extract(j.value,'$.verified_at')))",
      candidate,upload.id,...authority.args,upload.id,parts.length,candidate,upload.id);
    snapshot=(await first(env,'SELECT finalization_snapshot FROM uploads WHERE id=? AND owner_id=?',upload.id,upload.owner_id))?.finalization_snapshot;
    if (!snapshot) workflowFail('WORKFLOW_BUSY','Upload part acknowledgements changed. Retry completion.');
  }
  const frozen=JSON.parse(snapshot);
  const fingerprint=await completeVerifiedMultipart(env.VIDEOS,upload,frozen,manifest);
  const now=Date.now();
  const fence={sql:authority.sql+" AND EXISTS(SELECT 1 FROM uploads WHERE id=? AND finalization_snapshot=?)",
    args:[upload.id,upload.owner_id,workflow.id,workflow.generation,now,now,upload.id,snapshot]};
  const generation={...fingerprint,id:upload.id,key:upload.object_key,now};
  const ready="EXISTS(SELECT 1 FROM media_workflows WHERE id=? AND current_upload_id=? AND asset_id=? AND status IN ('ready','committed'))";
  await env.DB.batch(canonicalResolutionStatements(env.DB,generation,{
    authority:fence,
    attach:({stmt,canonical,guard})=>[stmt(
      "INSERT INTO assets(id,owner_id,kind,media_object_id,filename,mime,size,metadata_json,created_at) SELECT ?,?,?,("+canonical.sql+"),?,?,?,?,? WHERE "+guard.sql+" AND EXISTS("+canonical.sql+")",
      upload.asset_id,upload.owner_id,upload.kind,...canonical.args,upload.filename,upload.mime,upload.size,upload.metadata_json||'{}',now,...guard.args,...canonical.args)],
    attached:canonical=>({sql:"EXISTS(SELECT 1 FROM assets WHERE id=? AND owner_id=? AND media_object_id=("+canonical.sql+"))",args:[upload.asset_id,upload.owner_id,...canonical.args]}),
    finish:({stmt,guard})=>[
      stmt("UPDATE media_workflows SET status='ready',asset_id=?,updated_at=? WHERE id=? AND "+guard.sql,upload.asset_id,now,workflow.id,...guard.args),
      stmt("UPDATE uploads SET state='complete',finalization_snapshot=NULL WHERE id=? AND state='pending' AND "+ready,upload.id,workflow.id,upload.id,upload.asset_id),
      stmt("DELETE FROM upload_parts WHERE upload_id=? AND "+ready,upload.id,workflow.id,upload.id,upload.asset_id)
    ]
  }));
  const current=await first(env,'SELECT status,asset_id,current_upload_id FROM media_workflows WHERE id=? AND owner_id=?',workflow.id,upload.owner_id);
  if (!current || !['ready','committed'].includes(current.status) || current.asset_id!==upload.asset_id || current.current_upload_id!==upload.id)
    workflowFail('STALE_DESTINATION','The verified upload no longer owns this destination.');
  return {asset_id:upload.asset_id};
}

export async function commitMediaWorkflow(env, user, workflowId) {
  let workflow = await getMediaWorkflow(env, user, workflowId);
  if (workflow.status === 'committed') return workflowResult(workflow);
  await assertWorkflowCurrent(env, workflow);
  if (workflow.status !== 'ready') workflowFail('WORKFLOW_NOT_READY', 'Upload all video bytes before committing.');
  const upload = await first(env, 'SELECT * FROM uploads WHERE id=? AND owner_id=?', workflow.current_upload_id, user.id);
  if (!upload) workflowFail('WORKFLOW_NOT_READY', 'Upload session missing.', 409);
  const now = Date.now(), commitToken = uid();
  const receipt = {
    workflow_id: workflow.id,
    status: 'committed',
    asset_id: upload.asset_id,
    destination_key: workflow.destination_key,
    generation: workflow.generation
  };
  const fence = 'EXISTS(SELECT 1 FROM media_destination_heads h WHERE h.destination_key=? AND h.latest_workflow_id=? AND h.generation=?)';
  const fargs = [workflow.destination_key, workflow.id, workflow.generation];
  const committed = "EXISTS(SELECT 1 FROM media_workflows w WHERE w.id=? AND w.status='committed' AND w.commit_token=?)";
  await env.DB.batch([
    statement(env, `UPDATE media_workflows SET status='committed',asset_id=?,result_json=?,commit_token=?,updated_at=?
      WHERE id=? AND status='ready' AND ${fence} AND EXISTS(SELECT 1 FROM assets WHERE id=?)`,
      upload.asset_id, JSON.stringify(receipt), commitToken, now, workflow.id, ...fargs, upload.asset_id),
    statement(env, `UPDATE uploads SET state='attached' WHERE id=? AND state='complete' AND ${committed}`,
      upload.id, workflow.id, commitToken),
    statement(env, `UPDATE media_destination_heads SET committed_workflow_id=?,committed_asset_id=?,updated_at=?
      WHERE destination_key=? AND latest_workflow_id=? AND generation=? AND ${committed}`,
      workflow.id, upload.asset_id, now, ...fargs, workflow.id, commitToken)
  ]);
  workflow = await getMediaWorkflow(env, user, workflow.id);
  if (workflow.status !== 'committed') workflowFail('STALE_DESTINATION', 'A newer media workflow owns this destination. Start a new workflow.');
  lifecycleLog('lifecycle.attachment.completed', {workflow_id: workflowId, workflow_generation: workflow.generation});
  return workflowResult(workflow);
}

export async function discardMediaWorkflow(env, user, id) {
  const workflow = await getMediaWorkflow(env, user, id);
  if (workflow.status === 'discarded') return {workflow_id: id, status: 'discarded'};
  if (workflow.status === 'committed') workflowFail('WORKFLOW_COMMITTED', 'Committed media cannot be discarded.');
  const now = Date.now();
  const result = await run(env, `UPDATE media_workflows SET status='discarded',updated_at=?,lease_token=NULL,lease_until=NULL
    WHERE id=? AND owner_id=? AND status IN ('reserved','uploading','ready','superseded')`, now, id, user.id);
  if (!changes(result)) {
    const current = await getMediaWorkflow(env, user, id);
    if (current.status === 'discarded') return {workflow_id: id, status: 'discarded'};
    if (current.status === 'committed') workflowFail('WORKFLOW_COMMITTED', 'Committed media cannot be discarded.');
    if (current.status === 'expired') workflowFail('WORKFLOW_EXPIRED', 'This media workflow expired. Start a new workflow.', 410);
    workflowFail('WORKFLOW_BUSY', 'This media workflow changed. Retry the request.');
  }
  if (workflow.current_upload_id) {
    const upload = await first(env, 'SELECT * FROM uploads WHERE id=? AND owner_id=?', workflow.current_upload_id, user.id);
    if (upload?.state === 'pending') {
      await run(env, "UPDATE uploads SET state='aborted' WHERE id=? AND state='pending'", upload.id);
      if (env.VIDEOS) await env.VIDEOS.resumeMultipartUpload(upload.object_key, upload.multipart_id).abort().catch(() => {});
    }

  }
  return {workflow_id: id, status: 'discarded'};
}

// Same-account reuse only. Classroom access alone does not allow hash-only
// copying. Keep candidate lookup and the write-time authorization predicate identical.
const reuseSource = `(
  EXISTS(SELECT 1 FROM assets a WHERE a.media_object_id=o.id
    AND a.media_retired_at IS NULL AND ${liveMediaUsageSql('a.id')} AND a.archive_deleted_at IS NULL AND a.retention_deleted_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM media_workflows w WHERE w.asset_id=a.id AND w.status<>'committed')
    AND (a.owner_id=? OR EXISTS(SELECT 1 FROM teaching_library_entries t
      JOIN authored_revisions r ON r.id=t.current_revision_id WHERE t.owner_id=? AND r.video_asset_id=a.id)))
  OR EXISTS(SELECT 1 FROM rich_text_attachments f WHERE f.media_object_id=o.id AND f.ready=1 AND f.owner_id=? AND f.media_retired_at IS NULL AND ${liveMediaUsageSql('f.id')})
)`;
const reuseArgs=user=>[user.id,user.id,user.id];
const uploadRequired=()=>({status:'upload_required'});

async function reuseVideo(env,user,item,objectId){
  const row=await getMediaWorkflow(env,user,item.workflowId);
  const body=JSON.parse(row.request_json);
  const manifest=validateContentManifest(body.manifest,{maxSize:MAX_VIDEO});
  if(body.size!==item.size || manifest.total_size!==item.size ||
    await computeContentFingerprint({totalBytes:item.size,partHashes:manifest.sha256_parts})!==item.digest)
    workflowFail('CONTENT_MISMATCH','Preflight does not match the immutable workflow manifest.',422);
  if(row.status==='committed')return workflowResult(row);
  await assertWorkflowCurrent(env,row);
  // A matching digest or MIME type does not prove the evaluated-video format
  // check ran. Keep evaluated exports on the verified multipart path until
  // that validation has durable provenance; canonical dedup still follows it.
  if(body.kind==='evaluated')return uploadRequired();
  if(!objectId || row.status!=='reserved' || row.current_upload_id)return uploadRequired();
  const now=Date.now(),assetId=uid(),token=uid();
  const receipt={workflow_id:row.id,status:'committed',asset_id:assetId,destination_key:row.destination_key,generation:row.generation};
  const authority=`EXISTS(SELECT 1 FROM media_workflows w JOIN media_destination_heads h
    ON h.destination_key=w.destination_key AND h.latest_workflow_id=w.id AND h.generation=w.generation
    WHERE w.id=? AND w.owner_id=? AND w.generation=? AND w.status='reserved'
      AND w.current_upload_id IS NULL AND w.expires_at>?)`;
  const proof=[row.id,user.id,row.generation,now];
  const done="EXISTS(SELECT 1 FROM media_workflows w WHERE w.id=? AND w.commit_token=? AND w.status='committed')";
  await env.DB.batch([
    statement(env,`INSERT INTO assets(id,owner_id,kind,media_object_id,filename,mime,size,metadata_json,created_at)
      SELECT ?,?,?,o.id,?,?,?,?,? FROM media_objects o WHERE o.id=? AND o.digest_alg=? AND o.digest=? AND o.size=?
      AND o.state='ready' AND ${reuseSource} AND ${authority}`,
      assetId,user.id,body.kind,filename(body.filename),String(body.mime||'video/mp4').split(';')[0],
      item.size,JSON.stringify(metadata(body.metadata)),now,objectId,DIGEST_ALG,item.digest,item.size,...reuseArgs(user),...proof),
    statement(env,`UPDATE media_workflows SET status='committed',asset_id=?,result_json=?,commit_token=?,updated_at=?
      WHERE id=? AND ${authority} AND EXISTS(SELECT 1 FROM assets WHERE id=? AND owner_id=? AND media_object_id=?)`,
      assetId,JSON.stringify(receipt),token,now,row.id,...proof,assetId,user.id,objectId),
    statement(env,`UPDATE media_destination_heads SET committed_workflow_id=?,committed_asset_id=?,updated_at=?
      WHERE destination_key=? AND latest_workflow_id=? AND generation=? AND ${done}`,
      row.id,assetId,now,row.destination_key,row.id,row.generation,row.id,token),
    statement(env,`UPDATE media_objects SET unreferenced_at=NULL,updated_at=? WHERE id=? AND ${done}`,now,objectId,row.id,token)
  ]);
  const latest=await getMediaWorkflow(env,user,row.id);
  return latest.status==='committed'?workflowResult(latest):uploadRequired();
}

async function reuseAttachment(env,user,item,objectId){
  const {id,filename:name,size,digest}=item;
  const existing=await first(env,`SELECT f.filename,f.size,o.digest FROM rich_text_attachments f
    JOIN media_objects o ON o.id=f.media_object_id AND o.state='ready' WHERE f.id=? AND f.owner_id=? AND f.ready=1 AND EXISTS(SELECT 1 FROM attachment_upload_generations g WHERE g.id=f.id AND g.fenced_at IS NULL AND (g.released_at IS NOT NULL OR g.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)))`,id,user.id);
  if(existing){
    if(existing.filename!==name || existing.size!==size || existing.digest!==digest)
      workflowFail('IDEMPOTENCY_CONFLICT','Attachment identity is already reserved.');
    return {id,ready:true,status:'committed'};
  }
  if(!objectId)return uploadRequired();
  const now=Date.now(),key='objects/'+uid();
  // Reserve and attach in one batch. No R2 generation is written on this path.
  // The reservation keeps existing PUT retry semantics and prevents ID reuse.
  await env.DB.batch([
    statement(env,`INSERT INTO attachment_upload_generations(id,owner_id,filename,size,digest,object_key,created_at,completed_at)
      SELECT ?,?,?,?,?,?,?,? FROM media_objects o WHERE o.id=? AND o.digest_alg=? AND o.digest=? AND o.size=?
      AND o.state='ready' AND ${reuseSource} AND NOT EXISTS(SELECT 1 FROM rich_text_attachments WHERE id=?)
      ON CONFLICT(id) DO NOTHING`,id,user.id,name,size,digest,key,now,now,objectId,DIGEST_ALG,digest,size,...reuseArgs(user),id),
    statement(env,`INSERT INTO rich_text_attachments(id,owner_id,media_object_id,filename,size,created_at,ready)
      SELECT ?,?,?,?,?,?,1 WHERE EXISTS(SELECT 1 FROM attachment_upload_generations WHERE id=? AND owner_id=? AND object_key=? AND completed_at=?)
      AND NOT EXISTS(SELECT 1 FROM rich_text_attachments WHERE id=?)`,id,user.id,objectId,name,size,now,id,user.id,key,now,id),
    statement(env,`UPDATE media_objects SET unreferenced_at=NULL,updated_at=? WHERE id=?
      AND EXISTS(SELECT 1 FROM rich_text_attachments WHERE id=? AND owner_id=? AND media_object_id=?)`,now,objectId,id,user.id,objectId)
  ]);
  const ready=await first(env,`SELECT f.id FROM rich_text_attachments f JOIN media_objects o ON o.id=f.media_object_id AND o.state='ready'
    WHERE f.id=? AND f.owner_id=? AND f.filename=? AND f.size=? AND f.ready=1 AND EXISTS(SELECT 1 FROM attachment_upload_generations g WHERE g.id=f.id AND g.fenced_at IS NULL AND (g.released_at IS NOT NULL OR g.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER))) AND o.digest_alg=? AND o.digest=?`,id,user.id,name,size,DIGEST_ALG,digest);
  return ready?{id,ready:true,status:'committed'}:uploadRequired();
}

export async function preflightMedia(env,user,items){
  if(!Array.isArray(items)||items.length<1||items.length>20)
    workflowFail('BAD_REQUEST','Supply one to twenty media intents.',400);
  for(const i of items){
    if(!i || i.digestAlg!==DIGEST_ALG || typeof i.digest!=='string' || !/^[0-9a-f]{64}$/.test(i.digest) ||
      !Number.isSafeInteger(i.size)||i.size<1 || i.size>MAX_VIDEO ||
      !(i.type==='video' && typeof i.workflowId==='string' && i.workflowId.length<=100 ||
        i.type==='attachment' && isAttachmentId(i.id) && i.size<=ATTACHMENT_MAX_BYTES &&
        typeof i.filename==='string' && i.filename.length>0 && i.filename.length<=255 &&
        !/[\x00-\x1f\x7f]/.test(i.filename)))
      workflowFail('BAD_REQUEST','Invalid media preflight intent.',400);
  }
  const hashes=[...new Set(items.map(i=>i.digest))];
  const candidates=await rows(statement(env,`SELECT o.id,o.digest,o.size,o.object_key FROM media_objects o
    WHERE o.digest_alg=? AND o.state='ready' AND o.digest IN (${hashes.map(()=>'?').join(',')}) AND ${reuseSource}`,
    DIGEST_ALG,...hashes,...reuseArgs(user)));
  const matches=new Map(candidates.map(o=>[o.digest+':'+o.size,o]));
  const results=[];
  for(const item of items){
    try{
      const candidate=matches.get(item.digest+':'+item.size);
      if(item.type==='attachment'){
        const policy=attachmentNameFailure(item.filename,item.size)||
          (candidate?await canonicalAttachmentFailure(env,item,candidate.object_key):null);
        if(policy){results.push({status:'error',code:policy.code,message:policy.message,httpStatus:policy.status});continue;}
      }
      results.push(item.type==='video'?await reuseVideo(env,user,item,candidate?.id):await reuseAttachment(env,user,item,candidate?.id));
    }catch(error){
      if(!(error instanceof HttpError))throw error;
      results.push({status:'error',code:error.code||'BAD_REQUEST',message:error.message,httpStatus:error.status});
    }
  }
  return {results};
}

async function workflowRoute(req, env, user, path) {
  if (path === '/api/media/workflows' && req.method === 'POST') {
    try {
      const {row, created} = await beginMediaWorkflow(env, user, await req.json());
      return json(workflowView(row), created ? 201 : 200);
    } catch (error) { return workflowException(error); }
  }
  const byRequest = /^\/api\/uploads\/by-request\/([^/]+)$/.exec(path);
  if (byRequest && req.method === 'GET') {
    try { return json(await findUploadByClientRequest(env, user, decodeURIComponent(byRequest[1]))); }
    catch (error) { return workflowException(error); }
  }
  const match = /^\/api\/media\/workflows\/([^/]+)(?:\/(uploads|commit))?$/.exec(path);
  if (!match) return null;
  const workflowId = decodeURIComponent(match[1]);
  try {
    if (!match[2] && req.method === 'GET') return json(workflowView(await getMediaWorkflow(env, user, workflowId)));
    if (!match[2] && req.method === 'DELETE') return json(await discardMediaWorkflow(env, user, workflowId));
    if (match[2] === 'uploads' && req.method === 'POST') {
      const {body, created} = await reserveDeferredUpload(env, user, workflowId);
      return json(body, created ? 201 : 200);
    }
    if (match[2] === 'commit' && req.method === 'POST') return json(await commitMediaWorkflow(env, user, workflowId));
    return json({error: {code: 'BAD_REQUEST', message: 'Unsupported workflow action.'}}, 405);
  } catch (error) { return workflowException(error); }
}

async function uploadRoute(req, env, user, path) {
  if (path === '/api/uploads' && req.method === 'POST') {
    const body = await req.json();
    if (body.workflow_id || body.client_request_id) {
      try {
        const workflow = body.workflow_id
          ? await getMediaWorkflow(env, user, body.workflow_id)
          : (await beginMediaWorkflow(env, user, body)).row;
        const session = await reserveDeferredUploadForWorkflow(env, user, workflow);
        return json({...session.body, workflow: workflowView(await getMediaWorkflow(env, user, workflow.id))}, session.created ? 201 : 200);
      } catch (error) { return workflowException(error); }
    }
    return json({error: {code: 'CLIENT_UPDATE_REQUIRED', message: 'A manifested v2 workflow is required.'}}, 426);
  }
  const match = path.match(/^\/api\/uploads\/([^/]+)(?:\/(complete|parts\/([0-9]+)))?$/);
  if (!match) return null;
  if (!env.VIDEOS) throw new HttpError('R2 storage is unavailable.', 503);
  const completing = match[2] === 'complete' && req.method === 'POST';
  const puttingPart = !!match[3] && req.method === 'PUT';
  let context;
  try {
    context = completing || puttingPart
      ? await getUploadContext(env, user, match[1])
      : {upload: await ownedUpload(env, user, match[1])};
  } catch (error) {
    if (error instanceof WorkflowError) return workflowException(error);
    throw error;
  }
  const {upload, deferred, workflow, head} = context;
  if (!match[2] && req.method === 'GET') {
    return json({id: upload.id, state: upload.state, kind: upload.kind, submission_id: upload.submission_id, render_key: upload.render_key, asset_id: upload.asset_id});
  }
  const multipart = env.VIDEOS.resumeMultipartUpload(upload.object_key, upload.multipart_id);
  if (puttingPart) {
    if (!deferred) throw new HttpError('A verified workflow is required.',426);
    {
      try {
        if (!workflow) workflowFail('WORKFLOW_NOT_FOUND', 'This media workflow is unavailable.', 404);
        if (workflow.current_upload_id !== upload.id || deferred.expires_at <= Date.now())
          workflowFail('UPLOAD_EXPIRED', 'This upload session expired. Reserve another session.', 409);
        await assertWorkflowCurrent(env, workflow, head);
        if (workflow.status !== 'uploading') workflowFail('WORKFLOW_NOT_READY', 'This upload is not accepting bytes.');
      } catch (error) { return workflowException(error); }
    }
    if (upload.state !== 'pending' || upload.finalization_snapshot) throw new HttpError('The upload is completing or already complete.', 409);
    const number = Number(match[3]), count = Math.ceil(upload.size / PART_SIZE);
    if (!Number.isInteger(number) || number < 1 || number > count) throw new HttpError('Invalid upload part.');
    const expected = number === count ? upload.size - (count - 1) * PART_SIZE : PART_SIZE;
    if (Number(req.headers.get('Content-Length')) !== expected) throw new HttpError('The upload part has an incorrect size.');
    const bytes = await req.arrayBuffer();
    if (bytes.byteLength !== expected) throw new HttpError('The upload was interrupted. Retry this part.');
    const digest = await hashChunk(bytes);
    const manifest = validateContentManifest(parse(workflow.content_manifest_json));
    if (manifest.sha256_parts[number - 1] !== digest)
      return json({error: {code: 'CONTENT_MISMATCH', message: 'Upload bytes differ from the frozen manifest.'}}, 422);
    if (upload.kind === 'evaluated' && number === 1 && new TextDecoder().decode(bytes.slice(4, 8)) !== 'ftyp')
      throw new HttpError('Publish requires an exported MP4.');
    const part = await multipart.uploadPart(number, bytes);
    const stored = await persistUploadPart(env, {uploadId: upload.id, workflowId: workflow.id, number, etag: part.etag, size: expected, digest});
    if (!stored.accepted) return json({error: {code: 'UPLOAD_EXPIRED', message: 'Upload session changed.'}}, 409);
    return json({...part, number, size: expected, sha256: digest});
  }
  if (completing) {
    if (!deferred) throw new HttpError('A manifested workflow is required.', 426);
    try {
      if (!workflow) workflowFail('WORKFLOW_NOT_FOUND', 'This media workflow is unavailable.', 404);
      await assertUploadSessionCurrent(env, workflow, upload.id, head);
      if (workflow.status === 'committed' || workflow.status === 'ready')
        return json({workflow_id: workflow.id, upload_id: upload.id, bytes_complete: true, asset_id: upload.asset_id});
      await assertWorkflowCurrent(env, workflow, head);
      if (deferred.expires_at <= Date.now())
        workflowFail('UPLOAD_EXPIRED', 'This upload session expired. Reserve another session.');
      if (workflow.status !== 'uploading') workflowFail('WORKFLOW_NOT_READY', 'Upload all video bytes before committing.');
      const manifest=validateContentManifest(parse(workflow.content_manifest_json));
      const verified=upload.finalization_snapshot ? [] : await rows(statement(env,'SELECT part_number,etag,size,verified_sha256,verified_at FROM upload_parts WHERE upload_id=? ORDER BY part_number',upload.id));
      const completed=await completeUploadBytes(env,upload,workflow,manifest,verified);
      return json({workflow_id: workflow.id, upload_id: upload.id, bytes_complete: true, asset_id: completed.asset_id}, 201);
    } catch (error) { return workflowException(error); }
  }
  if (!match[2] && req.method === 'DELETE') {
    if (upload.state === 'pending') {
      await run(env, "UPDATE uploads SET state='aborted' WHERE id=? AND state='pending'", upload.id);
      await multipart.abort().catch(() => {});
    }
    return json({ok: true});
  }
  throw new HttpError('Unsupported upload action.', 405);
}

export async function serveMedia(req, env, user) {
  if (!env.VIDEOS) throw new HttpError('R2 storage is unavailable.', 503);
  const id = decodeURIComponent(new URL(req.url).pathname.slice('/media/'.length));
  if (isAttachmentId(id)) return serveRichTextAttachment(req, env, user, id);
  const asset = await visibleAsset(env, user, id);
  if (!asset) throw new HttpError('This video is unavailable to this account.', 403);
  if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError('Unsupported media action.', 405);
  let range;
  if (req.method === 'GET' && req.headers.has('Range')) {
    const head = await env.VIDEOS.head(asset.object_key);
    if (!head) throw new HttpError('This video is no longer available.', 404);
    const match = req.headers.get('Range').match(/^bytes=(\d*)-(\d*)$/);
    let start, end;
    if (match && (match[1] || match[2])) {
      start = match[1] ? Number(match[1]) : Math.max(0, head.size - Number(match[2]));
      end = match[1] ? (match[2] ? Math.min(Number(match[2]), head.size - 1) : head.size - 1) : head.size - 1;
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= head.size || end < start) {
      return new Response(null, {status: 416, headers: {'Content-Range': `bytes */${head.size}`, 'Cache-Control': 'private, no-store'}});
    }
    range = {offset: start, length: end - start + 1};
  }
  const object = req.method === 'HEAD' ? await env.VIDEOS.head(asset.object_key) : await env.VIDEOS.get(asset.object_key, range ? {range} : {});
  if (!object) throw new HttpError('This video is no longer available.', 404);
  const headers = new Headers({
    'Content-Type': asset.mime,
    'Cache-Control': 'private, no-store',
    'Accept-Ranges': 'bytes',
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(asset.filename)}`,
    'ETag': object.httpEtag,
    'X-Content-Type-Options': 'nosniff'
  });
  headers.set('Content-Length', String(range?.length ?? object.size));
  if (range) headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`);
  return new Response(req.method === 'HEAD' ? null : object.body, {status: range ? 206 : 200, headers});
}

export async function handleLms(req, env, user, path) {
  const lifecycle = await handleLifecycleRoute(req, env, user, path);
  if (lifecycle) return lifecycle;

  const uploadPrefix = '/api/attachments/upload/';
  if (path.startsWith(uploadPrefix)) return uploadRichTextAttachment(req, env, user, decodeURIComponent(path.slice(uploadPrefix.length)));
  const permissionPrefix = '/api/attachments/permission/';
  if (path.startsWith(permissionPrefix)) return attachmentPermission(req, env, user, decodeURIComponent(path.slice(permissionPrefix.length)));

  if (path === '/api/lms/studio-view' && req.method === 'PUT') {
    const view = (await req.json()).view;
    if (!['teaching', 'participating'].includes(view)) throw new HttpError('Choose Teacher mode or Student mode.');
    await run(env, 'UPDATE users SET studio_view=?,onboarding_pending=0 WHERE id=?', view, user.id);
    return json({studio_view: view, onboarding_pending: false});
  }

  const cachedMediaPrefix = '/api/media/cached/';
  if (path.startsWith(cachedMediaPrefix) && req.method === 'GET') {
    const raw = path.slice(cachedMediaPrefix.length);
    const id = decodeURIComponent(raw.endsWith('/permission') ? raw.slice(0, -'/permission'.length) : raw);
    const asset = await visibleAsset(env, user, id,{allowExpired:true});
    if (!asset) throw new HttpError('This video is unavailable to this account.', 403);
    const version = new URL(req.url).searchParams.get('version') || asset.id;
    let grant = null;
    try { grant = await issueOfflineMediaGrant(env.DB, {accountId: String(user.id), assetId: asset.id, version}); }
    catch (error) { console.error('Offline media grant unavailable:', error); }
    return json({allowed: true, asset_id: asset.id, download_available: !!(asset.usage_live && asset.object_key && await env.VIDEOS?.head(asset.object_key)), digestAlg:asset.digestAlg,digest:asset.digest,size:asset.size,mime:asset.mime, ...(grant ? {grant} : {})});
  }

  if (path === '/api/media/replacement-lock' && req.method === 'GET') {
    const url = new URL(req.url);
    const kind = url.searchParams.get('kind');
    const resourceId = url.searchParams.get('id');
    if (!['library', 'asset'].includes(kind) || !resourceId) throw new HttpError('Invalid replacement lock lookup.');
    if (kind === 'library') {
      const entry = await first(env, `SELECT 1 AS found FROM workspace_states w,
        json_each(CASE WHEN json_valid(w.library_json) THEN w.library_json ELSE '[]' END) j
        WHERE w.user_id=? AND json_extract(j.value,'$.id')=? LIMIT 1`, user.id, resourceId);
      if (!entry) throw new HttpError('The Library clip is unavailable.', 404);
    } else if (kind === 'asset') {
      const asset = await first(env, 'SELECT 1 AS found FROM assets WHERE id=? AND owner_id=?', resourceId, user.id);
      if (!asset) throw new HttpError('The video is unavailable.', 404);
    }
    const destinationKey = replacementDestination(kind, resourceId, null);
    return json({replacement_not_allowed: await replacementNotAllowed(env, destinationKey), temporally_closed: false});
  }

  const libraryDelete = /^\/api\/library\/([^/]+)$/.exec(path);
  if (libraryDelete && req.method === 'DELETE') {
    return deleteLibraryEntry(env, user, decodeURIComponent(libraryDelete[1]), await req.json());
  }

  const shared = await sharedContentRoute(req, env, user, path);
  if (shared) return shared;

  const unitLibraryRoute = /^\/api\/unit-library(?:\/([^/]+))?$/.exec(path);
  if (unitLibraryRoute) {
    const entryId = unitLibraryRoute[1] ? decodeURIComponent(unitLibraryRoute[1]) : null;
    if (req.method === 'GET') {
      const entries = await rows(statement(env, 'SELECT * FROM unit_library_entries WHERE owner_id=? ORDER BY updated_at DESC,id', user.id));
      const items = entries.length ? await rows(statement(env, `SELECT i.unit_entry_id,i.position,t.id,t.library_type,t.title,t.tags_json,t.description_json,t.assignment_json,t.asset_id,t.revision,t.favorite,t.readiness,a.filename,a.mime,a.size
        FROM unit_library_items i JOIN effective_library_entries t ON t.id=i.child_entry_id LEFT JOIN assets a ON a.id=t.asset_id
        WHERE t.owner_id=? AND t.readiness='ready' AND i.unit_entry_id IN (SELECT id FROM unit_library_entries WHERE owner_id=?) ORDER BY i.unit_entry_id,i.position`, user.id, user.id)) : [];
      return json({entries: entries.map(entry => ({...entry, tags: parse(entry.tags_json), items: items.filter(item => item.unit_entry_id === entry.id).map(item => ({...item, tags: parse(item.tags_json), description: parse(item.description_json), assignment: parse(item.assignment_json)}))}))});
    }
    if (!entryId && req.method === 'POST') {
      const body = await req.json(), id = text(body.id, 100), title = text(body.title, 200), tags = Array.isArray(body.tags) ? [...new Set(body.tags.map(tag => text(tag, 60)))] : [];
      if (tags.length > 12) throw new HttpError('Choose up to 12 tags.');
      if (!Array.isArray(body.items) || body.items.length > 500) throw new HttpError('A Unit Library entry can contain up to 500 items.');
      if (!body.items.length) throw new HttpError('Choose at least one lesson or assignment.');
      const unique = [...new Set(body.items.map(item => String(item?.id || '')))];
      if (unique.length !== body.items.length || unique.some(value => !value)) throw new HttpError('Each library child can appear only once in a unit.');
      const children = unique.length ? await rows(statement(env, 'SELECT id,library_type,readiness FROM effective_library_entries WHERE owner_id=? AND id IN (SELECT value FROM json_each(?))', user.id, JSON.stringify(unique))) : [];
      if (children.length !== unique.length || children.some(child => child.readiness !== 'ready')) throw new HttpError('Wait until all Unit Library items are ready before saving.');
      const now = Date.now();
      const retry = await first(env, 'SELECT id,title,tags_json,revision FROM unit_library_entries WHERE id=? AND owner_id=?', id, user.id);
      if (retry) {
        const savedItems = await rows(statement(env, 'SELECT child_entry_id FROM unit_library_items WHERE unit_entry_id=? ORDER BY position', id));
        if (retry.title !== title || retry.tags_json !== JSON.stringify(tags) || JSON.stringify(savedItems.map(item => item.child_entry_id)) !== JSON.stringify(unique))
          throw new HttpError('This Unit Library request ID was already used for different content.', 409);
        return json({id, revision: retry.revision}, 200);
      }
      const operations = [statement(env, 'INSERT INTO unit_library_entries(id,owner_id,title,tags_json,created_at,updated_at) VALUES(?,?,?,?,?,?)', id, user.id, title, JSON.stringify(tags), now, now)];
      unique.forEach((child, position) => operations.push(statement(env, 'INSERT INTO unit_library_items(id,unit_entry_id,child_entry_id,position) VALUES(?,?,?,?)', uid(), id, child, position)));
      operations.push(statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id));
      try { await env.DB.batch(operations); } catch (error) { if (/unit_library_owner_title/i.test(String(error))) throw new HttpError('A Unit Library entry with this title already exists.', 409); throw error; }
      return json({id, revision: 1}, 201);
    }
    if (entryId && req.method === 'PATCH') {
      const body = await req.json(), current = await first(env, 'SELECT * FROM unit_library_entries WHERE id=? AND owner_id=?', entryId, user.id);
      if (!current) throw new HttpError('Unit Library entry not found.', 404);
      if (Number(body.revision) !== Number(current.revision)) throw new HttpError('This Unit Library entry changed in another window. Refresh and retry.', 409);
      const title = text(body.title ?? current.title, 200), tags = body.tags === undefined ? parse(current.tags_json) : body.tags;
      if (!Array.isArray(tags) || tags.length > 12 || tags.some(tag => typeof tag !== 'string' || tag.length > 60)) throw new HttpError('Choose up to 12 tags, each at most 60 characters.');
      const items = body.items === undefined ? null : body.items;
      if (items && (!Array.isArray(items) || items.length > 500)) throw new HttpError('A Unit Library entry can contain up to 500 items.');
      if (items && !items.length) throw new HttpError('Choose at least one lesson or assignment.');
      const operations = [statement(env, 'UPDATE unit_library_entries SET title=?,tags_json=?,favorite=COALESCE(?,favorite),revision=revision+1,updated_at=? WHERE id=? AND owner_id=? AND revision=?', title, JSON.stringify(tags), typeof body.favorite === 'boolean' ? Number(body.favorite) : null, Date.now(), entryId, user.id, current.revision)];
      if (items) {
        const ids = items.map(item => String(item?.id || ''));
        if (ids.some(id => !id) || new Set(ids).size !== ids.length) throw new HttpError('Each library child can appear only once in a unit.');
        const found = ids.length ? await rows(statement(env, 'SELECT id,readiness FROM effective_library_entries WHERE owner_id=? AND id IN (SELECT value FROM json_each(?))', user.id, JSON.stringify(ids))) : [];
        if (found.length !== ids.length || found.some(row => row.readiness !== 'ready')) throw new HttpError('Wait until all Unit Library items are ready before saving.');
        operations.push(statement(env, 'DELETE FROM unit_library_items WHERE unit_entry_id=?', entryId));
        ids.forEach((id, position) => operations.push(statement(env, 'INSERT INTO unit_library_items(id,unit_entry_id,child_entry_id,position) VALUES(?,?,?,?)', uid(), entryId, id, position)));
      }
      operations.push(statement(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id));
      try { const result = await env.DB.batch(operations); if (!changes(result[0])) throw new HttpError('This Unit Library entry changed in another window. Refresh and retry.', 409); }
      catch (error) { if (/unit_library_owner_title/i.test(String(error))) throw new HttpError('A Unit Library entry with this title already exists.', 409); throw error; }
      return json({ok: true, revision: Number(current.revision) + 1});
    }
    if (entryId && req.method === 'DELETE') {
      const result = await run(env, 'DELETE FROM unit_library_entries WHERE id=? AND owner_id=?', entryId, user.id);
      if (!changes(result)) throw new HttpError('Unit Library entry not found.', 404);
      await run(env, 'UPDATE workspace_states SET revision=revision+1 WHERE user_id=?', user.id);
      return json({ok: true});
    }
    throw new HttpError('Unsupported Unit Library operation.', 405);
  }

  if (path === '/api/health' && req.method === 'GET') return json({ok: !!env.VIDEOS, storage: 'Cloudflare R2'});
  if (path === '/api/playback-error' && req.method === 'POST') return json({ok: true});

  if(path==='/api/media/preflight' && req.method==='POST'){
    try {const body=await req.json();
      if(String(body.accountId||'')!==String(user.id))workflowFail('FORBIDDEN','Account changed.',403);
      return json(await preflightMedia(env,user,body.intents));}
    catch(error){return workflowException(error);}
  }
  if (path.startsWith('/api/media/workflows') || path.startsWith('/api/uploads/by-request/')) {
    const handled = await workflowRoute(req, env, user, path);
    if (handled) return handled;
  }
  const uploaded = await uploadRoute(req, env, user, path);
  if (uploaded) return uploaded;

  throw new HttpError('Not found.', 404);
}

export async function scheduledCleanup(env) {
  if (!env.DB) return;
  const now = Date.now();
  await run(env, 'DELETE FROM sessions WHERE expires_at<?', now);
  await run(env, 'DELETE FROM email_tokens WHERE expires_at<?', now);
  await run(env, 'DELETE FROM oauth_states WHERE expires_at<?', now);
  await run(env, 'DELETE FROM rate_limits WHERE window_start<?', now - 2 * DAY);
  try {
    await inactivateEndedClasses(env.DB, now);
  } catch (error) {
    lifecycleLog('lifecycle.class.inactivate_failed', {code: lifecycleErrorCode(error)});
  }

  try {
    const result=await runLegacyLibraryRollout(env.DB,now);
    if(result.completed||result.failed)console.log(JSON.stringify({event:'library.rollout',...result}));
  } catch(error) {
    lifecycleLog('library.rollout.failed',{code:lifecycleErrorCode(error)});
  }

  const expiredWorkflows = await rows(statement(env, "SELECT * FROM media_workflows WHERE (status IN ('reserved','uploading','ready','superseded') OR (status='committed' AND released_at IS NULL)) AND expires_at<=? LIMIT 100", now));
  for (const entry of expiredWorkflows) {
    try {
      const changed = await run(env, "UPDATE media_workflows SET status='expired',updated_at=? WHERE id=? AND (status IN ('reserved','uploading','ready','superseded') OR (status='committed' AND released_at IS NULL)) AND expires_at<=? AND current_upload_id IS ? AND generation=?", now, entry.id, now, entry.current_upload_id, entry.generation);
      if (!changes(changed)) continue;
      const upload = entry.current_upload_id && await first(env, 'SELECT * FROM uploads WHERE id=?', entry.current_upload_id);
      if (upload?.state === 'pending') {
        await run(env, "UPDATE uploads SET state='aborted' WHERE id=? AND state='pending'", upload.id);
        if (env.VIDEOS) await env.VIDEOS.resumeMultipartUpload(upload.object_key, upload.multipart_id).abort().catch(() => {});
      }

    } catch (error) { lifecycleLog('lifecycle.workflow.expiry_failed', {workflow_id: entry.id, code: lifecycleErrorCode(error)}); }
  }
  if (!env.VIDEOS) return;
  await retireDueMedia(env,now);
  await processTemporaryMediaDeletions(env);
  if(new Date(now).getUTCHours()===0)await processCanonicalMediaDeletions(env,now);
  // Keep logical records and committed receipts. Only fenced, unpromoted
  // multipart generations enter temporary cleanup.
  const stale = await rows(statement(env, `SELECT * FROM uploads u WHERE u.state IN ('pending','aborted')
    AND u.created_at<? AND NOT EXISTS(SELECT 1 FROM media_workflow_sessions s
      JOIN media_workflows w ON w.id=s.workflow_id WHERE s.upload_id=u.id
      AND w.current_upload_id=u.id AND w.status IN ('reserved','uploading','ready') AND w.expires_at>?) LIMIT 100`,now-DAY,now));
  for (const upload of stale) {
    try {
      await run(env,"UPDATE uploads SET state='aborted' WHERE id=? AND state='pending'",upload.id);
      const current=await first(env,'SELECT state FROM uploads WHERE id=?',upload.id);
      if (current?.state!=='aborted') continue;
      await env.VIDEOS.resumeMultipartUpload(upload.object_key,upload.multipart_id).abort().catch(()=>{});
      // An aborted session cannot be promoted. Queue the unique generation
      // even if R2 complete succeeded immediately before the workflow expired.
      // Canonical keys are excluded in the same D1 batch that retires the session.
      await env.DB.batch([
        statement(env,`INSERT INTO media_temporary_deletions(object_key,created_at)
          SELECT u.object_key,? FROM uploads u WHERE u.id=? AND u.state='aborted'
          AND u.object_key LIKE 'objects/%' AND NOT EXISTS(SELECT 1 FROM media_objects o WHERE o.object_key=u.object_key)
          ON CONFLICT(object_key) DO NOTHING`,now,upload.id),
        statement(env,"DELETE FROM upload_parts WHERE upload_id=? AND EXISTS(SELECT 1 FROM uploads WHERE id=? AND state='aborted')",upload.id,upload.id),
        statement(env,"DELETE FROM uploads WHERE id=? AND state='aborted'",upload.id)
      ]);
    } catch (error) { lifecycleLog('lifecycle.upload.cleanup_failed',{code:lifecycleErrorCode(error)}); }
  }
}
