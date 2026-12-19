import {createAttachmentUploadAdapter} from './attachment-upload-adapter.js';
import {inspectVideoBlob} from './media-inspection.js';
import {createMediaSession, bindMediaPlayer, clearMediaPlayer} from './media-session.js';
import {isAttachmentId, validAttachmentNode} from './rich-text-attachment.js';

// Reusable account-scoped media facade for embedded Studio Authoring (Classes
// and all four Libraries). Reuses the shared mediaSession, durable upload
// queue, attachment adapter, and authorized playback without initializing any
// Evaluation or student submission stores.
async function readTrackDimensions({input, track}) {
  if (!track) throw new Error('Choose a file containing a video track.');
  const [duration, width, height] = await Promise.all([
    input.computeDuration(),
    track.getDisplayWidth(),
    track.getDisplayHeight()
  ]);
  return {duration, width, height};
}

export function createAuthoringMediaClient({
  accountId = '',
  mediaSession = null,
  attachmentUploads = null,
  fetchImpl = (...args) => fetch(...args),
  createSession = createMediaSession,
  createAttachments = createAttachmentUploadAdapter,
  bindPlayerImpl = bindMediaPlayer,
  clearPlayerImpl = clearMediaPlayer,
  inspectVideo = inspectVideoBlob
} = {}) {
  const owner = String(accountId || '').trim();
  if (!owner) throw new Error('An authenticated account is required for authoring media.');
  let disposed = false;
  const records = new Map();
  const revoked = new Set();
  const assertActive = () => {
    if (disposed || client.user?.id !== owner) throw new Error('Account changed.');
  };
  const activeSession = async () => {
    assertActive();
    const session = client.mediaSession;
    await session?.ready;
    assertActive();
    if (session !== client.mediaSession) throw new Error('Account changed.');
    return session;
  };

  const client = {
    user: {id: owner},
    records,
    mediaSession: null,
    attachmentUploads: null,
    inspectUploadMetadata(blob) {
      return inspectVideo(blob, readTrackDimensions);
    },
    registerAttachment(node) {
      if (!validAttachmentNode(node)) return false;
      records.set(node.id, {
        id: node.id,
        filename: node.name,
        size: node.size,
        kind: 'attachment',
        created_at: node.created_at,
        sourceKey: node.id
      });
      return true;
    },
    async authorizeMedia(id, {version = null} = {}) {
      if (disposed || client.user?.id !== owner) throw new Error('Account changed.');
      const query = version ? '?version=' + encodeURIComponent(version) : '';
      const path = isAttachmentId(id)
        ? '/api/attachments/permission/' + encodeURIComponent(id)
        : '/api/media/cached/' + encodeURIComponent(id) + '/permission';
      const response = await fetchImpl(path + query, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store'
      });
      if (!response.ok) {
        const denied = [401, 403].includes(response.status);
        if (denied) {
          revoked.add(String(id));
          client.mediaSession?.invalidateAsset?.(id, {reason: 'revoked'});
        }
        const label = isAttachmentId(id) ? 'attachment' : 'video';
        const error = new Error(denied
          ? `This ${label} is no longer available to this account.`
          : `Could not verify access to this ${label}. Retry when connected.`);
        error.status = response.status;
        throw error;
      }
      return response.json();
    },
    async saveVideo(blob, details = {}) {
      const session = await activeSession();
      if (!session?.queueAvailable) {
        throw new Error(session?.snapshot?.().error || 'Local video storage is unavailable.');
      }
      const filename = details.filename || blob?.name || 'instruction-video.webm';
      const kind = details.kind || 'reference';
      const receipt = await session.enqueue(blob, {kind, filename, ...details});
      const localId = 'local:' + (receipt.job?.mediaId || receipt.job_id);
      records.set(localId, {id: localId, job_id: receipt.job_id, kind, filename, mime: blob?.type || '', size: blob?.size || 0});
      return {id: localId, job_id: receipt.job_id, local: true};
    },
    async awaitVideoSynced(jobId) {
      const session = await activeSession();
      return session.awaitSynced(jobId);
    },
    async retryVideo(jobId) {
      if (disposed || client.user?.id !== owner) throw new Error('Account changed.');
      return client.mediaSession.retry(jobId);
    },
    async discardVideo(jobId) {
      if (disposed || client.user?.id !== owner) throw new Error('Account changed.');
      return client.mediaSession.discard(jobId);
    },
    saveAttachment(file, options) {
      if (disposed || client.user?.id !== owner) return Promise.reject(new Error('Account changed.'));
      return client.attachmentUploads.save(file, options);
    },
    async attachmentBlob(node) {
      if (!client.registerAttachment(node)) throw new Error('Invalid attachment.');
      const session = client.mediaSession;
      await session?.ready;
      if (disposed || session !== client.mediaSession || client.user?.id !== owner || !session?.store) {
        throw new Error('Sign in to download this file.');
      }
      const local = await session.store.getMedia(node.id, owner);
      if (disposed || session !== client.mediaSession || client.user?.id !== owner) {
        throw new Error('Account changed.');
      }
      if (local?.kind === 'attachment-upload') {
        const blob = await session.store.readBlob(node.id, owner);
        if (blob) return blob;
      }
      if (!session.playbackManager) throw new Error('The file cache could not start. Reload and try again.');
      return session.playbackManager.resolveBlob(session.describeAsset(node.id));
    },
    async localPlaybackLease(localId) {
      const session = client.mediaSession;
      await session?.ready;
      if (disposed || session !== client.mediaSession || client.user?.id !== owner || !session?.store) {
        throw new Error('Local video storage is unavailable.');
      }
      const mediaId = String(localId).slice('local:'.length);
      const blob = await session.store.readBlob(mediaId, owner);
      if (!blob) throw new Error('Local video is no longer available.');
      const url = URL.createObjectURL(blob);
      return {url, release() { URL.revokeObjectURL(url); }};
    },
    async bindPlayer(element, assetId, options = {}) {
      if (disposed || client.user?.id !== owner) return null;
      if (String(assetId).startsWith('local:')) {
        const lease = await client.localPlaybackLease(assetId);
        return bindPlayerImpl(element, assetId, {
          fallback: async () => lease,
          ...options
        });
      }
      return bindPlayerImpl(element, assetId, {
        session: client.mediaSession,
        deferDownload: false,
        ...options
      });
    },
    clearPlayer(element) {
      clearPlayerImpl(element);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      client.attachmentUploads?.stop?.();
      client.mediaSession?.release?.();
      client.mediaSession = null;
      client.user = null;
      records.clear();
    }
  };

  client.mediaSession = mediaSession || createSession({
    userId: owner,
    storage: client,
    enableOptionalModules: true,
    protocolVersion: 2
  });
  client.attachmentUploads = attachmentUploads || createAttachments(client);
  client.attachmentUploads?.start?.(client.mediaSession, owner);
  return client;
}
