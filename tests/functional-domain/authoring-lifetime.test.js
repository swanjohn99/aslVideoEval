import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mountAuthoring} from '../../web/studio-authoring.js';

test('Parent teardown aborts work before another editor can reuse the source', async () => {
  const parent = new AbortController();
  const controls = new Map();
  const root = {querySelector(key) {
    if (!controls.has(key)) controls.set(key, Object.assign(new EventTarget(), {focus() {}}));
    return controls.get(key);
  }};
  let action, calls = 0;
  const held = new Set();
  const locks = {request: async (key, _mode, grant) => {
    if (held.has(key)) return grant(null);
    held.add(key);
    try { return await grant({name: key}); }
    finally { held.delete(key); }
  }};
  const session = await mountAuthoring(root, {
    source:{accountId:'teacher',workspace:'lesson',documentId:'id',nodeId:'id'},
    parentSignal:parent.signal, canEdit:()=>true, locks,
    actions:{back:context=>{action=context; calls++;}}
  });
  const back = root.querySelector('[data-authoring-back]');
  back.dispatchEvent(new Event('click'));
  assert.equal(calls, 1);
  assert.equal(action.active(), true);
  parent.abort();
  assert.ok(action.signal.aborted);
  assert.equal(action.active(), false);
  assert.equal(session.active(), false);
  back.dispatchEvent(new Event('click'));
  assert.equal(calls, 1);
  await Promise.resolve();
  const next = await mountAuthoring(root, {
    source:{accountId:'teacher',workspace:'lesson',documentId:'id',nodeId:'id'},
    canEdit:()=>true, locks, actions:{back(){}}
  });
  assert.ok(next);
  next.dispose();
});
