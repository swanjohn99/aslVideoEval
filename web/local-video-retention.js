// One device-level policy applies to both teacher and student views.
// Age refers to the original server upload date, never the last cache write.
export const RETENTION_DAYS = [7, 15, 30, 60, 90, 180];
export const DEFAULT_RETENTION_DAYS = 30;
export const DAY_MS = 24 * 60 * 60 * 1000;
export function normalizedRetention(value) {
  if (value === 'forever') return null;
  if (value == null || value === '') return DEFAULT_RETENTION_DAYS;
  const days = Number(value);
  return RETENTION_DAYS.includes(days) ? days : DEFAULT_RETENTION_DAYS;
}
export function mediaDate(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  if (Number.isFinite(number) && number > 0) return number < 1e11 ? number * 1000 : number;
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
}
export function eligibleForAutomaticDownload(asset, days, now = Date.now()) {
  if (days == null) return true;
  const created = mediaDate(asset?.created_at ?? asset?.createdAt ?? asset?.metadata?.availableAt);
  // Unknown age is not an invitation to download a large video automatically.
  return created != null && created > now - days * DAY_MS;
}
export function eligibleForLocalCleanup(record, asset, days, now = Date.now(), {allAges = false} = {}) {
  const matchesAsset = record?.id?.startsWith('playback:') || (record?.id === asset?.id &&
    !!record?.metadata?.sourceKey);
  if ((!allAges && days == null) || record?.kind !== 'download' || !record?.disposable ||
      record?.status !== 'downloaded' || !matchesAsset ||
      record?.pins?.length || !asset) return false;
  const created = mediaDate(record.metadata?.availableAt ?? asset.created_at);
  if (!allAges && (created == null || created > now - days * DAY_MS)) return false;
  // An expired or soon-expiring R2 object is NOT a reliable backup.
  const expiry = mediaDate(asset.archive_expires_at);
  if (asset.archive_deleted_at || (expiry != null && expiry <= now + 2 * DAY_MS)) return false;
  return true;
}
export function readLocalVideoRetention(accountId, storage = globalThis.localStorage) {
  if (!accountId) return DEFAULT_RETENTION_DAYS;
  try { return normalizedRetention(storage?.getItem('clipresponse-local-video-retention:' + accountId)); }
  catch { return DEFAULT_RETENTION_DAYS; }
}
export function saveLocalVideoRetention(accountId, value, storage = globalThis.localStorage) {
  const days = normalizedRetention(value);
  if (!accountId) throw new Error('Sign in to change video retention.');
  storage.setItem('clipresponse-local-video-retention:' + accountId, days == null ? 'forever' : String(days));
  return days;
}

// Manual download is independent of retention; no site-data clearing or R2
// deletion is necessary to change this setting.
export function readNoAutoDownload(accountId, storage = globalThis.localStorage) {
  if (!accountId) return false;
  try { return storage?.getItem('clipresponse-no-auto-video-download:' + accountId) === 'true'; }
  catch { return false; }
}
export function saveNoAutoDownload(accountId, disabled, storage = globalThis.localStorage) {
  if (!accountId) throw new Error('Sign in to change video download preferences.');
  storage.setItem('clipresponse-no-auto-video-download:' + accountId, disabled ? 'true' : 'false');
  return !!disabled;
}
