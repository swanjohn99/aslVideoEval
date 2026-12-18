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
  const session = await mountAuthoring(root, {
    source:{accountId:'teacher',workspace:'lesson',documentId:'id',nodeId:'id'},
    parentSignal:parent.signal, canEdit:()=>true,
    locks:{request:async (key,mode,grant)=>grant({name:key})},
    actions:{text:context=>{action=context; calls++;}}
  });
  const text = root.querySelector('[data-authoring-text]');
  text.dispatchEvent(new Event('click'));
  parent.abort();
  assert.ok(action.signal.aborted);
  assert.equal(action.active(), false);
  text.dispatchEvent(new Event('click'));
  assert.equal(calls, 1);
  session.dispose();
});
