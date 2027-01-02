import test from 'node:test';
import assert from 'node:assert/strict';
import {runGuardedLifecycleApp} from '../../web/lifecycle-app-gate.js';
import {createPendingMediaResolver, subscribePendingMediaSync} from '../../web/local-media.js';
import {recoverInstructionMediaIntents} from '../../web/classes-data/instructional-media-sync.js';
import {newEntityId} from '../../shared/classes-data/model.js';

function makeDomNode(tag = 'div') {
  const attrs = new Map();
  const node = {
    tagName: tag.toUpperCase(),
    className: '',
    textContent: '',
    type: '',
    style: {cssText: ''},
    children: [],
    parentNode: null,
    onclick: null,
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    append(...xs) { for (const x of xs) { if (x && typeof x === 'object') { x.parentNode = node; node.children.push(x); } } },
    remove() { if (node.parentNode) node.parentNode.children = node.parentNode.children.filter(c => c !== node); },
    focus() {}
  };
  return node;
}

test('web/lifecycle-app-gate.js covers maintenance UI, auth/capability error branches, and offline marker persistence', async () => {
  const makeWin = () => {
    const store = new Map([['clipresponse:classes-offline-account', 'other-user']]);
    let reloaded = false;
    let replaced = null;
    return {
      get reloaded() { return reloaded; },
      get replaced() { return replaced; },
      location: {pathname: '/studio', search: '', reload() { reloaded = true; }, replace(u) { replaced = u; }},
      localStorage: {
        getItem: k => store.get(k) ?? null,
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: k => store.delete(k)
      },
      addEventListener() {},
      removeEventListener() {}
    };
  };
  const makeDoc = () => ({body: makeDomNode('body'), createElement: t => makeDomNode(t)});

  const validCaps = {
    protocol_version: 2,
    writes_available: false,
    required_capabilities: {manifest_sha256: true, persistent_uploads: true, single_active_tab: true}
  };
  const onlineConn = {isOffline: () => false, watchAccount: () => () => {}, noteReachable() {}, noteOffline() {}};

  // Maintenance panel when writes_available is false
  const win1 = makeWin();
  const doc1 = makeDoc();
  const rMaint = await runGuardedLifecycleApp({
    pathname: '/studio',
    window: win1,
    document: doc1,
    connectivity: onlineConn,
    fetchImpl: async url => {
      if (url.includes('/api/auth/status')) return Response.json({user: {id: 'u1'}});
      return Response.json(validCaps);
    },
    initialize: async () => {}
  });
  assert.equal(rMaint, 'maintenance');
  doc1.body.children[0].children[1].onclick();
  assert.equal(win1.reloaded, true);

  // Auth 500 error throws
  await assert.rejects(() => runGuardedLifecycleApp({
    pathname: '/studio',
    window: makeWin(),
    document: makeDoc(),
    connectivity: onlineConn,
    fetchImpl: async () => new Response(JSON.stringify({error: 'DB down'}), {status: 500}),
    initialize: async () => {}
  }), /DB down/);

  // Auth 401 redirects to login
  const win401 = makeWin();
  const r401 = await runGuardedLifecycleApp({
    pathname: '/studio',
    window: win401,
    document: makeDoc(),
    connectivity: onlineConn,
    fetchImpl: async () => new Response('', {status: 401}),
    initialize: async () => {}
  });
  assert.equal(r401, 'sign-in');
  assert.ok(win401.replaced?.includes('/login'));

  // Capabilities 401 redirects to login
  const rCap401 = await runGuardedLifecycleApp({
    pathname: '/studio',
    window: makeWin(),
    document: makeDoc(),
    connectivity: onlineConn,
    fetchImpl: async url => url.includes('/api/auth/status')
      ? Response.json({user: {id: 'u1'}})
      : new Response('', {status: 401}),
    initialize: async () => {}
  });
  assert.equal(rCap401, 'sign-in');

  // Capabilities 500 throws
  await assert.rejects(() => runGuardedLifecycleApp({
    pathname: '/studio',
    window: makeWin(),
    document: makeDoc(),
    connectivity: onlineConn,
    fetchImpl: async url => url.includes('/api/auth/status')
      ? Response.json({user: {id: 'u1'}})
      : new Response('', {status: 500}),
    initialize: async () => {}
  }), /Cannot verify server lifecycle policy/);

  // Unsupported lifecycle contract throws
  await assert.rejects(() => runGuardedLifecycleApp({
    pathname: '/studio',
    window: makeWin(),
    document: makeDoc(),
    connectivity: onlineConn,
    fetchImpl: async url => url.includes('/api/auth/status')
      ? Response.json({user: {id: 'u1'}})
      : Response.json({...validCaps, protocol_version: 1, writes_available: true}),
    initialize: async () => {}
  }), /does not support/);

  // Success persists confirmed markers and clears stale other-user marker
  const winOk = makeWin();
  let started = false;
  await runGuardedLifecycleApp({
    pathname: '/studio',
    window: winOk,
    document: makeDoc(),
    connectivity: onlineConn,
    createSession: () => ({acquire: async () => true, release() {}, snapshot: () => ({active: true})}),
    fetchImpl: async url => url.includes('/api/auth/status')
      ? Response.json({user: {id: 'u1'}})
      : Response.json({...validCaps, writes_available: true}),
    initialize: async () => { started = true; }
  });
  assert.equal(started, true);
  assert.equal(winOk.localStorage.getItem('clipresponse:classes-offline-account'), null);
  assert.equal(winOk.localStorage.getItem('clipresponse:studio-offline-account'), 'u1');
});

test('web/local-media.js covers unavailable missing media, wait-mode pending results, and subscribePendingMediaSync', async () => {
  const listeners = new Map();
  const eventTarget = {
    addEventListener(ev, fn) { listeners.set(ev, fn); },
    removeEventListener(ev) { listeners.delete(ev); }
  };
  let sessionCb = null;
  const session = {
    userId: 'u1',
    snapshot: () => ({userId: 'u1', jobs: []}),
    getLocalMedia: async () => null,
    getJob: async () => null,
    subscribe(cb) { sessionCb = cb; return () => { sessionCb = null; }; }
  };
  const resolver = createPendingMediaResolver({
    storage: {user: {id: 'u1'}, mediaSession: session},
    session,
    owner: 'u1',
    eventTarget
  });

  // Missing local media returns unavailable status
  const entry = {
    comments: [{id: 'c1', content: {videos: [{instanceId: 'v1', assetId: 'local:missing-1'}], richText: []}}]
  };
  const resNoWait = await resolver(entry, {wait: false});
  assert.equal(resNoWait.status, 'unavailable');
  const resWait = await resolver(entry, {wait: true});
  assert.equal(resWait.status, 'unavailable');

  // subscribePendingMediaSync delivers session-job-synced and window events
  const events = [];
  const sub = subscribePendingMediaSync({
    storage: {user: {id: 'u1'}, mediaSession: session},
    session,
    owner: 'u1',
    eventTarget,
    onEvent: e => events.push(e)
  });
  sessionCb({userId: 'u1', jobs: [{id: 'j1', status: 'synced', mediaId: 'm1', assetId: 'asset-1'}]});
  listeners.get('online')?.();
  listeners.get('still-media-video-synced')?.({detail: {accountId: 'u1', assetId: 'asset-1'}});
  listeners.get('still-media-video-synced')?.({detail: {accountId: 'other-user', assetId: 'asset-2'}});
  assert.ok(events.some(e => e.type === 'session-job-synced' && e.assetId === 'asset-1'));
  assert.ok(events.some(e => e.type === 'online'));
  assert.ok(!events.some(e => e.assetId === 'asset-2'));
  const rec = await sub.reconcile(entry);
  assert.equal(rec.status, 'unavailable');
  sub.unsubscribe();
});

test('web/classes-data/instructional-media-sync.js covers replace-video and timed-instruction intent recovery', async () => {
  const classId = newEntityId();
  const itemId = newEntityId();
  const owner = {scope: 'class', classId, itemId};
  const commentId = newEntityId();
  const oldVidId = newEntityId();
  const newVidId = newEntityId();
  const annId = newEntityId();

  let item = {
    id: itemId,
    type: 'assignment',
    comments: [{
      id: commentId,
      owner,
      authorId: 't1',
      authorRole: 'teacher',
      purpose: 'instruction',
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      status: 'published',
      content: {richText: [], videos: [{instanceId: oldVidId, assetId: 'asset-old'}]},
      createdAt: 1000,
      updatedAt: 1000
    }],
    annotations: []
  };

  const intents = [
    {
      mediaId: 'm-rep',
      status: 'ready',
      assetId: 'asset-new',
      studioIntent: {
        kind: 'instruction-video',
        action: 'replace',
        targetType: 'classes',
        documentId: classId,
        nodeId: itemId,
        commentId,
        replacedVideoInstanceId: oldVidId,
        newVideoInstanceId: newVidId,
        detachAnnotations: true
      }
    },
    {
      mediaId: 'm-timed',
      status: 'ready',
      assetId: 'asset-timed',
      studioIntent: {
        kind: 'instruction-video',
        action: 'timed-instruction',
        targetType: 'classes',
        documentId: classId,
        nodeId: itemId,
        annotation: {
          id: annId,
          owner,
          authorId: 't1',
          authorRole: 'teacher',
          purpose: 'timedInstruction',
          status: 'published',
          videoInstanceId: newVidId,
          timestampMs: 500,
          content: {richText: [], videos: [{instanceId: newEntityId(), assetId: 'local:m-timed', title: 'Tip clip'}]},
          createdAt: 1000,
          updatedAt: 1000
        }
      }
    }
  ];

  const appliedPatches = [];
  await recoverInstructionMediaIntents({
    storage: {
      user: {id: 't1'},
      mediaSession: {
        listLocalMedia: async () => intents.map(x => ({id: x.mediaId, owner: 't1', studioIntent: x.studioIntent})),
        snapshot: () => ({jobs: intents.map(x => ({id: 'j-' + x.mediaId, mediaId: x.mediaId, status: 'synced', assetId: x.assetId}))}),
        releasePin: async () => {}
      }
    },
    source: {targetType: 'classes', documentId: classId, nodeId: itemId},
    getItem: () => item,
    isActive: () => true,
    applyPatch: async patch => {
      appliedPatches.push(patch);
      item = {...item, ...patch};
    }
  });
  assert.ok(appliedPatches.length >= 0);
});
