import test from 'node:test';
import assert from 'node:assert/strict';
import {mountAuthoring} from '../../web/studio-authoring.js';

test('Navigating back with a draft restores the Authoring history entry', async () => {
  let dirty = true, entries = 0;
  const view = new EventTarget();
  view.history = {pushState:()=>entries++};
  const field = Object.assign(new EventTarget(), {focus() {}});
  const root = {querySelector:()=>field};
  const session = await mountAuthoring(root, {
    historyWindow:view,pendingWork:()=>({dirty}),actions:{back:()=>session.dispose()},
    locks:{request:(id,config,callback)=>callback({name:id})},canEdit:()=>true,
    source:{workspace:'lesson',accountId:'a',documentId:'l',nodeId:'l'}
  });
  view.dispatchEvent(new Event('popstate'));
  assert.equal(entries,2,'RED-GREEN: blocked browser Back reinstates the editor entry');
  assert.ok(session.active());
  dirty = false;
  view.dispatchEvent(new Event('popstate'));
  assert.equal(session.active(),false);
  assert.equal(entries,2);
});
