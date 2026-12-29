// Resolves locally staged videos (local:<mediaId>) and queued rich-text
// attachments before a Library entry is committed to the server.
// Reuses the shared local-media resolver foundation.
import {
  isLocalMediaId,
  collectLocalMediaRefs,
  rewriteLocalVideoIds,
  createPendingMediaResolver
} from '../local-media.js';

export {isLocalMediaId, collectLocalMediaRefs, rewriteLocalVideoIds};

export function createLibraryMediaResolver({storage} = {}) {
  const resolvePending = createPendingMediaResolver({
    storage,
    missingJobMessage: 'Imported local video upload job is unavailable. Re-import the library archive.'
  });
  return async function resolveMedia(entry, {wait = false} = {}) {
    const result = await resolvePending(entry, {wait});
    return {...result, ready: result.ready, changed: result.changed, entry: result.entry};
  };
}
