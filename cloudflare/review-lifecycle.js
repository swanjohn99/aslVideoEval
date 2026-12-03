import {assertContentStatement} from './shared-content.js';
import {evaluationBundleGuard,evaluationWarning} from './accepted-bundles.js';
import {validateLibraryDescription} from './library-description.js';
// Opt-in review lifecycle service. Routes are wired by the integration PR.
// Requires the review_done_receipts, review_media_bindings and review_publications
// tables from the lifecycle foundation contract. All mutation authority is server-side.
import {createVideoLifecycleService} from './media-lifecycle-events.js';

const uid = () => crypto.randomUUID();
const stmt = (env, sql, ...values) => env.DB.prepare(sql).bind(...values);
const one = (env, sql, ...values) => stmt(env, sql, ...values).first();
const many = async (env, sql, ...values) => (await stmt(env, sql, ...values).all()).results;
const count = result => result?.meta?.changes || 0;
const tables = Object.freeze({submission: 'submissions', inbox: 'assignment_inbox_reviews'});
const failureStates = new Set(['discarded', 'superseded', 'expired', 'failed']);

export class ReviewLifecycleError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.name = 'ReviewLifecycleError';
    this.code = code;
    this.status = status;
  }
}
const reject = (code, message, status) => { throw new ReviewLifecycleError(code, message, status); };
const requireId = (value, label) => {
  if (typeof value !== 'string' || !value.trim() || value.length > 120) reject('BAD_REQUEST', 'Invalid ' + label, 400);
  return value;
};
const string = (value, max = 20000) => {
  if (typeof value !== 'string' || value.length > max) reject('BAD_REQUEST', 'Invalid review text', 400);
  return value;
};
const stable = value => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined)
      .map(key => [key, stable(value[key])])) : value;
const signature = value => JSON.stringify(stable(value));
const safeObject = value => value && typeof value === 'object' && !Array.isArray(value);
const json = value => JSON.parse(value || '{}');
const ownership = table => [
  'EXISTS (SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id',
  'JOIN classes c ON c.id=u.class_id WHERE a.id=' + table + '.assignment_id AND c.owner_id=?)'
].join(' ');
const reviewKind = kind => kind === 'student' ? 'submission' : kind;
const sourceTable = kind => tables[reviewKind(kind)] || reject('BAD_REQUEST', 'Invalid review kind', 400);

async function sourceFor(env, teacherId, reviewId, kind) {
  const table = sourceTable(kind);
  const row = await one(env, 'SELECT s.* FROM ' + table + ' s JOIN assignments a ON a.id=s.assignment_id ' +
    'JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id ' +
    'WHERE s.id=? AND c.owner_id=?', reviewId, teacherId);
  if (!row) reject('FORBIDDEN', 'Review unavailable to this teacher', 403);
  return row;
}
function cleanClip(clip, library, savedClip = null) {
  if (!safeObject(clip)) reject('BAD_REQUEST', 'Invalid clip', 400);
  const result = {};
  for (const key of ['id', 'title', 'subtitle', 'note', 'overlay', 'library_id']) {
    if(key==='library_id' && clip[key]===null)continue;
    if (clip[key] !== undefined) result[key] = string(clip[key], key === 'subtitle' || key === 'note' ? 20000 : 200);
  }
  if (clip.workflow_id !== undefined && clip.workflow_id !== null) {
    result.workflow_id = requireId(clip.workflow_id, 'workflow');
    if (!Number.isSafeInteger(clip.workflow_generation) || clip.workflow_generation < 1)
      reject('MEDIA_REFERENCE_INVALID', 'Workflow generation required', 400);
    result.workflow_generation = clip.workflow_generation;
    result.attachment_token = requireId(clip.attachment_token, 'attachment token');
    // Never persist a caller-supplied asset for a workflow. Only the resolver may bind it.
  } else {
    result.asset_id = requireId(clip.asset_id, 'clip asset');
    result.attachment_token = clip.attachment_token
      ? requireId(clip.attachment_token, 'attachment token') : result.asset_id;
  }
  // Freeze the library caption at Done, not when the later workflow resolves.
  if (result.library_id) {
    const entry = library.get(result.library_id);
    if (!entry) reject('BAD_REQUEST', 'Library clip no longer exists', 409);
    if (result.asset_id && entry.asset_id !== result.asset_id) reject('BAD_REQUEST', 'Library asset changed', 409);
    // Repeated Done keeps the previously acknowledged caption for an unchanged binding.
    const unchanged = savedClip && savedClip.library_id === result.library_id &&
      savedClip.asset_id === result.asset_id && savedClip.workflow_id === result.workflow_id &&
      savedClip.workflow_generation === result.workflow_generation &&
      savedClip.attachment_token === result.attachment_token;
    result.subtitle = result.subtitle ?? (unchanged ? savedClip.subtitle : undefined) ?? string(entry.description || '');
  }
  return result;
}
export function normalizeReview(document, libraryEntries = [], priorStatus = 'In progress', savedReview = {}) {
  if (!safeObject(document) || !Array.isArray(document.feedback) || document.feedback.length > 1000) {
    reject('BAD_REQUEST', 'Invalid review document', 400);
  }
  const library = new Map(libraryEntries.map(entry => [entry.id, entry]));
  const ids = new Set();
  const previous = new Map((savedReview.feedback || []).map(section => [section.id, section]));
  const feedback = [];
  for (const section of document.feedback) {
    if (!safeObject(section)) reject('BAD_REQUEST', 'Invalid feedback section', 400);
    const id = requireId(section.id, 'feedback id');
    if (ids.has(id)) reject('BAD_REQUEST', 'Duplicate feedback section', 400);
    ids.add(id);
    const start = Number(section.start), end = Number(section.end ?? start);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start) {
      reject('BAD_REQUEST', 'Invalid feedback timestamp', 400);
    }
    const clips = section.clips ?? [];
    if (!Array.isArray(clips) || clips.length > 1) reject('BAD_REQUEST', 'Only one clip per feedback section', 400);
    const row = {id, start, end, note: string(section.note ?? ''), private_note: string(section.private_note ?? ''),
      clips: clips.map((clip, index) => cleanClip(clip, library, previous.get(id)?.clips?.[index]))};
    for (const key of ['category', 'purpose', 'label']) if (section[key] !== undefined) row[key] = string(section[key], 200);
    if (section.buffer_seconds !== undefined) {
      if (!Number.isFinite(section.buffer_seconds) || section.buffer_seconds < 0 || section.buffer_seconds > 60)
        reject('BAD_REQUEST', 'Invalid feedback buffer', 400);
      row.buffer_seconds = section.buffer_seconds;
    }
    // Blank Done does not create an empty marker, even if the editor generated a draft ID.
    if (row.note.trim() || row.private_note.trim() || row.clips.length) feedback.push(row);
  }
  const statuses = new Set(['Unreviewed', 'In progress', 'Ready', 'Exported']);
  const candidate = document.status ?? priorStatus;
  const status = statuses.has(candidate) && candidate !== 'Unreviewed' ? candidate : 'In progress';
  const review = {status, feedback, private_note: string(document.private_note ?? '')};
  if (document.note !== undefined) review.note = string(document.note);
  if (document.correction) review.correction = cleanClip(document.correction, library, savedReview.correction);
  if (document.whole_video_correction)
    review.whole_video_correction = cleanClip(document.whole_video_correction, library, savedReview.whole_video_correction);
  if (document.deleted_feedback_ids !== undefined) {
    if (!Array.isArray(document.deleted_feedback_ids) || document.deleted_feedback_ids.length > 1000)
      reject('BAD_REQUEST','Invalid feedback deletions',400);
    review.deleted_feedback_ids=document.deleted_feedback_ids.map(id=>requireId(id,'deleted feedback id'));
  }
  return review;
}
function attachments(review) {
  const result = [];
  for (const section of review.feedback) {
    for (const clip of section.clips) result.push({slot: 'feedback:' + section.id + ':clip', clip});
  }
  if (review.correction) result.push({slot: 'correction', clip: review.correction});
  if (review.whole_video_correction) result.push({slot:'whole-video',clip:review.whole_video_correction});
  return result;
}
function publicClip(clip) {
  const keys = ['id', 'title', 'subtitle', 'note', 'overlay', 'workflow_id', 'workflow_generation', 'attachment_token', 'asset_id'];
  return Object.fromEntries(keys.filter(k => clip[k] !== undefined).map(k => [k, clip[k]]));
}
export function publicReviewSnapshot(review) {
  return {
    feedback: (review.feedback || []).map(section => {
      const keys = ['id', 'start', 'end', 'note', 'category', 'purpose', 'label', 'buffer_seconds'];
      return {...Object.fromEntries(keys.filter(k => section[k] !== undefined).map(k => [k, section[k]])),
        clips: (section.clips || []).map(publicClip)};
    }),
    ...(review.correction ? {correction: publicClip(review.correction)} : {}),
    ...(review.whole_video_correction ? {whole_video_correction:publicClip(review.whole_video_correction)} : {})
  };
}
function hasVisibleFeedback(review) {
  return (review.feedback || []).some(row => row.note?.trim() || row.clips?.length) || !!review.correction;
}
async function checkedAttachments(env, teacherId, review, revision) {
  const result = [];
  for (const {slot, clip} of attachments(review)) {
    const binding = {
      id: uid(), slot, workflow_id: null, workflow_generation: null,
      attachment_token: clip.attachment_token, asset_id: null, readiness: 'pending'
    };
    if (clip.workflow_id) {
      const w = await one(env, 'SELECT id,owner_id,kind,status,asset_id,generation FROM media_workflows WHERE id=?', clip.workflow_id);
      if (!w || w.owner_id !== teacherId || !['correction','reference'].includes(w.kind) ||
        w.generation !== clip.workflow_generation || failureStates.has(w.status))
        reject('MEDIA_REFERENCE_INVALID', 'Invalid feedback workflow or generation', 409);
      if (w.status === 'committed') {
        binding.asset_id = w.asset_id;
        binding.readiness = 'ready';
      } else {
        binding.workflow_id = w.id;
        binding.workflow_generation = w.generation;
      }
    } else {
      binding.asset_id = clip.asset_id;
      binding.readiness = 'ready';
    }
    if (binding.asset_id) {
      const asset = await one(env, "SELECT id FROM assets WHERE id=? AND owner_id=? AND kind IN ('correction','reference') " +
        'AND archived_at IS NULL AND archive_deleted_at IS NULL', binding.asset_id, teacherId);
      if (!asset) reject('MEDIA_REFERENCE_INVALID', 'Feedback asset unavailable', 409);
    }
    result.push(binding);
  }
  return result;
}
async function requestHash(value) {
  const bytes = new TextEncoder().encode(signature(value));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...hash].map(b => b.toString(16).padStart(2,'0')).join('');
}
async function acknowledgement(env, actor, requestId) {
  return one(env, 'SELECT * FROM lifecycle_operations WHERE actor_id=? AND client_request_id=?', actor, requestId);
}
function ackResult(receipt) {
  return json(receipt.acknowledgement_json);
}
async function writtenSourceGuard(env,source,kind,body){
 if(kind!=='submission'||!env.sharedContent)return null;
 const current=await one(env,'SELECT submission_revision FROM written_responses WHERE assignment_id=? AND student_id=? AND submitted_at IS NOT NULL',source.assignment_id,source.participant_id);
 const expected=body.expected_written_revision??0;
 if(expected!==(current?.submission_revision||0))reject('SOURCE_CHANGED','The submitted writing changed. Refresh the response before reviewing.',409);
 return assertContentStatement(env,'COALESCE((SELECT submission_revision FROM written_responses WHERE assignment_id=? AND student_id=? AND submitted_at IS NOT NULL),0)=?',[source.assignment_id,source.participant_id,expected]);
}
/** Legacy Done and explicit destructive cloud Save share review validation/bindings. */
export async function saveReviewDone(env, user, body) {
  const teacherId = requireId(user?.id, 'teacher');
  const reviewId = requireId(body?.submission_id, 'review id');
  const kind = reviewKind(body.kind || 'submission'), table = sourceTable(kind);
  const requestId = requireId(body.client_request_id || body.request_id, 'request id');
  const assetId = requireId(body.asset_id, 'source asset');
  const overwrite = body.overwrite === true;
  const submittedRevision = body.expected_edit_revision ?? body.expected_revision;
  if (!overwrite && (!Number.isSafeInteger(submittedRevision) || submittedRevision < 0))
    reject('BAD_REQUEST', 'Invalid expected edit revision', 400);
  const updatedAt = body.review_updated_at_ms === undefined ? Date.now() : Number(body.review_updated_at_ms);
  if (!Number.isSafeInteger(updatedAt) || updatedAt < 0 || updatedAt > 99999999999999)
    reject('BAD_REQUEST', 'Invalid review last-updated timestamp', 400);
  const fingerprint = await requestHash(overwrite
    ? {reviewId,kind,assetId,overwrite,updatedAt,document:body.review,...(body.expected_bundle_id===undefined?{}:{bundle:body.expected_bundle_id}),...(body.expected_written_revision===undefined?{}:{expectedWriting:body.expected_written_revision})}
    : {reviewId,kind,assetId,expected:submittedRevision,document:body.review,...(body.expected_bundle_id===undefined?{}:{bundle:body.expected_bundle_id}),...(body.expected_written_revision===undefined?{}:{expectedWriting:body.expected_written_revision})});
  const previous = await acknowledgement(env, teacherId, requestId);
  if (previous) {
    if (previous.operation !== 'review_done' || previous.canonical_request_sha256 !== fingerprint)
      reject('IDEMPOTENCY_KEY_REUSED', 'Client request ID reused', 409);
    const replay=ackResult(previous);
    if(overwrite)replay.workspace_revision=(await one(env,'SELECT revision FROM workspace_states WHERE user_id=?',teacherId))?.revision;
    return replay;
  }
  const source = await sourceFor(env, teacherId, reviewId, kind);
  if (source.asset_id !== assetId || (!overwrite && source.review_edit_revision !== submittedRevision))
    reject('REVIEW_CONFLICT', 'Source or review edit revision changed', 409);
  // Last-writer-wins Save intentionally ignores the previous server revision,
  // but the conditional D1 write below still fences an in-flight competing Save.
  const expected = overwrite ? source.review_edit_revision : submittedRevision;
  if (source.published) reject('REVIEW_PUBLISHED', 'Review already published', 409);
  const frozen = await one(env, "SELECT 1 FROM review_publications WHERE review_kind=? AND review_id=? AND status IN ('pending','blocked','published')",
    kind, reviewId);
  if (frozen) reject('PUBLICATION_PENDING', 'Publication freezes edits', 409);
  const state = await one(env, 'SELECT library_json FROM workspace_states WHERE user_id=?', teacherId);
  const previousReview = json(source.review_json);
  const review = normalizeReview(body.review, json(state?.library_json || '[]'),
    previousReview.status, previousReview);
  const duration = await one(env, 'SELECT metadata_json FROM assets WHERE id=?', assetId);
  if (!duration) reject('SOURCE_CHANGED', 'Source asset unavailable', 409);
  const seconds = Number(json(duration.metadata_json).duration);
  if (Number.isFinite(seconds)) for (const row of review.feedback) {
    if (row.end > seconds + .2) reject('BAD_REQUEST', 'Timestamp exceeds source video', 400);
  }
  const bindings = await checkedAttachments(env, teacherId, review, expected + 1);
  const writeToken = uid(), now = Date.now();
  const renderKey = await requestHash(publicReviewSnapshot(review));
  const lock = kind === 'submission' ? ',in_progress_locked=1' : '';
  const validWriter = 'EXISTS(SELECT 1 FROM ' + table + ' WHERE id=? AND review_write_token=? AND review_edit_revision=?)';
  const guard = [
    'UPDATE ' + table + ' SET review_json=?,review_updated_at_ms=?,review_edit_revision=review_edit_revision+1,review_write_token=?' + lock,
    ',version=version+CASE WHEN render_key<>? THEN 1 ELSE 0 END,render_key=?',
    'WHERE id=? AND asset_id=? AND review_edit_revision=? AND published=0',
    'AND ' + ownership(table),
    "AND NOT EXISTS(SELECT 1 FROM review_publications p WHERE p.review_kind=? AND p.review_id=" + table + ".id AND p.status IN ('pending','blocked','published'))",
    'AND NOT EXISTS(SELECT 1 FROM lifecycle_operations WHERE actor_id=? AND client_request_id=?)'
  ].join(' ');
  const response = {saved:true,acknowledged:true,review_id:reviewId,edit_revision:expected + 1,request_id:requestId,
    evaluation_open_until:env.contentLifecycle?await evaluationWarning(env,source.assignment_id):null};
  if (overwrite) response.review_updated_at_ms=updatedAt;
  const batch = [
    stmt(env, guard, JSON.stringify(review), updatedAt, writeToken, renderKey, renderKey, reviewId, assetId,
      expected, teacherId, kind, teacherId, requestId),
    stmt(env, 'INSERT INTO lifecycle_operations ' +
      '(actor_id,client_request_id,operation,target_kind,target_id,canonical_request_sha256,acknowledgement_json,created_at) ' +
      'SELECT ?,?,?,?,?,?,?,? WHERE ' + validWriter,
      teacherId,requestId,'review_done',kind,reviewId,fingerprint,JSON.stringify(response),now,
      reviewId,writeToken,expected + 1),
    stmt(env, 'DELETE FROM review_media_bindings WHERE review_kind=? AND review_id=? AND ' + validWriter,
      kind,reviewId,reviewId,writeToken,expected + 1)
  ];
  for (const binding of bindings) {
    batch.push(stmt(env, 'INSERT INTO review_media_bindings ' +
      '(id,review_kind,review_id,reference_key,attachment_token,workflow_id,workflow_generation,asset_id,readiness,created_at,updated_at) ' +
      'SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ' + validWriter,
      binding.id,kind,reviewId,binding.slot,binding.attachment_token,binding.workflow_id,
      binding.workflow_generation,binding.asset_id,binding.readiness,now,now,
      reviewId,writeToken,expected + 1));
  }
  batch.push(stmt(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND ' + validWriter,
    teacherId,reviewId,writeToken,expected + 1));
  if (kind === 'submission') batch.push(createVideoLifecycleService(env).reviewLockStatement({
    reviewId,assetId,triggeredBy:teacherId,triggerKind:'review_done',stamp:now,
    writeToken,revision:expected + 1
  }));
  const writingGuard=await writtenSourceGuard(env,source,kind,body);
  if(writingGuard)batch.push(writingGuard,stmt(env,'DELETE FROM content_transition_guards'));
  if(env.contentLifecycle&&kind==='submission')batch.push(await evaluationBundleGuard(env,source.assignment_id,source.participant_id,body),stmt(env,'DELETE FROM content_transition_guards'));
  const results = await env.DB.batch(batch);
  if (!count(results[0])) {
    const replay = await acknowledgement(env, teacherId, requestId);
    if (replay && replay.operation === 'review_done' && replay.canonical_request_sha256 === fingerprint)
      return ackResult(replay);
    reject('REVIEW_CONFLICT', 'Review changed or publication froze edits', 409);
  }
  const saved = await acknowledgement(env, teacherId, requestId);
  if (!saved || saved.canonical_request_sha256 !== fingerprint)
    reject('SAVE_UNCERTAIN', 'Unable to confirm Done acknowledgement', 503);
  const receipt=ackResult(saved);
  if(overwrite)receipt.workspace_revision=(await one(env,'SELECT revision FROM workspace_states WHERE user_id=?',teacherId))?.revision;
  return receipt;
}


/** First local Done locks student replacement without prematurely saving feedback. */
export async function markReviewStarted(env,user,body) {
  const teacherId=requireId(user?.id,'teacher');
  const reviewId=requireId(body?.submission_id,'review id');
  const kind=reviewKind(body.kind||'submission'),table=sourceTable(kind);
  const assetId=requireId(body.asset_id,'source asset');
  const source=await sourceFor(env,teacherId,reviewId,kind);
  if(source.asset_id!==assetId)reject('SOURCE_CHANGED','Source video changed',409);
  if(source.published)reject('REVIEW_PUBLISHED','Review already published',409);
  if(kind==='inbox')return {started:true,review_id:reviewId};
  const frozen=await one(env,"SELECT 1 FROM review_publications WHERE review_kind=? AND review_id=? AND status IN ('pending','blocked','published')",kind,reviewId);
  if(frozen)reject('PUBLICATION_PENDING','Publication freezes edits',409);
  const writingGuard=await writtenSourceGuard(env,source,kind,body);
  const bundleGuard=env.contentLifecycle?await evaluationBundleGuard(env,source.assignment_id,source.participant_id,body):null;
  const results=await env.DB.batch([
    stmt(env,'UPDATE submissions SET in_progress_locked=1 WHERE id=? AND asset_id=? AND published=0 AND '+ownership('submissions'),
      reviewId,assetId,teacherId),
    createVideoLifecycleService(env).reviewLockStatement({reviewId,assetId,triggeredBy:teacherId,triggerKind:'review_started'}),
    ...(writingGuard?[writingGuard,stmt(env,'DELETE FROM content_transition_guards')]:[]),
    ...(bundleGuard?[bundleGuard,stmt(env,'DELETE FROM content_transition_guards')]:[])
  ]);
  if(!count(results[0]))reject('SOURCE_CHANGED','The student replaced this video. Reload the review.',409);
  return {started:true,review_id:reviewId,evaluation_open_until:env.contentLifecycle?await evaluationWarning(env,source.assignment_id):null};
}

/** Resolver may run after Done, upload commit, publication creation, or cron.
 * Foundation storage uses either a workflow OR a ready asset, never both. */
export async function resolveReviewMedia(env, {workflowId = null} = {}) {
  const pending = await many(env, 'SELECT b.* FROM review_media_bindings b ' +
    "WHERE b.readiness='pending' AND b.workflow_id IS NOT NULL " +
    (workflowId ? 'AND b.workflow_id=?' : ''), ...(workflowId ? [workflowId] : []));
  let resolved = 0, blocked = 0;
  for (const binding of pending) {
    const w = await one(env, 'SELECT id,owner_id,kind,status,asset_id,generation FROM media_workflows WHERE id=?',
      binding.workflow_id);
    if (!w || w.generation !== binding.workflow_generation || failureStates.has(w.status)) {
      const fail = await env.DB.batch([stmt(env, 'UPDATE review_media_bindings ' +
        "SET readiness='failed',error_code=?,updated_at=? WHERE id=? " +
        "AND workflow_id=? AND attachment_token=? AND readiness='pending'",
        'MEDIA_FAILED',Date.now(),binding.id,binding.workflow_id,binding.attachment_token)]);
      blocked += count(fail[0]);
      continue;
    }
    if (w.status !== 'committed' || !w.asset_id) continue;
    const sourceTableName = sourceTable(binding.review_kind);
    const result = await env.DB.batch([stmt(env, 'UPDATE review_media_bindings ' +
      "SET asset_id=?,workflow_id=NULL,workflow_generation=NULL,readiness='ready',error_code=NULL,updated_at=? " +
      'WHERE id=? AND workflow_id=? AND workflow_generation=? AND attachment_token=? ' +
      "AND readiness='pending' AND EXISTS (SELECT 1 FROM " + sourceTableName + ' s ' +
      'JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id ' +
      'JOIN classes c ON c.id=u.class_id WHERE s.id=review_media_bindings.review_id AND c.owner_id=?) ' +
      "AND EXISTS(SELECT 1 FROM assets WHERE id=? AND owner_id=? AND kind IN ('correction','reference') " +
      'AND archived_at IS NULL AND archive_deleted_at IS NULL)',
      w.asset_id,Date.now(),binding.id,binding.workflow_id,binding.workflow_generation,
      binding.attachment_token,w.owner_id,w.asset_id,w.owner_id)]);
    resolved += count(result[0]);
  }
  return {resolved,blocked};
}
export async function projectReviewMedia(env, kind, reviewId) {
  const actualKind = reviewKind(kind);
  sourceTable(actualKind);
  return many(env, 'SELECT reference_key AS slot_key,workflow_id,workflow_generation,attachment_token,' +
    'asset_id,readiness AS state FROM review_media_bindings WHERE review_kind=? AND review_id=? ' +
    'ORDER BY reference_key', actualKind, requireId(reviewId,'review id'));
}
async function publicationFor(env, user, id) {
  const pub = await one(env, 'SELECT * FROM review_publications WHERE id=?', id);
  if (!pub) reject('FORBIDDEN','Publication unavailable',403);
  await sourceFor(env,user.id,pub.review_id,pub.review_kind);
  return pub;
}
function bindingRequirements(snapshot) {
  return attachments(snapshot).map(({slot,clip}) => ({
    slot,attachment_token:clip.attachment_token,
    workflow_id:clip.workflow_id || null,
    workflow_generation:clip.workflow_generation ?? null,
    asset_id:clip.workflow_id ? null : clip.asset_id
  }));
}
function bindingsReadySQL() {
  return 'NOT EXISTS(SELECT 1 FROM json_each(review_publications.required_bindings_json) req ' +
    'WHERE NOT EXISTS(SELECT 1 FROM review_media_bindings b WHERE b.review_kind=review_publications.review_kind ' +
    "AND b.review_id=review_publications.review_id AND b.reference_key=json_extract(req.value,'$.slot') " +
    "AND b.attachment_token=json_extract(req.value,'$.attachment_token') AND b.readiness='ready' " +
    'AND b.workflow_id IS NULL AND b.asset_id IS NOT NULL ' +
    'AND EXISTS(SELECT 1 FROM assets asset JOIN assignments a ON a.id=(SELECT assignment_id FROM submissions ' +
    'WHERE id=review_publications.review_id AND review_publications.review_kind=\'submission\' ' +
    'UNION ALL SELECT assignment_id FROM assignment_inbox_reviews ' +
    'WHERE id=review_publications.review_id AND review_publications.review_kind=\'inbox\') ' +
    'JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id ' +
    'WHERE asset.id=b.asset_id AND asset.owner_id=c.owner_id AND asset.kind IN (\'correction\',\'reference\') ' +
    'AND asset.archived_at IS NULL AND asset.archive_deleted_at IS NULL) ' +
    "AND ((json_extract(req.value,'$.workflow_id') IS NULL AND b.asset_id=json_extract(req.value,'$.asset_id')) " +
    "OR (json_extract(req.value,'$.workflow_id') IS NOT NULL AND EXISTS(SELECT 1 FROM media_workflows w " +
    "WHERE w.id=json_extract(req.value,'$.workflow_id') " +
    "AND w.generation=json_extract(req.value,'$.workflow_generation') AND w.status='committed' " +
    'AND w.asset_id=b.asset_id)))))';
}
/** Snapshot and enqueue publication in a transactional batch; no R2 work occurs here. */
export async function createReviewPublication(env,user,body) {
  const teacherId=requireId(user?.id,'teacher');
  const reviewId=requireId(body?.submission_id,'review id');
  const kind=reviewKind(body.kind || 'submission'),table=sourceTable(kind);
  const publicationId=requireId(body.publication_id,'publication id');
  const clientId=requireId(body.client_request_id || publicationId,'client request ID');
  const assetId=requireId(body.asset_id,'source asset'),revision=body.edit_revision;
  if (!Number.isSafeInteger(revision) || revision < 1)
    reject('BAD_REQUEST','Done acknowledgement required',400);
  const fingerprint=await requestHash({kind,reviewId,publicationId,assetId,revision});
  const old=await acknowledgement(env,teacherId,clientId);
  if (old) {
    if(old.operation!=='review_publish' || old.canonical_request_sha256!==fingerprint)
      reject('IDEMPOTENCY_KEY_REUSED','Request ID reused',409);
    return ackResult(old);
  }
  const source=await sourceFor(env,teacherId,reviewId,kind);
  if(source.asset_id!==assetId || source.review_edit_revision!==revision || source.published)
    reject('REVIEW_CONFLICT','Review changed before publication',409);
  const ack=await one(env,"SELECT 1 FROM lifecycle_operations WHERE actor_id=? AND operation='review_done' " +
    'AND target_kind=? AND target_id=? AND ' +
    "json_extract(acknowledgement_json,'$.edit_revision')=?",
    teacherId,kind,reviewId,revision);
  if(!ack) reject('UNSAVED_REVIEW','Press Done before Publish',409);
  const saved=json(source.review_json);
  if(!hasVisibleFeedback(saved) || saved.feedback?.some(row => !row.note?.trim() && !row.clips?.length))
    reject('INCOMPLETE_REVIEW','Student-visible feedback required',409);
  const snapshot=publicReviewSnapshot(saved),requirements=bindingRequirements(snapshot);
  const now=Date.now();
  const response={publication_id:publicationId,status:'pending',http_status:202};
  const batch=await env.DB.batch([
    stmt(env,'INSERT INTO review_publications ' +
      '(id,review_kind,review_id,client_request_id,source_asset_id,review_edit_revision,' +
      'frozen_snapshot_json,required_bindings_json,status,created_at,updated_at) ' +
      'SELECT ?,?,?,?,?,?,?,?,?,?,? FROM ' + table + ' WHERE id=? AND asset_id=? AND review_edit_revision=? ' +
      'AND published=0 AND ' + ownership(table) +
      " AND NOT EXISTS(SELECT 1 FROM review_publications p WHERE p.review_kind=? AND p.review_id=? AND p.status IN ('pending','blocked'))",
      publicationId,kind,reviewId,clientId,assetId,revision,JSON.stringify(snapshot),
      JSON.stringify(requirements),'pending',now,now,reviewId,assetId,revision,teacherId,kind,reviewId),
    stmt(env,'INSERT INTO lifecycle_operations ' +
      '(actor_id,client_request_id,operation,target_kind,target_id,canonical_request_sha256,acknowledgement_json,created_at) ' +
      'SELECT ?,?,?,?,?,?,?,? WHERE changes()=1',
      teacherId,clientId,'review_publish',kind,reviewId,fingerprint,JSON.stringify(response),now),
    stmt(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND EXISTS ' +
      '(SELECT 1 FROM lifecycle_operations WHERE actor_id=? AND client_request_id=? ' +
      "AND operation='review_publish')",teacherId,teacherId,clientId)
  ]);
  if(!count(batch[0])) {
    const replay=await acknowledgement(env,teacherId,clientId);
    if(replay && replay.operation==='review_publish' && replay.canonical_request_sha256===fingerprint)
      return ackResult(replay);
    reject('PUBLICATION_PENDING','Review changed or another publication is waiting',409);
  }
  await resolveReviewMedia(env);
  const finished=await finalizeReviewPublication(env,user,publicationId);
  // For synchronous completion, the original acknowledgement is 200 Published.
  if(finished.status==='published') {
    const final={publication_id:publicationId,status:'published',http_status:200};
    await env.DB.batch([stmt(env,
      "UPDATE lifecycle_operations SET acknowledgement_json=? WHERE actor_id=? AND client_request_id=? AND operation='review_publish'",
      JSON.stringify(final),teacherId,clientId)]);
    return final;
  }
  return response;
}
export async function finalizeReviewPublication(env,user,publicationId) {
  const pub=await publicationFor(env,user,requireId(publicationId,'publication id'));
  if(pub.status!=='pending')return {publication_id:pub.id,status:pub.status,http_status:200};
  const reqs=JSON.parse(pub.required_bindings_json || '[]');
  const entries=await projectReviewMedia(env,pub.review_kind,pub.review_id);
  for(const required of reqs) {
    const b=entries.find(row=>row.slot_key===required.slot &&
      row.attachment_token===required.attachment_token);
    let failed=!b || b.state==='failed';
    if(b && required.workflow_id) {
      const w=await one(env,'SELECT status,generation,asset_id FROM media_workflows WHERE id=?',required.workflow_id);
      failed=failed || !w || failureStates.has(w.status) || w.generation!==required.workflow_generation;
    }
    if(failed) {
      const now=Date.now();
      const marked=await env.DB.batch([
        stmt(env,"UPDATE review_publications SET status='blocked',failure_code=?,updated_at=? " +
          "WHERE id=? AND status='pending'",'MEDIA_FAILED',now,pub.id),
        stmt(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND changes()=1',user.id)
      ]);
      const newState=count(marked[0])?'blocked':(await one(env,'SELECT status FROM review_publications WHERE id=?',pub.id)).status;
      return {publication_id:pub.id,status:newState,http_status:200};
    }
  }
  const table=sourceTable(pub.review_kind),now=Date.now();
  const updated=await env.DB.batch([
    stmt(env,"UPDATE review_publications SET status='published',published_at=?,updated_at=? " +
      "WHERE id=? AND status='pending' AND " + bindingsReadySQL() +
      ' AND EXISTS(SELECT 1 FROM ' + table + ' s JOIN assignments a ON a.id=s.assignment_id ' +
      'JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id ' +
      'WHERE s.id=review_publications.review_id AND c.owner_id=? ' +
      'AND s.asset_id=review_publications.source_asset_id ' +
      'AND s.review_edit_revision=review_publications.review_edit_revision AND s.published=0 ' +
      'AND EXISTS(SELECT 1 FROM assets src WHERE src.id=s.asset_id ' +
      'AND src.archived_at IS NULL AND src.archive_deleted_at IS NULL))',
      now,now,pub.id,user.id),
    stmt(env,'UPDATE ' + table + ' SET published=1,submission_locked=1,publish_id=?,published_at=?,version=version+1 ' +
      'WHERE id=? AND asset_id=? AND review_edit_revision=? AND published=0 ' +
      "AND EXISTS(SELECT 1 FROM review_publications WHERE id=? AND status='published')",
      pub.id,now,pub.review_id,pub.source_asset_id,pub.review_edit_revision,pub.id),
    stmt(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND changes()=1',user.id)
  ]);
  if(count(updated[0])!==count(updated[1]))
    reject('PUBLICATION_CONFLICT','Concurrent review/publication state change',409);
  const state=(await one(env,'SELECT status FROM review_publications WHERE id=?',pub.id)).status;
  return {publication_id:pub.id,status:state,http_status:state==='pending'?202:200};
}
export async function cancelReviewPublication(env,user,publicationId) {
  const pub=await publicationFor(env,user,requireId(publicationId,'publication id'));
  const now=Date.now();
  const changed=await env.DB.batch([
    stmt(env,"UPDATE review_publications SET status='cancelled',cancelled_at=?,updated_at=? " +
      "WHERE id=? AND status IN ('pending','blocked')",now,now,pub.id),
    stmt(env,'UPDATE workspace_states SET revision=revision+1 WHERE user_id=? AND changes()=1',user.id)
  ]);
  const fresh=await one(env,'SELECT status FROM review_publications WHERE id=?',pub.id);
  return {publication_id:pub.id,status:fresh.status,cancelled:!!count(changed[0])};
}
export async function reconcileReviewPublications(env,user,{limit=100}={}) {
  const pending=await many(env,"SELECT p.id FROM review_publications p WHERE p.status='pending' " +
    "AND ((p.review_kind='submission' AND EXISTS(SELECT 1 FROM submissions s " +
    'JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id ' +
    'JOIN classes c ON c.id=u.class_id WHERE s.id=p.review_id AND c.owner_id=?)) ' +
    "OR (p.review_kind='inbox' AND EXISTS(SELECT 1 FROM assignment_inbox_reviews s " +
    'JOIN assignments a ON a.id=s.assignment_id JOIN units u ON u.id=a.unit_id ' +
    'JOIN classes c ON c.id=u.class_id WHERE s.id=p.review_id AND c.owner_id=?))) ' +
    'ORDER BY p.created_at LIMIT ?',user.id,user.id,Math.min(Math.max(1,limit),500));
  await resolveReviewMedia(env);
  const results=[];
  for(const row of pending)results.push(await finalizeReviewPublication(env,user,row.id));
  return results;
}
/** Metadata-only /api/state write replacement. Feedback in the payload is ignored. */
export async function saveWorkspaceMetadata(env, user, body) {
  const teacherId = requireId(user?.id, 'teacher'), state = body?.state;
  if (!safeObject(state) || !Array.isArray(state.library) || state.library.length > 5000 ||
    !safeObject(state.session ?? {})) reject('BAD_REQUEST', 'Invalid workspace metadata', 400);
  if (!Number.isSafeInteger(body.revision) || body.revision < 0)
    reject('BAD_REQUEST', 'Invalid workspace revision', 400);
  const bytes = JSON.stringify({library: state.library, session: state.session ?? {}});
  if (new TextEncoder().encode(bytes).length > 800000) reject('BAD_REQUEST', 'Workspace metadata too large', 400);
  if (state.assignments !== undefined) {
    if (!Array.isArray(state.assignments)) reject('BAD_REQUEST', 'Invalid assignments', 400);
    for (const assignment of state.assignments) {
      const owned = await one(env, 'SELECT 1 FROM assignments a JOIN units u ON u.id=a.unit_id ' +
        'JOIN classes c ON c.id=u.class_id WHERE a.id=? AND c.owner_id=?', assignment.id, teacherId);
      if (!owned) reject('FORBIDDEN', 'Cannot edit another teacher assignment', 403);
    }
  }
  for (const entry of state.library) {
    requireId(entry.id, 'library entry');
    string(entry.title, 200); string(entry.description ?? '');
    const rich=entry.rich_description===undefined?null:
      validateLibraryDescription(entry.rich_description,message=>{reject('BAD_REQUEST',message,400);});
    if(!entry.asset_id&&rich?.hasContent)continue;
    const valid = await one(env, "SELECT 1 FROM assets a WHERE a.id=? AND a.owner_id=? AND a.kind IN ('correction','reference') " +
      'AND a.archived_at IS NULL AND a.archive_deleted_at IS NULL ' +
      "AND NOT EXISTS (SELECT 1 FROM media_workflows w WHERE w.asset_id=a.id AND w.status<>'committed')",
      entry.asset_id, teacherId);
    if (!valid) reject('MEDIA_UNAVAILABLE', 'Library video unavailable', 403);
  }
  const library=JSON.stringify(state.library),session=JSON.stringify(state.session ?? {});
  const token = uid(), result = await env.DB.batch([stmt(env,
    'UPDATE workspace_states SET revision=revision+1,library_json=?,session_json=?,write_token=? ' +
    'WHERE user_id=? AND revision=? AND (library_json IS NOT ? OR session_json IS NOT ?)',
    library,session,token,teacherId,body.revision,library,session)]);
  if (!count(result[0])) {
    // A stale revision is still a conflict, even if the data happens to match.
    const same=await one(env,'SELECT revision FROM workspace_states WHERE user_id=? AND revision=? AND library_json IS ? AND session_json IS ?',teacherId,body.revision,library,session);
    if(!same)reject('STALE_WORKSPACE', 'Workspace revision changed', 409);
    return {revision:same.revision};
  }
  return {revision: body.revision + 1};
}
