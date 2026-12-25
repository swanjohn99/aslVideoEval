// Scoped strictly to /help so it never intercepts /studio, /classes, /library, or /api/*.
export const HELP_CACHE_NAME = 'clipresponse-help-v1';
export const HELP_CACHE_ASSETS = [
  '/help',
  '/help.html',
  '/help.css',
  '/help.js',
  '/ui-palette.css',
  '/help-content.json',
  '/shared/help-center.js'
];

export async function installHelpCache(cachesApi = globalThis.caches) {
  const cache = await cachesApi.open(HELP_CACHE_NAME);
  await cache.addAll(HELP_CACHE_ASSETS);
}

export async function cleanOldHelpCaches(cachesApi = globalThis.caches) {
  const keys = await cachesApi.keys();
  await Promise.all(
    keys
      .filter(key => key.startsWith('clipresponse-help-') && key !== HELP_CACHE_NAME)
      .map(key => cachesApi.delete(key))
  );
}

export async function handleHelpFetch(request, {cachesApi = globalThis.caches, fetcher = globalThis.fetch} = {}) {
  const url = new URL(request.url);
  const cache = await cachesApi.open(HELP_CACHE_NAME);
  const key = url.pathname === '/help' || url.pathname === '/help/' ? '/help' : url.pathname;
  const cached = await cache.match(key);
  if (cached) return cached;
  const response = await fetcher(request);
  if (response?.ok && request.method === 'GET' && HELP_CACHE_ASSETS.includes(key)) {
    await cache.put(key, response.clone());
  }
  return response;
}

if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  self.addEventListener('install', event => {
    event.waitUntil(installHelpCache().then(() => self.skipWaiting()));
  });
  self.addEventListener('activate', event => {
    event.waitUntil(cleanOldHelpCaches().then(() => self.clients.claim()));
  });
  self.addEventListener('fetch', event => {
    if (event.request.method !== 'GET') return;
    event.respondWith(handleHelpFetch(event.request));
  });
}
