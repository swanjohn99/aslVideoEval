import test from 'node:test';
import assert from 'node:assert/strict';
import {mountAuthoring} from '../../web/studio-authoring.js';

test('Ending parent ownership cancels pending and mounted Authoring', async () => {
  const owner = new AbortController();
  const control = Object.assign(new EventTarget(), {focus() {}});
  const root = {querySelector:()=>control};
  const options = {
    source:{accountId:'a',workspace:'classes',documentId:'c',nodeId:'n'},
    canEdit:()=>true, actions:{}, parentSignal:owner.signal,
    locks:{request:(key,mode,grant)=>grant({name:key})}
  };
  const child = await mountAuthoring(root, options);
  assert.ok(child.active());
  owner.abort();
  assert.equal(child.active(), false, 'RED-GREEN: parent abort releases the child');
  assert.ok(root.hidden && root.inert);
  assert.equal(await mountAuthoring(root, options), null);
  const replacement = new AbortController();
  const opening = mountAuthoring(root, {...options,parentSignal:replacement.signal});
  replacement.abort();
  assert.equal(await opening, null);
  const next = await mountAuthoring(root, {...options,parentSignal:undefined});
  assert.ok(next.active());
  next.dispose();
});
