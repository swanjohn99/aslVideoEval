// Local-only Service Worker that serves bounded HTTP Range responses for
// decrypted class archive media. Only intercepts /__archive-media/<token> on
// the same origin; all other requests pass straight through untouched.
export const ARCHIVE_MEDIA_PREFIX = '/__archive-media/';
export const MAX_RANGE_BYTES = 2 * 1024 * 1024;
const RANGE_TIMEOUT_MS = 30_000;

export function parseByteRange(rangeHeader, totalSize, maxWindow = MAX_RANGE_BYTES) {
  if (typeof rangeHeader !== 'string' || !Number.isSafeInteger(totalSize) || totalSize < 1) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return null;
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return null;
  const windowSize = Math.max(1, Number.isSafeInteger(maxWindow) ? maxWindow : MAX_RANGE_BYTES);
  if (!startStr) {
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix < 1) return null;
    const start = Math.max(0, totalSize - suffix);
    return {start, end: Math.min(totalSize - 1, start + windowSize - 1)};
  }
  const start = Number(startStr);
  const rawEnd = endStr ? Number(endStr) : totalSize - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(rawEnd) || start < 0 || start >= totalSize || rawEnd < start) {
    return null;
  }
  return {start, end: Math.min(rawEnd, totalSize - 1, start + windowSize - 1)};
}

function makeError(message, status = 500, aborted = false) {
  const err = new Error(message || 'Archive media read failed.');
  err.status = status;
  err.aborted = aborted;
  return err;
}

function closeSession(sessions, token) {
  const session = sessions.get(token);
  if (!session) return;
  sessions.delete(token);
  for (const pending of session.pending.values()) pending.reject(makeError('Archive playback closed.', 499, true));
  session.pending.clear();
  try { session.port.close(); } catch { /* port already closed */ }
}

function requestRange(session, start, end, signal, timeoutMs = RANGE_TIMEOUT_MS) {
  if (signal?.aborted) return Promise.reject(makeError('Archive read canceled.', 499, true));
  return new Promise((resolve, reject) => {
    const id = ++session.nextId;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      session.pending.delete(id);
    };
    const onAbort = () => {
      cleanup();
      try { session.port.postMessage({type: 'abort', id}); } catch { /* port closed */ }
      reject(makeError('Archive read canceled.', 499, true));
    };
    const timer = setTimeout(() => {
      cleanup();
      try { session.port.postMessage({type: 'abort', id}); } catch { /* port closed */ }
      reject(makeError('Archive playback timed out.', 504));
    }, timeoutMs);
    session.pending.set(id, {
      resolve: buffer => { cleanup(); resolve(buffer); },
      reject: err => { cleanup(); reject(err); },
    });
    signal?.addEventListener('abort', onAbort, {once: true});
    try {
      session.port.postMessage({type: 'range', id, start, end});
    } catch {
      cleanup();
      reject(makeError('Archive playback channel closed.', 410));
    }
  });
}

function baseHeaders(session) {
  return {
    'Content-Type': session.mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
}

function errorResponse(err) {
  const status = Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599 ? err.status : 500;
  return new Response(err?.message || 'Archive media error.', {status, headers: {'Cache-Control': 'no-store'}});
}

function createFullStream(session, signal, timeoutMs = RANGE_TIMEOUT_MS) {
  let cursor = 0;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, {once: true});
  return new ReadableStream({
    async pull(streamController) {
      if (cursor >= session.size) {
        signal?.removeEventListener('abort', onAbort);
        streamController.close();
        return;
      }
      const end = Math.min(session.size - 1, cursor + MAX_RANGE_BYTES - 1);
      try {
        const buffer = await requestRange(session, cursor, end, controller.signal, timeoutMs);
        cursor = end + 1;
        streamController.enqueue(new Uint8Array(buffer));
      } catch (err) {
        signal?.removeEventListener('abort', onAbort);
        streamController.error(err);
      }
    },
    cancel() {
      signal?.removeEventListener('abort', onAbort);
      controller.abort();
    },
  });
}

export async function handleArchiveMediaFetch(request, sessions, {clientId = null, timeoutMs = RANGE_TIMEOUT_MS} = {}) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', {status: 405, headers: {'Cache-Control': 'no-store'}});
  }
  const url = new URL(request.url);
  const token = url.pathname.slice(ARCHIVE_MEDIA_PREFIX.length);
  const session = sessions.get(token);
  if (!session) return new Response('Not Found', {status: 404, headers: {'Cache-Control': 'no-store'}});
  if (session.clientId && clientId && session.clientId !== clientId) {
    return new Response('Forbidden', {status: 403, headers: {'Cache-Control': 'no-store'}});
  }
  const headers = baseHeaders(session);
  if (request.method === 'HEAD') {
    return new Response(null, {status: 200, headers: {...headers, 'Content-Length': String(session.size)}});
  }
  const rangeHeader = request.headers.get('range');
  if (!rangeHeader) {
    return new Response(createFullStream(session, request.signal, timeoutMs), {
      status: 200,
      headers: {...headers, 'Content-Length': String(session.size)},
    });
  }
  const range = parseByteRange(rangeHeader, session.size);
  if (!range) {
    return new Response('Range Not Satisfiable', {
      status: 416,
      headers: {'Content-Range': 'bytes */' + session.size, 'Cache-Control': 'no-store'},
    });
  }
  try {
    const buffer = await requestRange(session, range.start, range.end, request.signal, timeoutMs);
    return new Response(buffer, {
      status: 206,
      headers: {
        ...headers,
        'Content-Length': String(range.end - range.start + 1),
        'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + session.size,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}

function registerSession(sessions, data, ports, clientId) {
  const port = ports?.[0];
  const reply = ports?.[1];
  const {token, size, mime} = data || {};
  if (typeof token !== 'string' || !token || !port || !Number.isSafeInteger(size) || size < 1 || typeof mime !== 'string') {
    try { reply?.postMessage({ok: false}); } catch { /* port closed */ }
    return;
  }
  closeSession(sessions, token);
  const session = {port, size, mime, clientId: clientId || null, nextId: 0, pending: new Map()};
  port.onmessage = msgEvent => {
    const msg = msgEvent.data;
    const entry = session.pending.get(msg?.id);
    if (entry) {
      if (msg.error) entry.reject(makeError(msg.error, msg.status || 500, Boolean(msg.aborted)));
      else entry.resolve(msg.buffer);
    }
    if (msg?.close) closeSession(sessions, token);
  };
  sessions.set(token, session);
  try { reply?.postMessage({ok: true}); } catch { /* port closed */ }
}

export function bindArchiveMediaServiceWorker(scope = globalThis.self) {
  if (!scope || typeof scope.addEventListener !== 'function') return null;
  const sessions = new Map();
  scope.addEventListener('install', event => {
    event.waitUntil(Promise.resolve(scope.skipWaiting?.()));
  });
  scope.addEventListener('activate', event => {
    event.waitUntil(Promise.resolve(scope.clients?.claim?.()));
  });
  scope.addEventListener('message', event => {
    const data = event.data;
    if (data?.type === 'archive-media-register') {
      registerSession(sessions, data, event.ports, event.source?.id || null);
    } else if (data?.type === 'archive-media-unregister' && typeof data.token === 'string') {
      closeSession(sessions, data.token);
    }
  });
  scope.addEventListener('fetch', event => {
    const url = new URL(event.request.url);
    if (url.origin !== scope.location?.origin || !url.pathname.startsWith(ARCHIVE_MEDIA_PREFIX)) return;
    event.respondWith(handleArchiveMediaFetch(event.request, sessions, {clientId: event.clientId || null}));
  });
  return {sessions};
}

if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  bindArchiveMediaServiceWorker(self);
}
