import test from 'node:test';
import assert from 'node:assert/strict';
import {createClassBlobController} from '../../web/classes-data/class-blob-controller.js';
import {createClassStore, createMemoryClassStorage} from '../../web/classes-data/workspace-store.js';
import {encodeClass, decodeClass} from '../../web/classes-data/workspace-compression-worker.js';

const course = {id: 'c', title: 'Accepted', publication_state: 'draft', starts_at: null,
  ends_at: null, revision: 1, timezone: 'UTC', deadline_time: '23:59', tags: [], favorite: false, units: []};
const namespace = label => ({environment: 'functional-sync', origin: 'https://example.test', accountId: 'teacher', fixture: label, schema: 3});
async function prepare(record) {
  return {class_id: record.class_id, base_revision: record.revision, save_id: crypto.randomUUID(), action: 'save', ...await encodeClass(record.working)};
}
function open(t, name, storage, transport, prepareSave = prepare) {
  const scope = namespace(name);
  const store = createClassStore(scope, {storage});
  const controller = createClassBlobController({namespace: scope, classStore: store, transport, prepareSave, online: () => true});
  t.after(() => {controller.close(); store.close();});
  return {store, controller};
}
const receipt = request => ({save_id: request.save_id, revision: request.base_revision + 1, active: request.active});

test('two class controllers serialize one frozen save and the waiting caller observes it clean', async t => {
  const storage = createMemoryClassStorage();
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const requests = [];
  const transport = {commitClass: async request => {
    requests.push(structuredClone(request)); started.resolve(); await release.promise; return receipt(request);
  }};
  const first = open(t, 'same-storage', storage, transport);
  const second = open(t, 'same-storage', storage, transport);
  await first.store.installCleanClass('c', course, {revision: 1});
  await first.store.editClass('c', {...course, title: 'One accepted edit'});
  const saving = first.controller.commitClass('c');
  await started.promise;
  const queued = second.controller.commitClass('c');
  release.resolve();
  const [accepted, waiting] = await Promise.all([saving, queued]);
  assert.equal(accepted.status, 'saved');
  assert.equal(waiting.status, 'clean');
  assert.equal(requests.length, 1, 'a second controller must not resend the same in-flight request');
  const saved = (await second.store.hydrate()).classes.c;
  assert.equal(saved.revision, 2);
  assert.equal(saved.working.title, 'One accepted edit');
  assert.deepEqual(saved.working, saved.saved);
  assert.equal(saved.outbox, null);
});

test('a conflicting second session preserves its exact local draft and stops automatic retries', async t => {
  let serverRevision = 1, acceptedDocument = course;
  const requests = [];
  const transport = {commitClass: async request => {
    requests.push(structuredClone(request));
    if (request.base_revision !== serverRevision) throw Object.assign(Error('Another session saved'), {code: 'WORKSPACE_CHANGED', status: 409});
    acceptedDocument = await decodeClass(request.teacher_bytes);
    serverRevision++;
    return receipt(request);
  }};
  const storageA = createMemoryClassStorage(), storageB = createMemoryClassStorage();
  const a = open(t, 'two-sessions', storageA, transport), b = open(t, 'two-sessions', storageB, transport);
  await a.store.installCleanClass('c', course, {revision: 1});
  await b.store.installCleanClass('c', course, {revision: 1});
  await a.store.editClass('c', {...course, title: 'Session A accepted'});
  await b.store.editClass('c', {...course, title: 'Session B must survive', tags: ['local-only']});
  assert.equal((await a.controller.commitClass('c')).status, 'saved');
  const conflict = await b.controller.commitClass('c');
  assert.equal(conflict.status, 'conflict');
  const frozen = structuredClone(requests[1]);
  assert.equal(serverRevision, 2);
  assert.equal(acceptedDocument.title, 'Session A accepted');
  b.controller.close(); b.store.close();
  const reopened = open(t, 'two-sessions', storageB, transport);
  const before = (await reopened.store.hydrate()).classes.c;
  assert.equal(before.working.title, 'Session B must survive');
  assert.deepEqual(before.working.tags, ['local-only']);
  assert.equal(before.saved.title, 'Accepted');
  assert.equal(before.outbox.status, 'conflict');
  assert.deepEqual(before.outbox.request, frozen);
  assert.equal((await reopened.controller.commitClass('c')).status, 'conflict');
  assert.deepEqual(await reopened.controller.flushPending(), []);
  assert.equal(requests.length, 2, 'a known conflict cannot silently retry over the accepted session');
  assert.deepEqual((await reopened.store.hydrate()).classes.c, before);
});

test('an edit during asynchronous preparation rejects the stale freeze before any network write', async t => {
  const storage = createMemoryClassStorage();
  const preparing = Promise.withResolvers(), release = Promise.withResolvers();
  const requests = [];
  const transport = {commitClass: async request => {requests.push(structuredClone(request)); return receipt(request);}};
  const first = open(t, 'prepare-race', storage, transport, async record => {
    const request = await prepare(record); preparing.resolve(); await release.promise; return request;
  });
  await first.store.installCleanClass('c', course, {revision: 1});
  await first.store.editClass('c', {...course, title: 'Old preparation'});
  const saving = first.controller.commitClass('c');
  await preparing.promise;
  const peer = createClassStore(namespace('prepare-race'), {storage});
  t.after(() => peer.close());
  await peer.editClass('c', {...course, title: 'Newer durable edit', tags: ['new']});
  release.resolve();
  await assert.rejects(saving, {code: 'LOCAL_CHANGED'});
  assert.equal(requests.length, 0);
  first.controller.close(); first.store.close();
  const reopened = open(t, 'prepare-race', storage, transport);
  const record = (await reopened.store.hydrate()).classes.c;
  assert.equal(record.working.title, 'Newer durable edit');
  assert.deepEqual(record.working.tags, ['new']);
  assert.equal(record.saved.title, 'Accepted');
  assert.equal(record.outbox, null);
  assert.equal((await reopened.controller.commitClass('c')).status, 'saved');
  assert.equal(requests.length, 1);
  assert.equal((await decodeClass(requests[0].teacher_bytes)).title, 'Newer durable edit');
});
