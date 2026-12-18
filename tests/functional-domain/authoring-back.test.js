import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mountAuthoring} from '../../web/studio-authoring.js';

test('Authoring reports each blocker and clears stale status on reentry', async () => {
  const pending = {saving:true,dirty:true,recording:true};
  const status = {textContent:'old notice'};
  const back = new EventTarget();
  back.focus = () => {};
  const root = {querySelector:key=>key.includes('-status')?status:back};
  const session = await mountAuthoring(root, {
    source:{accountId:'a',documentId:'doc',workspace:'assignment',nodeId:'a'},
    locks:{request:(name,config,accept)=>accept({name})},
    canEdit:()=>true, pendingWork:()=>pending, actions:{back:()=>session.dispose()}
  });
  assert.equal(status.textContent,'');
  for (const [key,expected] of [['recording',/recording/],['saving',/saving/],['dirty',/draft/]]) {
    back.dispatchEvent(new Event('click'));
    assert.ok(session.active());
    assert.match(status.textContent,expected);
    pending[key] = false;
  }
  back.dispatchEvent(new Event('click'));
  assert.equal(session.active(),false);
});
