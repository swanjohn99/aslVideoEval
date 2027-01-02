import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {
  createStudioConnectivity,
  DEFAULT_REQUEST_TIMEOUT_MS,
  isConnectivityError,
  STARTUP_AUTH_TIMEOUT_MS
} from '../../web/studio-connectivity.js';
import {runGuardedLifecycleApp} from '../../web/lifecycle-app-gate.js';
import {
  CLASSES_OFFLINE_ACCOUNT_MARKER,
  resolveClassesShellSession
} from '../../web/classes-data/classes-shell-session.js';
import {createBrowserMediaStore, DOMAIN_MEDIA_PIN_PREFIX, isProtectedDomainPin} from '../../web/browser-media-store.js';
import {
  acceptInstructionVideo,
  markInstructionIntentPersisted,
  releaseUnusedInstructionMediaPins
} from '../../web/classes-data/instructional-media-sync.js';
import {buildAddInstructionPatch} from '../../web/studio-authoring-mutations.js';
import {createIndexedClassStorage} from '../../web/classes-data/workspace-store.js';
import {createLibraryWorkspace} from '../../web/classes-data/library-workspace.js';
import {saveLibraryAuthoringPatch} from '../../web/classes-data/library-authoring-source.js';
import {createLibraryMediaResolver} from '../../web/classes-data/library-pending-media.js';

function createDeferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return {promise, resolve, reject};
}

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: k => map.has(k) ? map.get(k) : null,
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
    has: k => map.has(k)
  };
}

function ownerGate(active = true) {
  return {
    acquire: async () => active,
    release() {},
    snapshot: () => ({active, state: active ? 'active' : 'blocked'})
  };
}

const jsonEncode = entry => new TextEncoder().encode(JSON.stringify(entry));
const jsonDecode = bytes => JSON.parse(new TextDecoder().decode(bytes));

async function hasDomainPin(store, accountId, mediaId) {
  const rec = await store.getMedia(mediaId, accountId);
  const pins = rec?.pins || [];
  return Array.isArray(pins) && pins.some(pin => isProtectedDomainPin(pin) && String(pin).startsWith(DOMAIN_MEDIA_PIN_PREFIX));
}

// ---------------------------------------------------------------------------
// 1. Classes startup with misleading navigator.onLine === true
// ---------------------------------------------------------------------------
test('Classes shell session falls back for verified teacher and student accounts on transport failure while navigator.onLine is true', async () => {
  for (const role of ['teaching', 'participating']) {
    const connectivity = createStudioConnectivity({
      navigator: {onLine: true},
      window: new EventTarget(),
      fetcher: async () => { throw new TypeError('unreachable'); }
    });
    const storage = makeMemoryStorage({[CLASSES_OFFLINE_ACCOUNT_MARKER]: 'acct-1'});
    const user = {id: 'acct-1', display_name: role, studio_view: role};

    const resolved = await resolveClassesShellSession({
      account: 'acct-1',
      parsedUser: user,
      cachedShell: true,
      storage,
      navigator: {onLine: true},
      connectivity,
      readStatus: async () => { throw new TypeError('Failed to fetch'); }
    });

    assert.ok(resolved);
    assert.equal(resolved.account, 'acct-1');
    assert.equal(resolved.parsedUser.studio_view, role);
    assert.equal(resolved.offlineFallback, true);
    assert.equal(resolved.shellAccountMatches, true);
    assert.equal(connectivity.isOffline(), true);
    assert.equal(storage.getItem(CLASSES_OFFLINE_ACCOUNT_MARKER), 'acct-1');
  }
});

test('Classes shell session bounds stalled status requests and falls back for verified accounts', async () => {
  const connectivity = createStudioConnectivity({
    navigator: {onLine: true},
    window: new EventTarget(),
    fetcher: async () => new Promise(() => {})
  });
  const storage = makeMemoryStorage({[CLASSES_OFFLINE_ACCOUNT_MARKER]: 'acct-2'});
  const user = {id: 'acct-2', studio_view: 'participating'};
  let receivedSignal = null;

  const resolved = await resolveClassesShellSession({
    account: 'acct-2',
    parsedUser: user,
    cachedShell: true,
    storage,
    navigator: {onLine: true},
    connectivity,
    startupAuthTimeoutMs: 25,
    readStatus: async opts => {
      receivedSignal = opts?.signal ?? null;
      return new Promise(() => {});
    }
  });

  assert.ok(receivedSignal);
  assert.equal(receivedSignal.aborted, true);
  assert.equal(resolved.offlineFallback, true);
  assert.equal(resolved.account, 'acct-2');
  assert.equal(resolved.parsedUser.studio_view, 'participating');
  assert.equal(connectivity.isOffline(), true);
});

test('Classes shell session never falls back on 401, 403, 500, logout or unverified account', async () => {
  const makeConnectivity = () => createStudioConnectivity({
    navigator: {onLine: true},
    window: new EventTarget(),
    fetcher: async () => ({ok: false, status: 500})
  });

  // 401 handled by readStatus returning null -> clears marker and returns null
  {
    const storage = makeMemoryStorage({[CLASSES_OFFLINE_ACCOUNT_MARKER]: 'acct-1'});
    const resolved = await resolveClassesShellSession({
      account: 'acct-1',
      parsedUser: {id: 'acct-1'},
      cachedShell: true,
      storage,
      navigator: {onLine: true},
      connectivity: makeConnectivity(),
      readStatus: async () => null
    });
    assert.equal(resolved, null);
    assert.equal(storage.has(CLASSES_OFFLINE_ACCOUNT_MARKER), false);
  }

  // Explicit 403 denial -> rejects, never falls back, does not mark offline
  {
    const connectivity = makeConnectivity();
    const storage = makeMemoryStorage({[CLASSES_OFFLINE_ACCOUNT_MARKER]: 'acct-1'});
    await assert.rejects(resolveClassesShellSession({
      account: 'acct-1',
      parsedUser: {id: 'acct-1'},
      cachedShell: true,
      storage,
      navigator: {onLine: true},
      connectivity,
      readStatus: async () => { throw Object.assign(new Error('Forbidden'), {status: 403}); }
    }), /Forbidden/);
    assert.equal(connectivity.isOffline(), false);
  }

  // Logged-out / missing marker -> rejects on transport failure, never falls back
  {
    const connectivity = makeConnectivity();
    const storage = makeMemoryStorage();
    await assert.rejects(resolveClassesShellSession({
      account: 'acct-1',
      parsedUser: {id: 'acct-1'},
      cachedShell: true,
      storage,
      navigator: {onLine: true},
      connectivity,
      readStatus: async () => { throw new TypeError('Failed to fetch'); }
    }), /Failed to fetch/);
    assert.equal(connectivity.isOffline(), true);
  }

  // Mismatched marker -> rejects on transport failure, never falls back
  {
    const connectivity = makeConnectivity();
    const storage = makeMemoryStorage({[CLASSES_OFFLINE_ACCOUNT_MARKER]: 'other-account'});
    await assert.rejects(resolveClassesShellSession({
      account: 'acct-1',
      parsedUser: {id: 'acct-1'},
      cachedShell: true,
      storage,
      navigator: {onLine: true},
      connectivity,
      readStatus: async () => { throw new TypeError('Failed to fetch'); }
    }), /Failed to fetch/);
  }
});

// ---------------------------------------------------------------------------
// 2. Deterministic media pin retention ordering (Library durable mutations + ack cleanup)
// ---------------------------------------------------------------------------
test('Library ack cleanup finishes before revision advances and preserves newer durably persisted video pins across interleavings', async () => {
  const mediaIdb = new IDBFactory();
  const libIdb = new IDBFactory();
  const store = createBrowserMediaStore({indexedDB: mediaIdb, accountId: 'teacher-1', dbName: 'media-p7-corr'});
  const session = {
    userId: 'teacher-1',
    ready: Promise.resolve(),
    store,
    submissionJournal: store,
    async saveLocal({blob, kind = 'upload', context = {}}) {
      return store.saveLocal({blob, owner: 'teacher-1', kind, metadata: context});
    },
    async acceptMedia({mediaId, destination, target, mutation}) {
      return store.acceptMedia({mediaId, destination, target, mutation, owner: 'teacher-1'});
    },
    async awaitSynced(jobId) {
      const job = await store.getJob(jobId, 'teacher-1');
      if (job?.status === 'synced') return job;
      return new Promise(() => {});
    },
    subscribe() { return () => {}; }
  };
  const mediaStorage = {user: {id: 'teacher-1'}, mediaSession: session, records: new Map()};

  const commit1Entered = createDeferred();
  const commit1Release = createDeferred();
  let libRev = 0;
  let commitCount = 0;
  const libStorage = createIndexedClassStorage({
    environment: 'staging-classes2',
    origin: 'http://localhost',
    accountId: 'teacher-1',
    fixture: 'library-p7-corr-lesson',
    schema: 5
  }, libIdb, {recordStore: 'libraryEntries'});

  const workspace = createLibraryWorkspace({
    accountId: 'teacher-1',
    type: 'lesson',
    storage: libStorage,
    encode: jsonEncode,
    decode: jsonDecode,
    online: () => true,
    mediaStorage,
    resolveMedia: createLibraryMediaResolver({storage: mediaStorage}),
    transport: {
      async manifest() { return {library_revision: libRev, entries: []}; },
      async read() { throw new Error('unexpected read'); },
      async commit(box) {
        commitCount++;
        if (commitCount === 1) {
          commit1Entered.resolve();
          await commit1Release.promise;
        }
        libRev++;
        return {entry_id: box.id, library_type: 'lesson', save_id: box.save_id, revision: box.revision + 1, library_revision: libRev};
      }
    }
  });

  try {
    await workspace.save({id: 'les-1', library_type: 'lesson', title: 'Lesson 1', revision: 0, comments: [], annotations: []}, {backgroundCommit: true});
    await commit1Entered.promise;

    // Accept a newer video while commit 1 is still in flight.
    const srcLib = {accountId: 'teacher-1', workspace: 'lesson', documentId: 'les-1', nodeId: 'les-1'};
    const newerVid = await acceptInstructionVideo({
      storage: mediaStorage,
      file: new Blob(['newer'], {type: 'video/webm'}),
      source: srcLib,
      item: {id: 'les-1', title: 'Lesson 1'},
      commentId: 'cm-new-1',
      videoInstanceId: 'vi-new-1'
    });

    // Release commit 1 and wait for revision 1 to become visible in storage.
    commit1Release.resolve();
    let rec = null;
    for (let i = 0; i < 200; i++) {
      rec = await workspace.get('les-1');
      if (rec?.revision === 1) break;
      await new Promise(r => setImmediate(r));
    }
    assert.equal(rec?.revision, 1);

    // Immediately mark persisted and perform the durable Library mutation.
    // Because commit 1 completed pin cleanup before advancing revision to 1,
    // newerVid's pin is untouched.
    const patch = buildAddInstructionPatch(
      rec,
      {id: newerVid.commentId, assetId: newerVid.localRef, videoInstanceId: newerVid.videoInstanceId},
      {owner: {scope: 'library', libraryType: 'lesson', entryId: 'les-1', itemId: 'les-1'}, authorId: 'teacher-1'}
    ).patch;
    await saveLibraryAuthoringPatch({
      accountId: 'teacher-1',
      workspace,
      entryId: 'les-1',
      nodeId: 'les-1',
      patch,
      backgroundCommit: true
    });
    await markInstructionIntentPersisted({
      session,
      ownerId: 'teacher-1',
      source: srcLib,
      attachmentToken: newerVid.clientRequestId
    });
    assert.equal(await hasDomainPin(store, 'teacher-1', newerVid.mediaId), true);

    // Deterministic barrier proving read-ordering: even if a second video is durably
    // saved AND marked persisted between listDrafts() and readDocs(), its pin is retained.
    const secondVid = await acceptInstructionVideo({
      storage: mediaStorage,
      file: new Blob(['second'], {type: 'video/webm'}),
      source: srcLib,
      item: {id: 'les-1', title: 'Lesson 1'},
      commentId: 'cm-new-2',
      videoInstanceId: 'vi-new-2'
    });
    const listDraftsDone = createDeferred();
    const allowReadDocs = createDeferred();
    const origListDrafts = store.listDrafts.bind(store);
    store.listDrafts = async owner => {
      const result = await origListDrafts(owner);
      listDraftsDone.resolve();
      return result;
    };
    const cleanupPromise = releaseUnusedInstructionMediaPins({
      session,
      ownerId: 'teacher-1',
      workspace: 'lesson',
      documentId: 'les-1',
      readDocs: async () => {
        await allowReadDocs.promise;
        const current = await workspace.get('les-1');
        return {activeDocs: current ? [current] : [], preservedDocs: []};
      }
    });
    await listDraftsDone.promise;
    const latestDoc = await workspace.get('les-1');
    const patch2 = buildAddInstructionPatch(
      latestDoc,
      {id: secondVid.commentId, assetId: secondVid.localRef, videoInstanceId: secondVid.videoInstanceId},
      {owner: {scope: 'library', libraryType: 'lesson', entryId: 'les-1', itemId: 'les-1'}, authorId: 'teacher-1'}
    ).patch;
    await saveLibraryAuthoringPatch({
      accountId: 'teacher-1',
      workspace,
      entryId: 'les-1',
      nodeId: 'les-1',
      patch: patch2,
      backgroundCommit: true
    });
    await markInstructionIntentPersisted({
      session,
      ownerId: 'teacher-1',
      source: srcLib,
      attachmentToken: secondVid.clientRequestId
    });
    allowReadDocs.resolve();
    await cleanupPromise;

    assert.equal(await hasDomainPin(store, 'teacher-1', newerVid.mediaId), true);
    assert.equal(await hasDomainPin(store, 'teacher-1', secondVid.mediaId), true);
  } finally {
    commit1Release.resolve();
    workspace.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Startup authentication latency across Studio and Libraries
// ---------------------------------------------------------------------------
test('Studio and Library startup gates bound stalled auth/capability checks for verified accounts and preserve strict auth denials', async () => {
  assert.ok(STARTUP_AUTH_TIMEOUT_MS < DEFAULT_REQUEST_TIMEOUT_MS);
  assert.equal(isConnectivityError(Object.assign(new Error('Forbidden'), {status: 403}), {onLine: true}), false);
  assert.equal(isConnectivityError(new TypeError('Failed to fetch'), {onLine: true}), true);

  for (const pathname of ['/studio', '/library']) {
    const marker = pathname === '/studio' ? 'clipresponse:studio-offline-account' : 'clipresponse:library-offline-account';
    const connectivity = createStudioConnectivity({
      navigator: {onLine: true},
      window: new EventTarget(),
      fetcher: async () => new Promise(() => {})
    });
    const win = Object.assign(new EventTarget(), {
      navigator: {onLine: true},
      localStorage: makeMemoryStorage({[marker]: 'acct-9'}),
      location: {pathname, search: '', hash: '', replace() {}, reload() {}}
    });
    let startedAccount = null;
    const result = await runGuardedLifecycleApp({
      pathname,
      offlineUser: {id: 'acct-9'},
      startupAuthTimeoutMs: 25,
      connectivity,
      window: win,
      createSession: () => ownerGate(true),
      fetchImpl: async () => new Promise(() => {}),
      initialize: async gate => { startedAccount = gate.accountId; }
    });
    assert.equal(result, 'started');
    assert.equal(startedAccount, 'acct-9');
    assert.equal(connectivity.isOffline(), true);
    win.dispatchEvent(new Event('pagehide'));
  }

  // Account mismatch on /api/auth/status followed by stalled /api/lifecycle/capabilities must NOT fall back to old account
  {
    const connectivity = createStudioConnectivity({
      navigator: {onLine: true},
      window: new EventTarget(),
      fetcher: async () => new Promise(() => {})
    });
    const win = Object.assign(new EventTarget(), {
      navigator: {onLine: true},
      localStorage: makeMemoryStorage({'clipresponse:studio-offline-account': 'acct-old'}),
      location: {pathname: '/studio', search: '', hash: '', replace() {}, reload() {}}
    });
    await assert.rejects(runGuardedLifecycleApp({
      pathname: '/studio',
      offlineUser: {id: 'acct-old'},
      startupAuthTimeoutMs: 25,
      connectivity,
      window: win,
      createSession: () => ownerGate(true),
      fetchImpl: async path => {
        if (path === '/api/auth/status') {
          return {status: 200, ok: true, json: async () => ({user: {id: 'acct-new'}})};
        }
        return new Promise(() => {});
      },
      initialize: () => assert.fail('Must not boot old offline account after mismatch')
    }));
  }
});
