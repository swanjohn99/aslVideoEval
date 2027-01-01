import test from 'node:test';
import assert from 'node:assert/strict';
import {
  importArchiveKey,
  writeClassArchive,
  inspectClassArchive,
  createArchiveMediaReader,
} from '../../web/class-archive-format.js';
import {
  ARCHIVE_MEDIA_PREFIX,
  MAX_RANGE_BYTES,
  parseByteRange,
  handleArchiveMediaFetch,
  bindArchiveMediaServiceWorker,
} from '../../web/archive-media-sw.js';
import {createArchiveMediaSource} from '../../web/class-archive-playback.js';
import {mountClassArchiveView} from '../../web/class-archive-view.js';
import {
  deriveArchiveAccountKey,
  signArchiveManifest,
  verifyArchiveManifest,
  sealArchiveCompletion,
  verifyArchiveCompletion,
} from '../../cloudflare/class-archive-signing.js';
import {projectClassArchive} from '../../shared/classes-data/class-archive-projection.js';
import {CHUNK_BYTES, DIGEST_ALG, hashChunk, computeContentFingerprint} from '../../shared/media-fingerprint.js';

const OWNER_ID = 'student-stream';
const SECRET = 'test-only-archive-streaming-secret-0123456789abcdef';

async function buildArchive(mediaBytes, {ownerId = OWNER_ID, assetId = 'video-1', mime = 'video/mp4'} = {}) {
  const course = {
    id: 'class-1',
    title: 'ASL Stream',
    publication_state: 'published',
    units: [{
      id: 'u1',
      title: 'Unit 1',
      publication_state: 'published',
      items: [{id: 'a1', type: 'assignment', title: 'Sign 1', publication_state: 'published'}],
    }],
  };
  const responses = [{
    assignment_id: 'a1',
    submitted_at: 1700000000000,
    submitted_data: {video: {asset_id: assetId}},
  }];
  // Model an already exported archive while new exports are deferred.
  const manifest = {
    format: 'clipresponse-class-archive-manifest', version: 1, owner_id: ownerId,
    created_at: 1700000000000, class_revision: 1, includes_instructional_content: false,
    course, responses, threads: [], asset_ids: [assetId],
  };
  const envelope = await signArchiveManifest(SECRET, manifest);
  const key = await importArchiveKey(await deriveArchiveAccountKey(SECRET, ownerId));
  const partHashes = [];
  for (let offset = 0; offset < mediaBytes.length; offset += CHUNK_BYTES) {
    partHashes.push(await hashChunk(mediaBytes.subarray(offset, Math.min(mediaBytes.length, offset + CHUNK_BYTES))));
  }
  const digest = await computeContentFingerprint({totalBytes: mediaBytes.length, partHashes});
  const parts = [];
  await writeClassArchive({
    sink: {write: async chunk => { parts.push(new Blob([chunk])); }},
    key,
    envelope,
    ownerId,
    authorize: async id => ({allowed: true, asset_id: id, size: mediaBytes.length, digest, digestAlg: DIGEST_ALG, mime}),
    loadBlob: async () => new Blob([mediaBytes], {type: mime}),
    finalize: async (env, mediaDigest) => sealArchiveCompletion(SECRET, env.signature, mediaDigest),
  });
  const file = new Blob(parts, {type: 'application/octet-stream'});
  const inspected = await inspectClassArchive({
    file,
    key,
    ownerId,
    verify: async (env, completion, mediaDigest) => {
      await verifyArchiveManifest(SECRET, ownerId, env.payload, env.signature);
      await verifyArchiveCompletion(SECRET, env.signature, completion, mediaDigest);
    },
  });
  return {file, key, inspected, descriptor: inspected.media[0]};
}

test('projecting a new archive returns 503 ARCHIVE_DEFERRED', () => {
  assert.throws(() => projectClassArchive({
    course: {id: 'class-1', publication_state: 'published', units: []}, ownerId: OWNER_ID, revision: 1,
  }), {status: 503, code: 'ARCHIVE_DEFERRED'});
});

function makePatternBytes(size) {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i += 4096) {
    const chunk = Math.floor(i / CHUNK_BYTES);
    bytes[i] = (chunk * 37 + (i & 0xff)) & 0xff;
    if (i + 1 < size) bytes[i + 1] = ((i >> 8) ^ 0x5a) & 0xff;
    if (i + 2 < size) bytes[i + 2] = ((i >> 16) ^ 0xa5) & 0xff;
  }
  bytes[size - 1] = 0xee;
  return bytes;
}

function createFakeSwEnv() {
  const listeners = new Map();
  const scope = {
    location: {origin: 'https://app.example'},
    skipWaiting: () => Promise.resolve(),
    clients: {claim: () => Promise.resolve()},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
  };
  const bound = bindArchiveMediaServiceWorker(scope);
  const dispatch = (type, event) => {
    for (const fn of listeners.get(type) || []) fn(event);
  };
  const controller = {
    postMessage(data, ports = []) {
      dispatch('message', {data, ports, source: {id: 'client-1'}});
    },
  };
  return {scope, bound, dispatch, controller};
}

function stubGlobal(name, value) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, name);
  const desc = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {value, configurable: true, writable: true});
  return () => {
    if (had && desc) Object.defineProperty(globalThis, name, desc);
    else delete globalThis[name];
  };
}

test('createArchiveMediaReader supports multi-chunk seeking, LRU eviction, deduplication, cancellation, and integrity checks', async () => {
  const totalSize = CHUNK_BYTES * 2 + 512 * 1024; // ~20.5 MiB (3 chunks)
  const payload = makePatternBytes(totalSize);
  const {file, key, descriptor} = await buildArchive(payload);

  const reader = createArchiveMediaReader(file, key, descriptor, {maxCachedChunks: 2});
  assert.equal(reader.chunkCount, 3);

  // Seek to end (last chunk), then start (chunk 0), then across chunk 0->1 and 1->2 boundaries.
  const tail = await reader.readRange(totalSize - 64, totalSize - 1);
  assert.deepEqual(tail, payload.subarray(totalSize - 64, totalSize));

  const head = await reader.readRange(0, 127);
  assert.deepEqual(head, payload.subarray(0, 128));

  // Hit cached chunk 0 again (LRU refresh), then span chunk 0 -> chunk 1 boundary.
  const cross01 = await reader.readRange(CHUNK_BYTES - 32, CHUNK_BYTES + 31);
  assert.deepEqual(cross01, payload.subarray(CHUNK_BYTES - 32, CHUNK_BYTES + 32));

  // Span chunk 1 -> chunk 2 boundary (evicts oldest chunk from 2-chunk LRU).
  const cross12 = await reader.readRange(CHUNK_BYTES * 2 - 16, CHUNK_BYTES * 2 + 15);
  assert.deepEqual(cross12, payload.subarray(CHUNK_BYTES * 2 - 16, CHUNK_BYTES * 2 + 16));

  // Concurrent reads of same chunk deduplicate; aborting one waiter does not cancel the other.
  const freshReader = createArchiveMediaReader(file, key, descriptor, {maxCachedChunks: 1});
  const ac1 = new AbortController();
  const p1 = freshReader.readChunk(1, {signal: ac1.signal});
  const p2 = freshReader.readChunk(1);
  ac1.abort();
  await assert.rejects(p1, err => err.name === 'AbortError');
  const chunk1 = await p2;
  assert.equal(chunk1.length, CHUNK_BYTES);

  // Pre-aborted signal rejects immediately.
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(freshReader.readRange(0, 10, {signal: preAborted.signal}), err => err.name === 'AbortError');

  // Invalid bounds and closed reader reject.
  await assert.rejects(freshReader.readChunk(-1), /Invalid archive media chunk/);
  await assert.rejects(freshReader.readChunk(3), /Invalid archive media chunk/);
  await assert.rejects(freshReader.readRange(-1, 5), /Invalid archive media byte range/);
  await assert.rejects(freshReader.readRange(10, 5), /Invalid archive media byte range/);
  await assert.rejects(freshReader.readRange(0, totalSize), /Invalid archive media byte range/);
  freshReader.close();
  await assert.rejects(freshReader.readChunk(0), err => err.name === 'AbortError');
  await assert.rejects(freshReader.readRange(0, 1), err => err.name === 'AbortError');
  reader.close();

  // Invalid descriptor throws synchronously.
  assert.throws(() => createArchiveMediaReader(file, key, null), /Invalid archive media descriptor/);
  assert.throws(() => createArchiveMediaReader(file, key, {...descriptor, size: 0}), /Invalid archive media descriptor/);

  // Tampered chunk fails AES-GCM integrity check.
  const raw = new Uint8Array(await file.arrayBuffer());
  raw[descriptor.offset + 40] ^= 0xff;
  const tamperedReader = createArchiveMediaReader(new Blob([raw]), key, descriptor);
  await assert.rejects(tamperedReader.readRange(0, 32), /damaged|different account/);
  tamperedReader.close();

  // Wrong account key fails AES-GCM integrity check.
  const wrongKey = await importArchiveKey(await deriveArchiveAccountKey(SECRET, 'other-student'));
  const wrongKeyReader = createArchiveMediaReader(file, wrongKey, descriptor);
  await assert.rejects(wrongKeyReader.readRange(0, 32), /damaged|different account/);
  wrongKeyReader.close();
});

test('archive-media-sw parses byte ranges and serves 206/200/HEAD/error responses with client isolation', async () => {
  assert.deepEqual(parseByteRange('bytes=0-9', 100), {start: 0, end: 9});
  assert.deepEqual(parseByteRange('bytes=50-', 100), {start: 50, end: 99});
  assert.deepEqual(parseByteRange('bytes=-10', 100), {start: 90, end: 99});
  assert.deepEqual(parseByteRange('bytes=0-', MAX_RANGE_BYTES * 3), {start: 0, end: MAX_RANGE_BYTES - 1});
  assert.equal(parseByteRange('bytes=-', 100), null);
  assert.equal(parseByteRange('bytes=-0', 100), null);
  assert.equal(parseByteRange('bytes=100-105', 100), null);
  assert.equal(parseByteRange('bytes=20-10', 100), null);
  assert.equal(parseByteRange('items=0-5', 100), null);
  assert.equal(parseByteRange(null, 100), null);
  assert.equal(bindArchiveMediaServiceWorker(null), null);

  const {bound, dispatch, controller} = createFakeSwEnv();
  const waited = [];
  dispatch('install', {waitUntil: p => waited.push(p)});
  dispatch('activate', {waitUntil: p => waited.push(p)});
  await Promise.all(waited);

  // Invalid registration replies ok:false.
  const badReply = new MessageChannel();
  const badAck = new Promise(resolve => { badReply.port1.onmessage = e => resolve(e.data); });
  controller.postMessage({type: 'archive-media-register', token: ''}, [null, badReply.port2]);
  assert.deepEqual(await badAck, {ok: false});
  badReply.port1.close();

  // Register a valid session backed by a simple responder.
  const data = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const ch = new MessageChannel();
  const reply = new MessageChannel();
  const ack = new Promise(resolve => { reply.port1.onmessage = e => resolve(e.data); });
  let abortedIds = [];
  ch.port1.onmessage = e => {
    if (e.data.type === 'abort') { abortedIds.push(e.data.id); return; }
    const slice = data.slice(e.data.start, e.data.end + 1);
    ch.port1.postMessage({id: e.data.id, buffer: slice.buffer}, [slice.buffer]);
  };
  controller.postMessage({type: 'archive-media-register', token: 'tok-1', size: data.length, mime: 'video/mp4'}, [ch.port2, reply.port2]);
  assert.deepEqual(await ack, {ok: true});
  reply.port1.close();

  // Non-archive URL is ignored by fetch listener.
  let responded = false;
  dispatch('fetch', {request: new Request('https://app.example/api/ping'), clientId: 'client-1', respondWith: () => { responded = true; }});
  assert.equal(responded, false);

  // Matching archive URL is intercepted by fetch listener.
  let fetchPromise;
  dispatch('fetch', {
    request: new Request('https://app.example' + ARCHIVE_MEDIA_PREFIX + 'tok-1', {headers: {Range: 'bytes=2-5'}}),
    clientId: 'client-1',
    respondWith: p => { fetchPromise = p; },
  });
  const res206 = await fetchPromise;
  assert.equal(res206.status, 206);
  assert.equal(res206.headers.get('content-range'), 'bytes 2-5/10');
  assert.equal(res206.headers.get('accept-ranges'), 'bytes');
  assert.deepEqual(new Uint8Array(await res206.arrayBuffer()), new Uint8Array([2, 3, 4, 5]));

  // HEAD request returns 200 with Content-Length.
  const resHead = await handleArchiveMediaFetch(new Request('https://app.example' + ARCHIVE_MEDIA_PREFIX + 'tok-1', {method: 'HEAD'}), bound.sessions, {clientId: 'client-1'});
  assert.equal(resHead.status, 200);
  assert.equal(resHead.headers.get('content-length'), '10');

  // Full 200 stream without Range header.
  const res200 = await handleArchiveMediaFetch(new Request('https://app.example' + ARCHIVE_MEDIA_PREFIX + 'tok-1'), bound.sessions, {clientId: 'client-1'});
  assert.equal(res200.status, 200);
  assert.deepEqual(new Uint8Array(await res200.arrayBuffer()), data);

  // Method not allowed, not found, cross-client forbidden, unsatisfiable range.
  assert.equal((await handleArchiveMediaFetch(new Request('https://app.example' + ARCHIVE_MEDIA_PREFIX + 'tok-1', {method: 'POST'}), bound.sessions)).status, 405);
  assert.equal((await handleArchiveMediaFetch(new Request('https://app.example' + ARCHIVE_MEDIA_PREFIX + 'missing'), bound.sessions)).status, 404);
  assert.equal((await handleArchiveMediaFetch(new Request('https://app.example' + ARCHIVE_MEDIA_PREFIX + 'tok-1'), bound.sessions, {clientId: 'client-other'})).status, 403);
  assert.equal((await handleArchiveMediaFetch(new Request('https://app.example' + ARCHIVE_MEDIA_PREFIX + 'tok-1', {headers: {Range: 'bytes=99-100'}}), bound.sessions, {clientId: 'client-1'})).status, 416);

  // Aborted request and timeout handling.
  const stallCh = new MessageChannel();
  const stallReply = new MessageChannel();
  controller.postMessage({type: 'archive-media-register', token: 'tok-stall', size: 10, mime: 'video/mp4'}, [stallCh.port2, stallReply.port2]);
  stallReply.port1.close();
  const abortCtrl = new AbortController();
  const abortReq = new Request('https://app.example' + ARCHIVE_MEDIA_PREFIX + 'tok-stall', {headers: {Range: 'bytes=0-3'}, signal: abortCtrl.signal});
  const abortResPromise = handleArchiveMediaFetch(abortReq, bound.sessions, {clientId: 'client-1', timeoutMs: 200});
  abortCtrl.abort();
  assert.equal((await abortResPromise).status, 499);
  const timeoutRes = await handleArchiveMediaFetch(
    new Request('https://app.example' + ARCHIVE_MEDIA_PREFIX + 'tok-stall', {headers: {Range: 'bytes=0-3'}}),
    bound.sessions,
    {clientId: 'client-1', timeoutMs: 20}
  );
  assert.equal(timeoutRes.status, 504);

  // Stream cancel and unregister cleanup.
  const cancelRes = await handleArchiveMediaFetch(new Request('https://app.example' + ARCHIVE_MEDIA_PREFIX + 'tok-stall'), bound.sessions, {clientId: 'client-1', timeoutMs: 200});
  await cancelRes.body.cancel();
  controller.postMessage({type: 'archive-media-unregister', token: 'tok-1'});
  controller.postMessage({type: 'archive-media-unregister', token: 'tok-stall'});
  assert.equal(bound.sessions.size, 0);
  ch.port1.close();
  stallCh.port1.close();
});

test('createArchiveMediaSource streams via SW with account isolation and falls back to Blob or OPFS', async () => {
  const payload = makePatternBytes(128 * 1024);
  const {file, key, descriptor} = await buildArchive(payload);

  // 1) Primary SW streaming path + account isolation + error propagation.
  const {bound, controller} = createFakeSwEnv();
  let activeAccount = OWNER_ID;
  const errors = [];
  const restoreNav = stubGlobal('navigator', {
    serviceWorker: {
      controller,
      ready: Promise.resolve({}),
      register: () => Promise.resolve({}),
      addEventListener: () => {},
    },
  });
  try {
    const source = await createArchiveMediaSource({
      file,
      key,
      descriptor,
      checkAccount: () => { if (activeAccount !== OWNER_ID) throw new Error('Sign in with the original account.'); },
      onError: err => errors.push(err),
    });
    assert.equal(source.mode, 'stream');
    assert.ok(source.url.startsWith(ARCHIVE_MEDIA_PREFIX));

    const midRes = await handleArchiveMediaFetch(
      new Request('https://app.example' + source.url, {headers: {Range: 'bytes=4096-8191'}}),
      bound.sessions,
      {clientId: 'client-1'}
    );
    assert.equal(midRes.status, 206);
    assert.deepEqual(new Uint8Array(await midRes.arrayBuffer()), payload.subarray(4096, 8192));

    // Switch account -> next range request is rejected with 403 and session is released.
    activeAccount = 'other-user';
    const deniedRes = await handleArchiveMediaFetch(
      new Request('https://app.example' + source.url, {headers: {Range: 'bytes=0-15'}}),
      bound.sessions,
      {clientId: 'client-1'}
    );
    assert.equal(deniedRes.status, 403);
    assert.equal(errors.length, 1);
    assert.equal(bound.sessions.size, 0);
    source.release();
  } finally {
    restoreNav();
  }

  // 2) controllerchange path when controller becomes active after registration.
  const {bound: bound2, controller: controller2} = createFakeSwEnv();
  const swObj = {
    controller: null,
    ready: Promise.resolve({}),
    register: () => Promise.resolve({}),
    addEventListener(type, fn) {
      if (type === 'controllerchange') setTimeout(() => { swObj.controller = controller2; fn(); }, 5);
    },
  };
  const restoreNav2 = stubGlobal('navigator', {serviceWorker: swObj});
  try {
    const source = await createArchiveMediaSource({file, key, descriptor});
    assert.equal(source.mode, 'stream');
    assert.equal(bound2.sessions.size, 1);
    source.release();
    assert.equal(bound2.sessions.size, 0);
  } finally {
    restoreNav2();
  }

  // 3) Small-video Blob fallback when SW is unavailable.
  const restoreNavNone = stubGlobal('navigator', {});
  try {
    const blobSource = await createArchiveMediaSource({file, key, descriptor, fallbackBlobMaxBytes: payload.length});
    assert.equal(blobSource.mode, 'blob');
    assert.ok(blobSource.url.startsWith('blob:'));
    blobSource.release();

    // 4) Large-video fails cleanly when neither SW nor OPFS is available.
    await assert.rejects(
      createArchiveMediaSource({file, key, descriptor, fallbackBlobMaxBytes: 1024}),
      /too large to play without local streaming/
    );
  } finally {
    restoreNavNone();
  }

  // 5) Large-video OPFS fallback when SW handshake times out.
  const removedEntries = [];
  const writtenChunks = [];
  const restoreNavOpfs = stubGlobal('navigator', {
    serviceWorker: {
      controller: {postMessage() {}},
      ready: Promise.resolve({}),
      register: () => Promise.resolve({}),
      addEventListener: () => {},
    },
    storage: {
      async getDirectory() {
        return {
          async getDirectoryHandle() {
            return {
              async getFileHandle() {
                return {
                  async createWritable() {
                    return {
                      write: async c => { writtenChunks.push(new Uint8Array(c)); },
                      close: async () => {},
                      abort: async () => {},
                    };
                  },
                  async getFile() { return new Blob(writtenChunks, {type: 'video/mp4'}); },
                };
              },
              async removeEntry(name) { removedEntries.push(name); },
            };
          },
        };
      },
    },
  });
  try {
    const opfsSource = await createArchiveMediaSource({
      file,
      key,
      descriptor,
      fallbackBlobMaxBytes: 1024,
      handshakeTimeoutMs: 20,
    });
    assert.equal(opfsSource.mode, 'opfs');
    assert.ok(opfsSource.url.startsWith('blob:'));
    assert.equal(writtenChunks.reduce((sum, c) => sum + c.length, 0), payload.length);
    opfsSource.release();
    assert.equal(removedEntries.length, 1);

    // 6) Aborted OPFS write cleans up temporary entry and rejects with AbortError.
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    await assert.rejects(
      createArchiveMediaSource({file, key, descriptor, fallbackBlobMaxBytes: 1024, signal: abortCtrl.signal}),
      err => err.name === 'AbortError'
    );
  } finally {
    restoreNavOpfs();
  }

  // 7) SW register failure and controller postMessage failure fall back cleanly.
  const restoreNavThrow = stubGlobal('navigator', {
    serviceWorker: {
      controller: {postMessage() { throw new Error('postMessage failed'); }},
      ready: Promise.resolve({}),
      register: () => Promise.reject(new Error('register blocked')),
      addEventListener: () => {},
    },
  });
  try {
    const fallback1 = await createArchiveMediaSource({file, key, descriptor, fallbackBlobMaxBytes: payload.length});
    assert.equal(fallback1.mode, 'blob');
    fallback1.release();
  } finally {
    restoreNavThrow();
  }

  const restoreNavPostThrow = stubGlobal('navigator', {
    serviceWorker: {
      controller: {postMessage() { throw new Error('channel error'); }},
      ready: Promise.resolve({}),
      register: () => Promise.resolve({}),
      addEventListener: () => {},
    },
  });
  try {
    const fallback2 = await createArchiveMediaSource({file, key, descriptor, fallbackBlobMaxBytes: payload.length});
    assert.equal(fallback2.mode, 'blob');
    fallback2.release();
  } finally {
    restoreNavPostThrow();
  }

  // 8) OPFS write failure cleans up and falls through to large-video error.
  const failedRemovals = [];
  const restoreNavOpfsFail = stubGlobal('navigator', {
    storage: {
      async getDirectory() {
        return {
          async getDirectoryHandle() {
            return {
              async getFileHandle() {
                return {
                  async createWritable() {
                    return {
                      write: async () => { throw new Error('disk full'); },
                      close: async () => {},
                      abort: async () => {},
                    };
                  },
                };
              },
              async removeEntry(name) { failedRemovals.push(name); },
            };
          },
        };
      },
    },
  });
  try {
    await assert.rejects(
      createArchiveMediaSource({file, key, descriptor, fallbackBlobMaxBytes: 1024}),
      /too large to play without local streaming/
    );
    assert.equal(failedRemovals.length, 1);
  } finally {
    restoreNavOpfsFail();
  }
});

test('mountClassArchiveView wires createArchiveMediaSource for video playback and releases on clear/close', async () => {
  const payload = makePatternBytes(16 * 1024);
  const {file, key, inspected} = await buildArchive(payload);

  class FakeElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.className = '';
      this.textContent = '';
      this.hidden = false;
      this.disabled = false;
      this.dataset = {};
      this.attributes = new Map();
      this.children = [];
      this.listeners = new Map();
      this.classList = {add: () => {}, remove: () => {}};
      this.value = '';
      this.open = true;
      this.src = '';
      this.currentTime = 0;
      this.duration = 10;
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    removeAttribute(k) { this.attributes.delete(k); if (k === 'src') this.src = ''; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatch(type, event = {}) {
      for (const fn of this.listeners.get(type) || []) fn(event);
    }
    focus() {}
    pause() {}
    load() {}
    play() { return Promise.resolve(); }
    querySelector(sel) {
      if (sel === 'video') return this.children.find(c => c.tagName === 'VIDEO') || null;
      return this._slots?.[sel] || null;
    }
    querySelectorAll(sel) {
      if (sel === 'video,audio') return this.children.filter(c => c.tagName === 'VIDEO' || c.tagName === 'AUDIO');
      return [];
    }
  }

  const dialog = new FakeElement('dialog');
  const slots = {};
  for (const name of [
    '[data-archive-picker]', '[data-archive-view]', '[data-archive-list]', '[data-archive-status]',
    '[data-archive-import]', '[data-archive-file]', '[data-archive-breadcrumb]', '[data-archive-items]',
    '[data-archive-detail]', '[data-archive-item-title]', '[data-archive-media]', '[data-archive-snapshot]',
    '[data-archive-back]',
  ]) {
    slots[name] = new FakeElement('div');
  }
  dialog._slots = slots;

  const savedRecord = {
    owner: OWNER_ID,
    id: inspected.envelope.signature,
    file,
    key,
    manifest: inspected.manifest,
    media: inspected.media,
    completion: inspected.completion,
    imported_at: Date.now(),
    size: file.size,
  };
  const fakeIdb = {
    open() {
      const req = {};
      queueMicrotask(() => {
        req.result = {
          transaction() {
            const tx = {
              objectStore() {
                return {
                  index: () => ({getAll: () => { const r = {}; queueMicrotask(() => { r.result = [savedRecord]; r.onsuccess?.(); tx.oncomplete?.(); }); return r; }}),
                  get: () => { const r = {}; queueMicrotask(() => { r.result = savedRecord; r.onsuccess?.(); tx.oncomplete?.(); }); return r; },
                };
              },
            };
            return tx;
          },
        };
        req.onsuccess?.();
      });
      return req;
    },
  };

  const {bound, controller} = createFakeSwEnv();
  const restoreDoc = stubGlobal('document', {
    createElement: tag => new FakeElement(tag),
    createTextNode: text => ({textContent: text}),
  });
  const restoreIdb = stubGlobal('indexedDB', fakeIdb);
  const restoreNav = stubGlobal('navigator', {
    serviceWorker: {
      controller,
      ready: Promise.resolve({}),
      register: () => Promise.resolve({}),
      addEventListener: () => {},
    },
  });
  try {
    let accountId = OWNER_ID;
    const api = mountClassArchiveView(dialog, {getAccountId: () => accountId});
    await api.openPicker();
    const row = slots['[data-archive-list]'].children[0];
    const openBtn = row.children[0];
    openBtn.dispatch('click');
    await new Promise(r => setTimeout(r, 30));

    const playBtn = slots['[data-archive-media]'].children[0];
    assert.equal(playBtn.textContent, 'Play video');
    playBtn.dispatch('click');
    await new Promise(r => setTimeout(r, 30));

    const video = slots['[data-archive-media]'].querySelector('video');
    assert.ok(video);
    assert.ok(video.src.startsWith(ARCHIVE_MEDIA_PREFIX));
    assert.equal(bound.sessions.size, 1);

    // Triggering an account-change error during range fetch calls onError and clears media.
    accountId = 'switched-user';
    const denied = await handleArchiveMediaFetch(
      new Request('https://app.example' + video.src, {headers: {Range: 'bytes=0-15'}}),
      bound.sessions,
      {clientId: 'client-1'}
    );
    assert.equal(denied.status, 403);
    assert.equal(bound.sessions.size, 0);

    dialog.dispatch('close');
  } finally {
    restoreNav();
    restoreIdb();
    restoreDoc();
  }
});
