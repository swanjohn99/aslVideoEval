import {clearMediaPlayer} from './media-session.js';

const surfaces = new Set();
const date = value => new Date(value).toLocaleString();
// Cache presence alone never grants playback. Existing bounded offline grants
// and the server's account-scoped permission endpoint remain authoritative.
export function mountMediaAvailability(root, assetId, storage, player = null) {
  const status = document.createElement('p'); status.className = 'media-availability';
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); root.append(status);
  const accountId = storage.user?.id;
  let timer, flight, disposed = false;
  const current = () => !disposed && root.isConnected && status.isConnected && storage.user?.id === accountId;
  async function refresh() {
    if (!current()) { dispose(); return; }
    if (flight) return flight;
    flight = (async () => {
      clearTimeout(timer);
      try {
        const permission = await storage.authorizeMedia(assetId);
        const cached = await storage.hasCachedMedia(assetId);
        if (!current()) return;
        if (!permission.allowed) throw Object.assign(new Error('Media access denied.'), {status:403});
        const available = permission.download_available !== false;
        const expiry = permission.exemption_category
          ? `Server retention exemption: ${permission.exemption_category}.`
          : permission.expires_at != null ? `Server bytes expire ${date(permission.expires_at)}${permission.retention_days ? ` (${permission.retention_days} days after media update)` : ''}.`
            : 'Server expiry information is unavailable.';
        status.textContent = `${available ? 'Available from server' : cached ? 'Available only on this device' : 'Unavailable'} · ${cached ? 'Local cache present' : 'No local cache'}. ${expiry} ` +
          (available ? 'Playback and feedback-text edits do not extend retention. Playback is subject to continued authorization; this is not permanent storage.' : 'Text and timestamps can remain after video bytes expire. Playback is not permanent.') +
          (cached ? ' Another device cannot use this device’s cache.' : '');
        if (permission.expires_at > Date.now()) timer = setTimeout(() => void refresh(), Math.min(2147483647, permission.expires_at - Date.now() + 250));
      } catch (error) {
        if (!current()) return;
        const denied = [401,403,404].includes(error.status);
        const grant = denied ? null : await storage.offlineMediaReadiness(assetId).catch(() => null);
        if (!current()) return;
        status.textContent = grant
          ? `Available only on this device with an existing offline grant until ${date(grant.expiresAt)}. Another device cannot use this cache.`
          : denied ? 'Unavailable · this account no longer has access. Saved navigation cannot restore permission.'
            : 'Availability could not be verified. Reconnect to check permission; local cache alone does not authorize playback.';
        if (grant) timer = setTimeout(() => void refresh(), Math.max(250, grant.expiresAt - Date.now() + 250));
        if (denied && player) { player.pause(); clearMediaPlayer(player); player.removeAttribute('src'); player.load(); }
      }
    })().finally(() => { flight = null; });
    return flight;
  }
  function dispose() { disposed = true; clearTimeout(timer); surfaces.delete(surface); player?.removeEventListener('play', refresh); }
  const surface = {refresh, dispose}; surfaces.add(surface);
  player?.addEventListener('play', refresh); void refresh(); return surface;
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  const refresh = () => { if (!globalThis.document?.hidden) for (const surface of surfaces) void surface.refresh(); };
  window.addEventListener('focus', refresh); window.addEventListener('online', refresh);
  window.addEventListener('still-media-cache-changed', refresh);
  if (typeof globalThis.document?.addEventListener === 'function') {
    globalThis.document.addEventListener('visibilitychange', refresh);
  }
}
