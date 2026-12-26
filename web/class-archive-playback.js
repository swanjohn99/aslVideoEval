// Bounded-memory, seekable local playback provider for encrypted class archives.
// Primary path: range-backed Service Worker stream (/archive-media-sw.js) with
// a 2-chunk LRU cache (~20 MiB) and zero disk copies.
// Fallbacks when Service Workers are unavailable: bounded Blob (<= 64 MiB) or
// temporary OPFS streaming file (> 64 MiB), cleaned up on release.
import {createArchiveMediaReader, readArchiveMedia} from './class-archive-format.js';
import {ARCHIVE_MEDIA_PREFIX} from './archive-media-sw.js';

export const FALLBACK_BLOB_MAX_BYTES = 64 * 1024 * 1024;
const SW_SCRIPT = '/archive-media-sw.js';
const SW_READY_TIMEOUT_MS = 3500;
const HANDSHAKE_TIMEOUT_MS = 2000;
const OPFS_DIR_NAME = 'clipresponse-archive-playback';

const abortError = () => new DOMException('Archive operation canceled.', 'AbortError');
const randomToken = () =>
  globalThis.crypto?.randomUUID?.() ||
  Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');

function raceAbortAndTimeout(promise, {signal, timeoutMs, onTimeout} = {}) {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => finish(reject, abortError());
    const timer = timeoutMs ? setTimeout(() => finish(resolve, onTimeout?.() ?? null), timeoutMs) : null;
    signal?.addEventListener('abort', onAbort, {once: true});
    promise.then(value => finish(resolve, value), err => finish(reject, err));
  });
}

async function ensureArchiveServiceWorker(signal, timeoutMs = SW_READY_TIMEOUT_MS) {
  const sw = globalThis.navigator?.serviceWorker;
  if (!sw || typeof MessageChannel !== 'function') return null;
  try {
    await raceAbortAndTimeout(
      sw.register(SW_SCRIPT, {scope: '/', updateViaCache: 'none', type: 'module'}),
      {signal, timeoutMs}
    );
    if (signal?.aborted) throw abortError();
    await raceAbortAndTimeout(sw.ready, {signal, timeoutMs});
    if (signal?.aborted) throw abortError();
    if (sw.controller) return sw.controller;
    return await raceAbortAndTimeout(
      new Promise(resolve => {
        sw.addEventListener('controllerchange', () => resolve(sw.controller || null), {once: true});
      }),
      {signal, timeoutMs}
    );
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    return null;
  }
}

async function registerStreamWithController(controller, reader, {checkAccount, signal, onError, handshakeTimeoutMs = HANDSHAKE_TIMEOUT_MS}) {
  const token = randomToken();
  const channel = new MessageChannel();
  const reply = new MessageChannel();
  const inFlight = new Map();
  let released = false;

  function release() {
    if (released) return;
    released = true;
    for (const req of inFlight.values()) req.abort();
    inFlight.clear();
    try { controller.postMessage({type: 'archive-media-unregister', token}); } catch { /* sw gone */ }
    try { channel.port1.close(); } catch { /* port closed */ }
    reader.close();
  }

  function handleRangeError(id, err) {
    const aborted = err?.name === 'AbortError';
    const accountError = /original account|Sign in/i.test(err?.message || '');
    const status = aborted ? 499 : accountError ? 403 : 500;
    try {
      channel.port1.postMessage({
        id,
        error: err?.message || 'Archive read failed.',
        status,
        aborted,
        close: accountError,
      });
    } catch { /* port closed */ }
    if (aborted || released) return;
    if (accountError) {
      released = true;
      for (const req of inFlight.values()) req.abort();
      inFlight.clear();
      reader.close();
    }
    onError?.(err);
  }

  async function handleRangeMessage(msg) {
    const reqController = new AbortController();
    inFlight.set(msg.id, reqController);
    try {
      if (released || signal?.aborted) throw abortError();
      checkAccount();
      const bytes = await reader.readRange(msg.start, msg.end, {signal: reqController.signal});
      if (released || signal?.aborted) throw abortError();
      checkAccount();
      channel.port1.postMessage({id: msg.id, buffer: bytes.buffer}, [bytes.buffer]);
    } catch (err) {
      handleRangeError(msg.id, err);
    } finally {
      inFlight.delete(msg.id);
    }
  }

  channel.port1.onmessage = event => {
    const msg = event.data;
    if (msg?.type === 'abort') {
      inFlight.get(msg.id)?.abort();
      inFlight.delete(msg.id);
    } else if (msg?.type === 'range') {
      void handleRangeMessage(msg);
    }
  };

  const ackPromise = new Promise(resolve => {
    reply.port1.onmessage = event => resolve(event.data?.ok === true);
  });
  try {
    controller.postMessage(
      {type: 'archive-media-register', token, size: reader.size, mime: reader.mime},
      [channel.port2, reply.port2]
    );
    const ok = await raceAbortAndTimeout(ackPromise, {signal, timeoutMs: handshakeTimeoutMs, onTimeout: () => false});
    reply.port1.close();
    if (!ok) { release(); return null; }
    return {url: ARCHIVE_MEDIA_PREFIX + token, mode: 'stream', release};
  } catch (err) {
    reply.port1.close();
    release();
    if (err?.name === 'AbortError') throw err;
    return null;
  }
}

async function createOpfsPlaybackSource(reader, {checkAccount, signal}) {
  const getDirectory = globalThis.navigator?.storage?.getDirectory;
  if (typeof getDirectory !== 'function') return null;
  let dir = null, fileName = null, writer = null;
  try {
    const root = await getDirectory.call(globalThis.navigator.storage);
    dir = await root.getDirectoryHandle(OPFS_DIR_NAME, {create: true});
    fileName = randomToken();
    const handle = await dir.getFileHandle(fileName, {create: true});
    writer = await handle.createWritable();
    for (let index = 0; index < reader.chunkCount; index++) {
      if (signal?.aborted) throw abortError();
      checkAccount();
      const chunk = await reader.readChunk(index, {signal});
      if (signal?.aborted) throw abortError();
      checkAccount();
      await writer.write(chunk);
    }
    await writer.close();
    writer = null;
    reader.close();
    const file = await handle.getFile();
    const typedFile = new Blob([file], {type: reader.mime});
    const url = URL.createObjectURL(typedFile);
    let released = false;
    return {
      url,
      mode: 'opfs',
      release() {
        if (released) return;
        released = true;
        URL.revokeObjectURL(url);
        void dir.removeEntry(fileName).catch(() => {});
      },
    };
  } catch (err) {
    await writer?.abort().catch(() => {});
    if (dir && fileName) void dir.removeEntry(fileName).catch(() => {});
    reader.close();
    if (err?.name === 'AbortError') throw err;
    return null;
  }
}

export async function createArchiveMediaSource({
  file, key, descriptor, checkAccount = () => {}, signal, onError,
  fallbackBlobMaxBytes = FALLBACK_BLOB_MAX_BYTES,
  swTimeoutMs = SW_READY_TIMEOUT_MS,
  handshakeTimeoutMs = HANDSHAKE_TIMEOUT_MS,
} = {}) {
  checkAccount();
  if (signal?.aborted) throw abortError();
  const reader = createArchiveMediaReader(file, key, descriptor, {maxCachedChunks: 2});
  const controller = await ensureArchiveServiceWorker(signal, swTimeoutMs);
  if (controller) {
    const streamSource = await registerStreamWithController(controller, reader, {checkAccount, signal, onError, handshakeTimeoutMs});
    if (streamSource) return streamSource;
  }
  if (signal?.aborted) { reader.close(); throw abortError(); }
  if (descriptor.size <= fallbackBlobMaxBytes) {
    reader.close();
    const blob = await readArchiveMedia(file, key, descriptor, {signal});
    checkAccount();
    const url = URL.createObjectURL(blob);
    let released = false;
    return {
      url,
      mode: 'blob',
      release() {
        if (released) return;
        released = true;
        URL.revokeObjectURL(url);
      },
    };
  }
  const opfsReader = createArchiveMediaReader(file, key, descriptor, {maxCachedChunks: 1});
  const opfsSource = await createOpfsPlaybackSource(opfsReader, {checkAccount, signal});
  if (opfsSource) return opfsSource;
  throw new Error('This video is too large to play without local streaming support in this browser.');
}
