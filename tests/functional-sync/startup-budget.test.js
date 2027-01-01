import test from 'node:test';
import assert from 'node:assert/strict';
import {availableParallelism, totalmem} from 'node:os';
import {handleClasses} from '../../cloudflare/classes-data/routes.js';
import {instrumentD1} from '../../cloudflare/d1-metrics.js';
import {createClassesAdapter} from '../../web/classes-data/classes-adapter.js';
import {createPreviewTransport, prepareClassSave} from '../../web/classes-data/preview-transport.js';
import {decodeClass, encodeClass} from '../../web/classes-data/workspace-compression-worker.js';
import {teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {assignment, courseFor, decode, fixture, origin, saveCourse, submission} from '../functional-authorization/fixture.mjs';

// Run the compression module directly, without browser thread startup.
class InlineWorker {
  async postMessage({operation, bytes, course, now}) {
    try {
      assert.ok(['encodeClass', 'decodeClass'].includes(operation), operation);
      const result = bytes ? await decodeClass(bytes) : await encodeClass(course, now);
      this.onmessage({data: {result}});
    } catch (error) { this.onerror(error); }
  }
  terminate() {}
}

// Count executed D1 statements (including batch entries), not billed rows.
// HTTP counts cover Classes API bodies, excluding headers, release and shell.
function monitor(t, {env, users}, count, sample) {
  let metrics;
  env.DB = instrumentD1(env.DB, {
    record(sql, meta) {
      metrics.queries++;
      if (/^\s*UPDATE class_blobs\b/i.test(sql)) metrics.writes += meta.changes;
    }
  });
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    const url = new URL(path, origin);
    const request = new Request(url, options);
    request.headers.set('Origin', origin);
    metrics.requests++;
    metrics.upload += (await request.clone().arrayBuffer()).byteLength;
    const response = await handleClasses(request, env, users.teacher, url.pathname);
    metrics.download += (await response.clone().arrayBuffer()).byteLength;
    if (response.headers.has('X-Class-Revision')) metrics.reads++;
    assert.equal(response.status, 200, path);
    return response;
  });
  return async (phase, run) => {
    metrics = {requests: 0, queries: 0, reads: 0, writes: 0, upload: 0, download: 0};
    const start = performance.now();
    const state = await run();
    console.log('Classes budget', JSON.stringify({count, sample, phase, ...metrics, ms: +(performance.now() - start).toFixed(2)}));
    assert.equal(state.dirty, false);
    assert.equal(state.pending, false);
    return {state, metrics};
  };
}

async function journey(t, count, sample) {
  const context = fixture(t);
  const {db, env} = context;
  const item = await assignment();
  await saveCourse(env, courseFor(item));
  context.enroll('alice');
  const accepted = await context.call('/student/responses/original', context.users.alice, {
    method: 'POST', body: submission(item)
  });
  assert.equal(accepted.status, 200);
  const before = context.snapshot();
  for (let index = 1; index < count; index++) {
    const course = courseFor(await assignment({id: 'item-' + index, group_id: 'item-' + index}));
    course.units[0].id = 'unit-' + index;
    await saveCourse(env, {...course, id: 'course-' + index});
  }
  const measure = monitor(t, context, count, sample);
  const errors = [];
  const adapter = createClassesAdapter({
    namespace: teacherClassNamespace({accountId: 'teacher', origin}),
    transport: createPreviewTransport(), prepareSave: prepareClassSave,
    gate: {acquire: async () => true, release() {}, snapshot: () => ({active: true})},
    onError: error => errors.push(error)
  });
  t.after(() => adapter.close());
  const startup = await measure('startup', () => adapter.load());
  assert.deepEqual(errors, []);
  assert.equal(Object.keys(startup.state.classStates).length, count);
  const refresh = await measure('refresh', () => adapter.refresh());
  assert.deepEqual(errors, []);
  assert.equal(Object.keys(refresh.state.classStates).length, count);
  assert.equal(refresh.state.assignmentActivity.course.original.students_started, 1);
  const edit = await measure('edit', () => adapter.edit({type: 'favorite', target_id: 'course', favorite: true}));
  assert.deepEqual(errors, []);
  assert.deepEqual(context.snapshot(), before);
  const row = db.prepare("SELECT teacher_data, teacher_revision FROM class_blobs WHERE class_id='course'").get();
  assert.equal(row.teacher_revision, 2);
  assert.equal(decode(row.teacher_data).favorite, true);
  // Allow modest framing/compression variation for canonical records, with no additional round trips.
  checkBudget('startup', startup.metrics, count, count + 3, 192 + 700 * count);
  checkBudget('refresh', refresh.metrics, 0, 3, 128 + 160 * count);
  checkBudget('edit', edit.metrics, 0, 2, 160);
}

function checkBudget(phase, actual, reads, maxQueries, maxDownload) {
  const message = phase + ': ' + JSON.stringify(actual);
  assert.equal(actual.requests, 1 + reads, message);
  assert.equal(actual.reads, reads, message);
  assert.equal(actual.writes, phase === 'edit' ? 1 : 0, message);
  assert.ok(actual.queries > 0 && actual.queries <= maxQueries, message);
  assert.ok(actual.download > 0 && actual.download <= maxDownload, message);
  if (phase === 'edit') assert.ok(actual.upload > 0 && actual.upload <= 1280, message);
  else assert.equal(actual.upload, 0, message);
}

test('Classes sync budgets', async t => {
  console.log('Runner', JSON.stringify({node: process.version, platform: process.platform, cpus: availableParallelism(), memory: totalmem()}));
  const previous = globalThis.Worker;
  globalThis.Worker = InlineWorker;
  t.after(() => {
    if (previous === undefined) delete globalThis.Worker;
    else globalThis.Worker = previous;
  });
  // docs/classes-per-class-storage.md uses a 30-class teacher refresh.
  for (const count of [1, 30]) {
    for (let sample = 1; sample <= 3; sample++) {
      await t.test('class count ' + count + ', sample ' + sample, async child => {
        await journey(child, count, sample);
      });
    }
  }
});
