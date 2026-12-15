/**
 * Protocol v2 contracts shared by browser and Cloudflare service PRs.
 * This module is intentionally pure: importing it must not activate any route.
 * Existing protocol v1 and browser-folder/local clients remain unaffected.
 */
export const LIFECYCLE_PROTOCOL_VERSION = 2;
export const LIFECYCLE_MEDIA_PART_SIZE = 10 * 1024 * 1024;
export const LIFECYCLE_ENDPOINTS = Object.freeze({
  capabilities: 'GET /api/lifecycle/capabilities',
  studentSubmit: 'POST /api/student/assignments/:id/submit',
  teacherReview: 'GET /api/teacher/reviews/:id',
  teacherDone: 'POST /api/teacher/reviews/:id/done',
  publication: 'POST /api/teacher/reviews/:id/publication',
  cancelPublication: 'POST /api/teacher/reviews/:id/publication/:publicationId/cancel',
  workspaceMetadata: 'POST /api/teacher/workspace-metadata'
});
export const LIFECYCLE_STATUSES = Object.freeze({
  submission: Object.freeze(['pending_media','ready','media_failed']),
  publication: Object.freeze(['pending','blocked','published','cancelled']),
  binding: Object.freeze(['pending','ready','failed']),
  submissionSource: Object.freeze(['manual','last_attempt','legacy']),
  reviewKind: Object.freeze(['submission','inbox'])
});
export const LIFECYCLE_ERRORS = Object.freeze({
  CLIENT_UPDATE_REQUIRED: 'CLIENT_UPDATE_REQUIRED',
  REVIEW_CONFLICT: 'REVIEW_CONFLICT',
  SOURCE_CHANGED: 'SOURCE_CHANGED',
  SUBMISSION_FINALIZED: 'SUBMISSION_FINALIZED',
  STALE_DESTINATION: 'STALE_DESTINATION',
  PUBLICATION_PENDING: 'PUBLICATION_PENDING',
  REVIEW_PUBLISHED: 'REVIEW_PUBLISHED',
  MEDIA_REFERENCE_INVALID: 'MEDIA_REFERENCE_INVALID',
  MEDIA_NOT_READY: 'MEDIA_NOT_READY',
  UPLOAD_EXPIRED: 'UPLOAD_EXPIRED',
  CONTENT_MISMATCH: 'CONTENT_MISMATCH',
  IDEMPOTENCY_KEY_REUSED: 'IDEMPOTENCY_KEY_REUSED'
});
export const LIFECYCLE_ERROR_HTTP = Object.freeze({
  CLIENT_UPDATE_REQUIRED: 426,
  REVIEW_CONFLICT: 409,
  SOURCE_CHANGED: 409,
  SUBMISSION_FINALIZED: 409,
  STALE_DESTINATION: 409,
  PUBLICATION_PENDING: 409,
  REVIEW_PUBLISHED: 409,
  MEDIA_REFERENCE_INVALID: 400,
  MEDIA_NOT_READY: 409,
  UPLOAD_EXPIRED: 409,
  CONTENT_MISMATCH: 422,
  IDEMPOTENCY_KEY_REUSED: 409
});

/** @typedef {'submission'|'inbox'} LifecycleReviewKind */
/** @typedef {'manual'|'last_attempt'|'legacy'} SubmissionIntentSource */
/** @typedef {'pending_media'|'ready'|'media_failed'} SubmissionIntentStatus */
/** @typedef {'pending'|'blocked'|'published'|'cancelled'} PublicationStatus */
/** @typedef {{version:1,part_size:number,total_size:number,sha256_parts:string[]}} ContentManifestV1 */
/** @typedef {{asset_id:string}|{workflow_id:string,workflow_generation:number,attachment_token:string}} SavedMediaReference */
/** @typedef {{protocol_version:2,client_request_id:string}} LifecycleMutationEnvelope */
/** @typedef {{id:string,assignment_id:string,student_id:string,source:SubmissionIntentSource,status:SubmissionIntentStatus,workflow_id?:string,workflow_generation?:number,selected_asset_id?:string,timed_attempt_id?:string}} SubmissionIntent */
/** @typedef {{id:string,review_kind:LifecycleReviewKind,review_id:string,source_asset_id:string,review_edit_revision:number,status:PublicationStatus,frozen_snapshot_json:string,required_bindings_json:string}} ReviewPublication */
/** @typedef {{review_kind:LifecycleReviewKind,review_id:string,reference_key:string,attachment_token:string,workflow_id?:string,workflow_generation?:number,asset_id?:string,readiness:'pending'|'ready'|'failed'}} ReviewMediaBinding */
/** @typedef {{id:string,source_asset_id:string,review_edit_revision:number,review_write_token:string,review:object,media_availability:object,publication:object}} CanonicalReview */
/** @typedef {{protocol_version:number,writes_available:boolean,required_capabilities:{manifest_sha256:boolean,persistent_uploads:boolean,single_active_tab:boolean}}} LifecycleCapabilities */
/** @typedef {{workflow_id:string,upload_id:string|null,expires_at:number,part_size:number,verified_parts:Array<{part_number:number,sha256:string}>,workflow_generation:number,committed_receipt:object|null}} LifecycleWorkflowStatus */

export class LifecycleContractError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'LifecycleContractError';
    this.code = code;
    this.status = LIFECYCLE_ERROR_HTTP[code] || 400;
  }
}
const fail = (code, message) => { throw new LifecycleContractError(code, message); };
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const cleanId = value => typeof value === 'string' && value.length > 0 && value.length <= 100 && !Array.from(value).some(character => character.charCodeAt(0) < 32);
const lowerDigest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

/** Throws rather than silently downgrading a mutation from protocol v2. */
export function validateLifecycleMutation(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || body.protocol_version !== LIFECYCLE_PROTOCOL_VERSION) {
    fail('CLIENT_UPDATE_REQUIRED','Lifecycle protocol version 2 is required.');
  }
  if (!cleanId(body.client_request_id)) {
    fail('MEDIA_REFERENCE_INVALID','A stable client_request_id (1–100 characters) is required.');
  }
  return body;
}
export function validateReviewEditRevision(value) {
  if (!Number.isSafeInteger(value) || value < 0) fail('REVIEW_CONFLICT','Expected review edit revision must be a nonnegative integer.');
  return value;
}
export function validateContentManifest(manifest, {maxSize = Infinity} = {}) {
  const invalid = () => fail('CONTENT_MISMATCH','The immutable SHA-256 media manifest is invalid.');
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)
      || manifest.version !== 1 || manifest.part_size !== LIFECYCLE_MEDIA_PART_SIZE
      || !Number.isSafeInteger(manifest.total_size) || manifest.total_size < 1
      || manifest.total_size > maxSize || !Array.isArray(manifest.sha256_parts)
      || manifest.sha256_parts.length !== Math.ceil(manifest.total_size / LIFECYCLE_MEDIA_PART_SIZE)
      || !manifest.sha256_parts.every(lowerDigest)) invalid();
  if (Object.keys(manifest).sort().join(',') !== 'part_size,sha256_parts,total_size,version') invalid();
  return manifest;
}
export function validateSavedMediaReference(reference) {
  if (!reference || typeof reference !== 'object' || Array.isArray(reference)) {
    fail('MEDIA_REFERENCE_INVALID','Media reference must be a durable asset or workflow reference.');
  }
  const hasAsset = own(reference,'asset_id');
  const hasWorkflow = own(reference,'workflow_id');
  if (hasAsset === hasWorkflow) fail('MEDIA_REFERENCE_INVALID','Provide exactly one asset or workflow reference.');
  if (hasAsset) {
    if (!cleanId(reference.asset_id) || Object.keys(reference).length !== 1) {
      fail('MEDIA_REFERENCE_INVALID','Invalid committed asset reference.');
    }
  } else if (!cleanId(reference.workflow_id) || !cleanId(reference.attachment_token)
      || !Number.isSafeInteger(reference.workflow_generation) || reference.workflow_generation < 1
      || Object.keys(reference).sort().join(',') !== 'attachment_token,workflow_generation,workflow_id') {
    fail('MEDIA_REFERENCE_INVALID','Pending attachments require a workflow, generation and attachment token.');
  }
  return reference;
}
/** Canonical JSON: insertion order never changes an operation fingerprint. */
export function canonicalLifecycleJson(value) {
  const walk = item => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return item;
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (Array.isArray(item)) return item.map(walk);
    if (item && typeof item === 'object' && (Object.getPrototypeOf(item) === Object.prototype || Object.getPrototypeOf(item) === null)) {
      const result = {};
      for (const key of Object.keys(item).sort()) {
        if (item[key] === undefined) throw new TypeError('Undefined values are not canonical JSON.');
        result[key] = walk(item[key]);
      }
      return result;
    }
    throw new TypeError('Unsupported value in canonical lifecycle JSON.');
  };
  return JSON.stringify(walk(value));
}
export async function lifecycleSha256(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  if (!(bytes instanceof Uint8Array)) throw new TypeError('SHA-256 input must be UTF-8 text or bytes.');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2,'0')).join('');
}
/** Include manifest in the immutable workflow intent and idempotency fingerprint. */
export async function lifecycleRequestFingerprint(request) {
  return lifecycleSha256(canonicalLifecycleJson(request));
}
/**
 * Hash precisely one 10 MiB part at a time. Never read the entire Blob into
 * memory; retain existing server-side maximum-size validation separately.
 * @param {Blob} blob
 * @param {{maxSize?:number,signal?:AbortSignal}} options
 * @returns {Promise<ContentManifestV1>}
 */
export async function buildContentManifest(blob, {maxSize = Infinity,signal} = {}) {
  if (!blob || !Number.isSafeInteger(blob.size) || blob.size < 1 || blob.size > maxSize
      || typeof blob.slice !== 'function') {
    fail('CONTENT_MISMATCH','Invalid media size for a version 1 manifest.');
  }
  const sha256_parts = [];
  for (let offset = 0; offset < blob.size; offset += LIFECYCLE_MEDIA_PART_SIZE) {
    if (signal?.aborted) throw signal.reason || new Error('Manifest hashing aborted.');
    const slice = blob.slice(offset,Math.min(offset + LIFECYCLE_MEDIA_PART_SIZE,blob.size));
    sha256_parts.push(await lifecycleSha256(new Uint8Array(await slice.arrayBuffer())));
  }
  return validateContentManifest({version:1,part_size:LIFECYCLE_MEDIA_PART_SIZE,total_size:blob.size,sha256_parts},{maxSize});
}
export function assertVerifiedPart(bytes, expectedSha256) {
  if (!lowerDigest(expectedSha256)) fail('CONTENT_MISMATCH','Expected part digest is missing or malformed.');
  return lifecycleSha256(bytes).then(actual => {
    if (actual !== expectedSha256) fail('CONTENT_MISMATCH','Media bytes do not match the reserved manifest.');
    return actual;
  });
}
/** The server's final Submit projection can be pending without a submissions row. */
export function projectSubmissionIntent(row) {
  if (!row || !LIFECYCLE_STATUSES.submission.includes(row.status)) {
    throw new TypeError('Invalid submission intent.');
  }
  return Object.freeze({
    id: row.id,assignment_id: row.assignment_id,student_id: row.student_id,
    source: row.source,status: row.status,media_ready: row.status === 'ready',
    playable: row.status === 'ready',
    label: row.status === 'pending_media' ? 'Submitted · video synchronizing'
      : row.status === 'media_failed' ? 'Submitted · video unavailable' : 'Submitted'
  });
}
// Content activation is versioned separately from media protocol 2.
export const CONTENT_LIFECYCLE_CONTRACTS=Object.freeze({content_lifecycle:1,assignment_submission:1,assignment_review:1,logical_deletion:1});
export function assertContentLifecycleCapabilities(caps){
  if(!caps.content_lifecycle?.active&&!caps.assignment_submission?.active)return;
  if(!caps.content_lifecycle?.active||!caps.assignment_submission?.active||
    caps.content_lifecycle.version!==CONTENT_LIFECYCLE_CONTRACTS.content_lifecycle||
    caps.assignment_submission.version!==CONTENT_LIFECYCLE_CONTRACTS.assignment_submission||
    Object.entries(CONTENT_LIFECYCLE_CONTRACTS).some(([key,version])=>caps.contracts?.[key]!==version)){
    const error=new Error('Update this tab before continuing. Recordings and pending commands on this device are retained.');
    Object.assign(error,{code:'CLIENT_UPDATE_REQUIRED',status:426});throw error;
  }
}
