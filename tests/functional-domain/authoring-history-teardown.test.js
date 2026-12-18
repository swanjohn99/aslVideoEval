import test from 'node:test';
import assert from 'node:assert/strict';
import {mountAuthoring} from '../../web/studio-authoring.js';

test('Forced teardown neutralizes a history entry and does not duplicate a pending traversal', async () => {
  for (const inFlight of [false,true]) {
    const owner = new AbortController();
    const parent = {selection:'parent'};
    let moves = 0;
    const view = new EventTarget();
    view.history = {
      state:parent,back:()=>moves++,
      pushState(state){this.state=state;},
      replaceState(state){this.state=state;}
    };
    const control = Object.assign(new EventTarget(),{focus() {}});
    const child = await mountAuthoring({querySelector:()=>control},{
      historyWindow:view,parentSignal:owner.signal,canEdit:()=>true,
      actions:{back:()=>child.dispose()},
      source:{workspace:'lesson',accountId:'a',documentId:'l',nodeId:'l'},
      locks:{request:(name,opts,grant)=>grant({name})}
    });
    assert.equal(view.history.state.authoring,true);
    if (inFlight) control.dispatchEvent(new Event('click'));
    owner.abort();
    assert.deepEqual(view.history.state,parent);
    assert.equal(moves,1);
    assert.equal(child.active(),false);
  }
});
