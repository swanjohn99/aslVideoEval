/**
 * Server-side, route-independent media integrity and recovery controller.
 *
 * This module deliberately does not register routes or start student attempts.
 * PR9 supplies an authenticated adapter for the repository contract below and
 * wires it into multipart handling and scheduled cleanup. All acknowledgements
 * MUST be conditional DB writes: a prior read or an R2 multipart handle is not
 * evidence that the session fence remains valid.
 *
 * Repository contract (all mutating operations must be atomic and fenced):
 *   getWorkflow(id), getSession(id), isCurrentSession({workflowId,sessionId,fence}),
 *   getVerifiedParts(sessionId), acknowledgePart({workflowId,sessionId,fence,...}),
 *   acknowledgeCompletion({workflowId,sessionId,fence,assetId}),
 *   claimRenewal({workflowId,sessionId,fence,claimId}),
 *   installRenewal({workflowId,sessionId,fence,claimId,newSession,resetProgress:true}),
 *   releaseRenewal({workflowId,claimId}), getReferences({workflowId,assetId}),
 *   expireIfUnreferenced({workflowId,now}),
 *   claimCleanupIfUnreferenced({kind,id,workflowId,assetId,objectKey,now}).
 *
 * Session fields: id, workflowId, fence, expiresAt, objectKey, r2UploadId,
 * assetId, mime. Workflow fields: id, destinationKey, generation, status,
 * expiresAt, manifest, currentSessionId, [finalIntent], [assetId].
 * Storage contract: resumeMultipartUpload(key, r2UploadId),
 * createMultipartUpload(key, {httpMetadata}), head(key), delete(key).
 *
 * The PR1 database contracts must persist verified (number,size,sha256,etag)
 * rows with the *session ID* and fence, rather than trusting R2's listParts.
 */

export class MediaRecoveryError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.name = 'MediaRecoveryError';
    this.code = code;
    this.status = status;
  }
}

const fail = (code, message, status) => { throw new MediaRecoveryError(code, message, status); };
const isInt = n => Number.isSafeInteger(n) && n > 0;
const terminalReferenceStates = new Set(['removed', 'reset', 'discarded', 'resolved']);
const protectedReferenceKinds = new Set(['final_submission', 'saved_feedback', 'queued_publication']);
const removableKinds = new Set(['workflow', 'multipart', 'asset', 'grant', 'receipt', 'object']);
const continuationActions = new Set(['upload-part', 'complete', 'renew', 'resume']);

function normalizeSha(value) {
  const digest = String(value || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(digest)) fail('MANIFEST_INVALID', 'Every part requires a SHA-256 hex digest.', 400);
  return digest;
}

/** Validate a server-stored manifest, never a newly supplied completion list. */
export function canonicalManifest(source) {
  const raw = source?.manifest ?? source;
  if (!raw || !Array.isArray(raw.parts) || raw.parts.length === 0)
    fail('MANIFEST_REQUIRED', 'A server-stored part manifest is required.', 400);
  if (!isInt(raw.size)) fail('MANIFEST_INVALID', 'Invalid total media size.', 400);
  const parts = raw.parts.map(part => ({
    number: part.number ?? part.part_number,
    size: part.size,
    sha256: normalizeSha(part.sha256),
  }));
  let sum = 0;
  for (let index = 0; index < parts.length; index++) {
    if (parts[index].number !== index + 1 || !isInt(parts[index].size))
      fail('MANIFEST_INVALID', 'Parts must be unique, contiguous, and have positive sizes.', 400);
    sum += parts[index].size;
    if (!Number.isSafeInteger(sum)) fail('MANIFEST_INVALID', 'Manifest size overflow.', 400);
  }
  if (sum !== raw.size) fail('MANIFEST_INVALID', 'Part sizes do not match the total size.', 400);
  return Object.freeze({size: raw.size, parts: Object.freeze(parts.map(p => Object.freeze(p)))});
}

function bytesOf(value) {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  fail('BAD_PART', 'Upload bytes must be an ArrayBuffer or typed array.', 400);
}

async function digestHex(bytes) {
  if (!globalThis.crypto?.subtle) fail('HASH_UNAVAILABLE', 'SHA-256 is unavailable on this server.', 503);
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
}

/** Returns true only for live references that require recovery protection. */
export function isRetentionProtected(references) {
  if (!Array.isArray(references)) fail('REFERENCE_CHECK_UNAVAILABLE', 'Media references could not be checked.', 503);
  return references.some(ref => protectedReferenceKinds.has(ref?.kind) &&
    !terminalReferenceStates.has(ref.state));
}

/** A final intent is a one-way lock on the selected workflow and generation. */
export function assertFinalIntentAllows(workflow, action) {
  const intent = workflow?.finalIntent;
  if (!intent || !['accepted', 'pending_media', 'ready', 'reviewing'].includes(intent.status)) return;
  if (!continuationActions.has(action) || intent.workflowId !== workflow.id ||
      intent.generation !== workflow.generation)
    fail('FINAL_INTENT_LOCKED', 'Only the selected recording may continue after Submit.');
}

/** Legacy pending uploads may not be finalized before immutable media exists. */
export function legacyFinalizationDecision({immutableAssetReady = false, localBlobAvailable = false} = {}) {
  if (immutableAssetReady) return {action: 'adopt-ready', bytes_complete: true};
  if (localBlobAvailable) return {action: 'new-manifested-workflow', requires_local_blob: true};
  fail('LEGACY_LOCAL_RECOVERY_REQUIRED',
    'An unverified legacy upload cannot be finalized. Recover its local video and start a manifested workflow.');
}

/**
 * A small controller which has no dependency on the central API router.
 * All auth checks occur at route dispatch; DB compare-and-swap is still needed
 * at every mutation to prevent stale writes and lost-response races.
 */
export function createMediaRecoveryService({repository, storage, now = Date.now, sessionTtlMs = 86_400_000,
  hash = digestHex, newId = () => crypto.randomUUID()} = {}) {
  if (!repository || !storage) throw new TypeError('repository and storage are required');
  if (!isInt(sessionTtlMs)) throw new TypeError('sessionTtlMs must be positive');

  async function load(workflowId, sessionId, action, {allowExpiredSession = false} = {}) {
    const workflow = await repository.getWorkflow(workflowId);
    const session = await repository.getSession(sessionId);
    if (!workflow || !session || session.workflowId !== workflowId)
      fail('UPLOAD_NOT_FOUND', 'Upload session not found.', 404);
    assertFinalIntentAllows(workflow, action);
    if (workflow.status === 'discarded' || workflow.status === 'superseded')
      fail('STALE_DESTINATION', 'This workflow no longer owns its destination.');
    if (workflow.currentSessionId !== sessionId ||
        !await repository.isCurrentSession({workflowId, sessionId, fence: session.fence}))
      fail('UPLOAD_EXPIRED', 'An upload renewal replaced this session.');
    const references = await repository.getReferences({workflowId, assetId: workflow.assetId || session.assetId});
    if (workflow.expiresAt <= now() && !isRetentionProtected(references))
      fail('WORKFLOW_EXPIRED', 'This draft expired; recover its local Blob into a new workflow.', 410);
    if (!allowExpiredSession && session.expiresAt <= now())
      fail('UPLOAD_EXPIRED', 'Upload session expired; renew it under the same workflow.');
    return {workflow, session, manifest: canonicalManifest(workflow.manifest)};
  }

  async function getResumeState({workflowId, sessionId}) {
    let loaded;
    try { loaded = await load(workflowId, sessionId, 'resume', {allowExpiredSession: true}); }
    catch (error) {
      if (error.code !== 'WORKFLOW_EXPIRED') throw error;
      const workflow = await repository.getWorkflow(workflowId);
      return {workflow_id: workflowId, upload_id: null, bytes_complete: false,
        status: 'local-recovery-required', verified_parts: [],
        recovery: {action: 'create-new-manifested-workflow', requires_local_blob: true,
          destination_key: workflow?.destinationKey ?? null}};
    }
    const {workflow, session, manifest} = loaded;
    const bytesComplete = ['ready', 'committed'].includes(workflow.status) &&
      Boolean(workflow.assetId) && session.completed === true;
    const expired = session.expiresAt <= now() && !bytesComplete;
    const verified = expired ? [] : await repository.getVerifiedParts(sessionId);
    const accepted = new Map();
    for (const part of verified) {
      const expected = manifest.parts[part.number - 1];
      if (!expected || accepted.has(part.number) || expected.size !== part.size ||
          expected.sha256 !== part.sha256 || !part.etag)
        fail('PART_RECEIPT_INVALID', 'Stored part receipts do not match the manifest.');
      accepted.set(part.number, {number: part.number, size: part.size, sha256: part.sha256, etag: part.etag});
    }
    const firstMissing = manifest.parts.find(p => !accepted.has(p.number));
    return {workflow_id: workflowId, upload_id: sessionId, session_fence: session.fence,
      status: bytesComplete ? 'ready' : expired ? 'renew-required' : workflow.status,
      bytes_complete: bytesComplete, asset_id: bytesComplete ? workflow.assetId : null,
      expires_at: session.expiresAt, verified_parts: [...accepted.values()].sort((a,b) => a.number-b.number),
      next_part: expired ? 1 : (firstMissing?.number ?? null), can_renew: expired};
  }

  async function verifyAndUploadPart({workflowId, sessionId, number, bytes}) {
    const {workflow, session, manifest} = await load(workflowId, sessionId, 'upload-part');
    if (workflow.status !== 'uploading') fail('UPLOAD_NOT_ACTIVE', 'This upload is not accepting parts.');
    if (!isInt(number) || number > manifest.parts.length) fail('PART_INVALID', 'Unknown part number.', 400);
    const part = manifest.parts[number - 1];
    const data = bytesOf(bytes);
    if (data.byteLength !== part.size) fail('PART_SIZE_MISMATCH', 'Part length differs from the manifest.', 400);
    const actual = await hash(data);
    if (actual !== part.sha256) fail('PART_HASH_MISMATCH', 'Part SHA-256 differs from the manifest.', 400);
    const verified = await repository.getVerifiedParts(sessionId);
    const existing = verified.find(p => p.number === number);
    if (existing && (existing.sha256 !== actual || existing.size !== part.size))
      fail('PART_RECEIPT_INVALID', 'This part has a conflicting verified receipt.');
    if (!existing) {
      // R2's resumable handle does not verify the session: load checks the
      // current fence before I/O, and acknowledgePart CAS checks it afterwards.
      const handle = storage.resumeMultipartUpload(session.objectKey, session.r2UploadId);
      const uploaded = await handle.uploadPart(number, data);
      if (!uploaded?.etag) fail('R2_PART_UNVERIFIED', 'R2 did not return a part ETag.', 503);
      const accepted = await repository.acknowledgePart({workflowId, sessionId, fence: session.fence,
        number, size: part.size, sha256: actual, etag: uploaded.etag});
      if (!accepted) fail('UPLOAD_EXPIRED', 'The upload session was renewed during part upload.');
    } else if (!await repository.isCurrentSession({workflowId, sessionId, fence: session.fence})) {
      fail('UPLOAD_EXPIRED', 'The upload session was renewed.');
    }
    return getResumeState({workflowId, sessionId});
  }

  async function completeVerifiedBytes({workflowId, sessionId}) {
    const {workflow, session, manifest} = await load(workflowId, sessionId, 'complete');
    if (['ready', 'committed'].includes(workflow.status)) {
      const receipt = await getResumeState({workflowId, sessionId});
      if (receipt.bytes_complete) return receipt;
      fail('BYTE_COMPLETION_NOT_ACKNOWLEDGED', 'No canonical completion receipt exists.');
    }
    if (workflow.status !== 'uploading') fail('UPLOAD_NOT_ACTIVE', 'This upload is not active.');
    const parts = await repository.getVerifiedParts(sessionId);
    if (parts.length !== manifest.parts.length) fail('PART_SET_INCOMPLETE', 'Parts are missing or duplicated.');
    const byNumber = new Map();
    for (const part of parts) {
      const expected = manifest.parts[part.number - 1];
      if (!expected || byNumber.has(part.number) || part.size !== expected.size ||
          part.sha256 !== expected.sha256 || !part.etag)
        fail('PART_SET_INVALID', 'Only the exact contiguous verified part set may complete.');
      byNumber.set(part.number, part);
    }
    const ordered = manifest.parts.map(p => byNumber.get(p.number));
    if (ordered.some(p => !p)) fail('PART_SET_INCOMPLETE', 'A part number is missing.');
    if (!await repository.isCurrentSession({workflowId, sessionId, fence: session.fence}))
      fail('UPLOAD_EXPIRED', 'The upload was renewed before completion.');
    const handle = storage.resumeMultipartUpload(session.objectKey, session.r2UploadId);
    // A lost R2 completion response can be recovered only after the exact
    // verified manifest is checked, and only if R2 confirms the object length.
    let object = await storage.head(session.objectKey);
    if (!object) object = await handle.complete(ordered.map(p => ({partNumber: p.number, etag: p.etag})));
    if (object?.size !== manifest.size) fail('OBJECT_SIZE_MISMATCH', 'R2 object length does not match the manifest.');
    const accepted = await repository.acknowledgeCompletion({workflowId, sessionId,
      fence: session.fence, assetId: session.assetId});
    if (!accepted) fail('UPLOAD_EXPIRED', 'The upload session changed during completion.');
    const canonical = await getResumeState({workflowId, sessionId});
    if (!canonical.bytes_complete) fail('BYTE_COMPLETION_NOT_ACKNOWLEDGED', 'Byte completion is not acknowledged in D1.');
    return canonical;
  }

  async function renewExpiredSession({workflowId, sessionId}) {
    const {workflow, session, manifest} = await load(workflowId, sessionId, 'renew', {allowExpiredSession: true});
    if (['ready', 'committed'].includes(workflow.status)) return getResumeState({workflowId, sessionId});
    if (workflow.status !== 'uploading' || session.expiresAt > now())
      fail('SESSION_NOT_EXPIRED', 'Only an expired active multipart session may be renewed.');
    const claimId = newId();
    const claimed = await repository.claimRenewal({workflowId, sessionId, fence: session.fence, claimId});
    if (!claimed) fail('WORKFLOW_BUSY', 'Another renewal owns this workflow; read its current state.');
    let multipart;
    let installed = false;
    try {
      // The key/destination, manifest, and logical generation originate only
      // from the server-stored workflow/session; client data is never reused.
      multipart = await storage.createMultipartUpload(session.objectKey,
        {httpMetadata: {contentType: session.mime}});
      if (!multipart?.uploadId) fail('R2_SESSION_INVALID', 'R2 did not return a new multipart identifier.', 503);
      const newSession = {id: newId(), workflowId, fence: newId(),
        objectKey: session.objectKey, r2UploadId: multipart.uploadId,
        mime: session.mime, assetId: newId(), expiresAt: now() + sessionTtlMs,
        manifest, destinationKey: workflow.destinationKey, generation: workflow.generation};
      installed = await repository.installRenewal({workflowId, sessionId, fence: session.fence,
        claimId, newSession, resetProgress: true});
      if (!installed) fail('UPLOAD_EXPIRED', 'Session changed before renewal could commit.');
      try { await storage.resumeMultipartUpload(session.objectKey, session.r2UploadId).abort(); }
      catch { /* best-effort: fenced old sessions cannot acknowledge or complete */ }
      return getResumeState({workflowId, sessionId: newSession.id});
    } catch (error) {
      if (multipart && !installed) await multipart.abort().catch(() => {});
      throw error;
    } finally {
      await repository.releaseRenewal({workflowId, claimId});
    }
  }

  async function expireUnreferencedWorkflow(workflowId) {
    const workflow = await repository.getWorkflow(workflowId);
    if (!workflow) return {expired: false, reason: 'not-found'};
    if (!['reserved', 'uploading', 'ready', 'superseded'].includes(workflow.status))
      return {expired: false, reason: 'not-expirable'};
    if (workflow.expiresAt > now()) return {expired: false, reason: 'not-due'};
    const references = await repository.getReferences({workflowId, assetId: workflow.assetId});
    if (isRetentionProtected(references)) return {expired: false, reason: 'referenced'};
    const expired = await repository.expireIfUnreferenced({workflowId, now: now()});
    return {expired: Boolean(expired), reason: expired ? 'expired' : 'concurrent-change',
      recovery: expired ? {action: 'create-new-manifested-workflow', requires_local_blob: true} : null};
  }

  async function cleanupCandidate({kind, id, workflowId = null, assetId = null, objectKey = null}) {
    if (!removableKinds.has(kind)) fail('BAD_CLEANUP_KIND', 'Unknown media cleanup resource.', 400);
    // Callers must also guard ordinary published/legacy asset references.
    // The repository's atomic claim repeats all checks at mutation time.
    const references = await repository.getReferences({workflowId, assetId, objectKey, kind, id});
    if (isRetentionProtected(references)) return {deleted: false, reason: 'referenced'};
    const claimed = await repository.claimCleanupIfUnreferenced({kind, id, workflowId,
      assetId, objectKey, now: now(), preserveCompletedLegacy: true});
    if (!claimed) return {deleted: false, reason: 'live-or-concurrent-reference'};
    if (kind === 'object') {
      try { await storage.delete(objectKey); }
      catch (error) {
        await repository.releaseCleanupClaim?.({kind, id, objectKey});
        throw error;
      }
      await repository.finishObjectCleanup?.({id, objectKey});
    }
    return {deleted: true};
  }

  return {getResumeState, verifyAndUploadPart, completeVerifiedBytes,
    renewExpiredSession, expireUnreferencedWorkflow, cleanupCandidate};
}
