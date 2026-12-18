import test from 'node:test';
import assert from 'node:assert/strict';
import {mountAuthoring} from '../../web/studio-authoring.js';

test('Back clicks request one traversal and recheck pending work on arrival', async () => {
  let saving = false, moves = 0, exits = 0;
  const parent = {filter:'draft'};
  const view = new EventTarget();
  view.history = {state:parent,back:()=>moves++,pushState(state){this.state=state;}};
  const control = Object.assign(new EventTarget(),{focus() {}});
  const child = await mountAuthoring({querySelector:()=>control},{
    actions:{back:()=>{exits++;child.dispose();}},historyWindow:view,
    canEdit:()=>true,pendingWork:()=>({saving}),
    source:{accountId:'me',workspace:'classes',documentId:'1',nodeId:'2'},
    locks:{request:(name,mode,grant)=>grant({name})}
  });
  const click = ()=>control.dispatchEvent(new Event('click'));
  const arrive = ()=>{
    view.history.state = parent;
    view.dispatchEvent(new Event('popstate'));
  };
  click();
  click();
  assert.equal(moves,1);
  saving = true;
  arrive();
  click();
  assert.equal(moves,1);
  assert.ok(child.active());
  saving = false;
  click();
  assert.equal(moves,2);
  arrive();
  arrive();
  assert.equal(exits,1);
  assert.deepEqual(parent,{filter:'draft'});
});
