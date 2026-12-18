import assert from 'node:assert/strict';
import test from 'node:test';
import {mountAuthoring} from '../../web/studio-authoring.js';

test('Back keeps the active editor until pending work is resolved', async () => {
  let recording = true, exits = 0;
  const back = Object.assign(new EventTarget(),{focus() {}});
  const status = {};
  const child = await mountAuthoring({querySelector:key=>key.includes('-back')?back:status},{
    actions:{back:()=>exits++},canEdit:()=>true,
    source:{workspace:'classes',accountId:'user',documentId:'c',nodeId:'n'},
    locks:{request:(id,opts,fn)=>fn({name:id})},
    pendingWork:()=>({recording})
  });
  back.dispatchEvent(new Event('click'));
  assert.equal(exits,0,'RED-GREEN: Back retains an active recording');
  assert.match(status.textContent,/recording/);
  assert.ok(child.active());
  recording = false;
  back.dispatchEvent(new Event('click'));
  assert.equal(exits,1);
  child.dispose();
});
