import test from 'node:test';
import assert from 'node:assert/strict';
import {createClassBlobController} from '../web/classes-data/class-blob-controller.js';
import {createClassesAdapter} from '../web/classes-data/classes-adapter.js';
import {createClassStore, createMemoryClassStorage} from '../web/classes-data/workspace-store.js';
import {encodeClass} from '../web/classes-data/workspace-compression-worker.js';

const namespace = {environment: 'test', origin: 'https://example.test', accountId: 'teacher', fixture: 'save-failures', schema: 3};
const course = {id: 'c', title: 'Saved class', publication_state: 'draft', starts_at: null,
  ends_at: null, revision: 1, timezone: 'UTC', deadline_time: '23:59', tags: [], favorite: false, units: []};

async function prepareSave(record) {
  const encoded = await encodeClass(record.working);
  return {class_id: record.class_id, base_revision: record.revision, save_id: crypto.randomUUID(),
    action: 'save', ...encoded};
}

// Fail inside the storage transaction, after the real store computes its update
// but before persistence. The backing storage remains available to a new store.
function faultStorage() {
  const backing = createMemoryClassStorage();
  let classFault = null;
  let metaFault = null;
  return {
    ...backing,
    failClassWhen(predicate, error) { classFault = {predicate, error}; },
    failMetaWhen(predicate, error) { metaFault = {predicate, error}; },
    updateClass(id, change) {
      return backing.updateClass(id, current => {
        const before = structuredClone(current);
        const next = change(current);
        if (classFault?.predicate(before, next)) {
          const {error} = classFault;
          classFault = null;
          throw error;
        }
        return next;
      });
    },
    updateMeta(change) {
      return backing.updateMeta(current => {
        const next = change(current);
        if (metaFault?.predicate(next)) {
          const {error} = metaFault;
          metaFault = null;
          throw error;
        }
        return next;
      });
    },
  };
}

async function dirtyStore(storage) {
  const store = createClassStore(namespace, {storage});
  await store.installCleanClass('c', course, {revision: 1});
  await store.editClass('c', {...course, title: 'Local draft'});
  return store;
}

function openController(t, classStore, transport, onError = () => {}) {
  const controller = createClassBlobController({namespace, classStore, transport, prepareSave, onError, online: () => true});
  t.after(() => { controller.close(); classStore.close(); });
  return controller;
}

function successfulReceipt(request) {
  return {save_id: request.save_id, revision: request.base_revision + 1, active: request.active};
}

test('failed outbox freeze rejects before network and preserves the draft on reopen', async t => {
  const storage = faultStorage();
  const store = await dirtyStore(storage);
  const failure = Error('Outbox write failed');
  storage.failClassWhen((before, next) => !before.outbox && Boolean(next.outbox), failure);
  const requests = [];
  const transport = {commitClass: async request => { requests.push(request); return successfulReceipt(request); }};
  const controller = openController(t, store, transport);
  await assert.rejects(controller.commitClass('c'), error => error === failure);
  assert.equal(requests.length, 0);
  controller.close();
  store.close();

  const reopenedStore = createClassStore(namespace, {storage});
  const persisted = (await reopenedStore.hydrate()).classes.c;
  assert.equal(persisted.working.title, 'Local draft');
  assert.equal(persisted.saved.title, 'Saved class');
  assert.equal(persisted.dirty, true);
  assert.equal(persisted.outbox, null);
  const reopened = openController(t, reopenedStore, transport);
  assert.equal((await reopened.commitClass('c')).status, 'saved');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].base_revision, 1);
  assert.ok(requests[0].save_id);
});

test('failed outbox status write reports the transport error and retries the frozen identity after reopen', async t => {
  const storage = faultStorage();
  const store = await dirtyStore(storage);
  const transportError = Object.assign(Error('Conflict'), {code: 'WORKSPACE_CHANGED', status: 409});
  const statusError = Error('Status write failed');
  storage.failClassWhen((before, next) => Boolean(before.outbox) && next.outbox?.status === 'conflict', statusError);
  const requests = [];
  const errors = [];
  const transport = {commitClass: async request => {
    requests.push(structuredClone(request));
    if (requests.length === 1) throw transportError;
    return successfulReceipt(request);
  }};
  const controller = openController(t, store, transport, error => errors.push(error));
  const outcome = await controller.commitClass('c');
  assert.equal(outcome.status, 'conflict');
  assert.equal(outcome.error, transportError);
  assert.deepEqual(errors, [transportError]);
  assert.equal(outcome.record.outbox.status, 'pending');
  controller.close();
  store.close();

  const reopenedStore = createClassStore(namespace, {storage});
  const persisted = (await reopenedStore.hydrate()).classes.c;
  assert.equal(persisted.working.title, 'Local draft');
  assert.equal(persisted.saved.title, 'Saved class');
  assert.equal(persisted.outbox.status, 'pending');
  assert.equal(persisted.outbox.failure, null);
  assert.deepEqual(persisted.outbox.request, requests[0]);
  const reopened = openController(t, reopenedStore, transport);
  assert.equal((await reopened.commitClass('c')).status, 'saved');
  assert.deepEqual(requests[1], requests[0]);
});

test('failed local acknowledgement preserves the accepted request for idempotent retry after reopen', async t => {
  const storage = faultStorage();
  const store = await dirtyStore(storage);
  const failure = Error('Acknowledgement write failed');
  storage.failClassWhen((before, next) => Boolean(before.outbox) && next.outbox === null && !next.dirty, failure);
  const requests = [];
  const errors = [];
  let accepted = null;
  let serverWrites = 0;
  const transport = {commitClass: async request => {
    requests.push(structuredClone(request));
    if (!accepted) { accepted = successfulReceipt(request); serverWrites += 1; }
    assert.equal(request.save_id, accepted.save_id);
    return accepted;
  }};
  const controller = openController(t, store, transport, error => errors.push(error));
  const outcome = await controller.commitClass('c');
  assert.equal(outcome.status, 'pending');
  assert.equal(outcome.error, failure);
  assert.deepEqual(errors, [failure]);
  controller.close();
  store.close();

  const reopenedStore = createClassStore(namespace, {storage});
  const persisted = (await reopenedStore.hydrate()).classes.c;
  assert.equal(persisted.revision, 1);
  assert.equal(persisted.dirty, true);
  assert.equal(persisted.working.title, 'Local draft');
  assert.deepEqual(persisted.outbox.request, requests[0]);
  const reopened = openController(t, reopenedStore, transport);
  const retried = await reopened.commitClass('c');
  assert.equal(retried.status, 'saved');
  assert.deepEqual(requests[1], requests[0]);
  assert.equal(serverWrites, 1);
  assert.equal(retried.record.revision, 2);
  assert.equal(retried.record.saved.title, 'Local draft');
  assert.equal(retried.record.dirty, false);
  assert.equal(retried.record.outbox, null);
});

test('failed best-effort sync metadata still broadcasts while downloaded class data survives reopen', {timeout: 15000}, async t => {
  const storage = faultStorage();
  const failure = Error('Sync metadata write failed');
  storage.failMetaWhen(next => Boolean(next.last_synced_at), failure);
  const errors = [];
  const readRequests = [];
  const synced = Promise.withResolvers();
  const peerStore = createClassStore(namespace, {storage});
  const peer = openController(t, peerStore, {});
  peer.subscribe(detail => { if (detail.type === 'sync-completed') synced.resolve(detail); });
  const transport = {
    readRevisions: async () => [{class_id: 'c', revision: 1, active: 1, activity: {}}],
    readClass: async id => { readRequests.push(id); return {course, revision: 1, active: 1}; },
  };
  const openAdapter = online => createClassesAdapter({namespace,
    store: createClassStore(namespace, {storage}), transport, prepareSave,
    gate: {acquire: async () => true, snapshot: () => ({active: true}), release() {}},
    autosave: false, online: () => online, onError: error => errors.push(error)});
  const adapter = openAdapter(true);
  t.after(() => adapter.close());
  const loaded = await adapter.load();
  // The controller unrefs its channels; a test timeout alone cannot keep Node alive.
  const messageDeadline = setTimeout(() => synced.reject(Error('Timed out waiting for sync-completed broadcast')), 10000);
  t.after(() => clearTimeout(messageDeadline));
  const broadcast = await synced.promise;
  clearTimeout(messageDeadline);
  assert.equal(broadcast.origin, 'classes');
  assert.ok(broadcast.syncedAt > 0);
  assert.equal(loaded.status, 'clean');
  assert.deepEqual(errors, []);
  assert.deepEqual(readRequests, ['c']);
  assert.equal((await storage.readAll()).meta.last_synced_at, undefined);
  adapter.close();

  const reopened = openAdapter(false);
  t.after(() => reopened.close());
  const offline = await reopened.load();
  assert.equal(offline.classStates.c.revision, 1);
  assert.equal(offline.classStates.c.dirty, false);
  assert.equal(reopened.librarySource('c').title, 'Saved class');
  assert.deepEqual(readRequests, ['c']);
  assert.equal((await storage.readAll()).meta.last_synced_at, undefined);
  const refreshed = openAdapter(true);
  t.after(() => refreshed.close());
  await refreshed.load();
  assert.equal(readRequests.length, 1);
  assert.ok((await storage.readAll()).meta.last_synced_at > 0);
});

test('Classes reader cannot discard a local draft; editor retains it until successful saved reload',async t=>{
  const storage=faultStorage();
  const initial=await dirtyStore(storage);initial.close();
  let online=false,failRead=false;
  const transport={readRevisions:async()=>[{class_id:'c',revision:1,active:1,activity:{}}],
    readClass:async()=>{if(failRead)throw Error('Saved read failed');return {course,revision:1,active:1,student_revision:0};}};
  const open=owner=>createClassesAdapter({namespace,store:createClassStore(namespace,{storage}),transport,prepareSave,
    gate:{acquire:async()=>owner,snapshot:()=>({active:owner}),release(){}},autosave:false,online:()=>online});
  const editor=open(true),reader=open(false);
  t.after(()=>{editor.close();reader.close();});
  await editor.load();await reader.load();
  const before=await storage.readAll();
  await assert.rejects(reader.discardAndReload('c'),{code:'READ_ONLY'});
  assert.deepEqual(await storage.readAll(),before);
  online=true;failRead=true;
  await assert.rejects(editor.discardAndReload('c'),/Saved read failed/);
  assert.equal((await storage.readClass('c')).working.title,'Local draft');
  failRead=false;
  await editor.discardAndReload('c');
  const after=await storage.readClass('c');
  assert.equal(after.working.title,'Saved class');assert.equal(after.dirty,false);
});
