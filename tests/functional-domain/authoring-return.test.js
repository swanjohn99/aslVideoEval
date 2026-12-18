import assert from 'node:assert/strict';
import test from 'node:test';
import {mountAuthoring} from '../../web/studio-authoring.js';

test('Mount failure restores the parent before returning focus and scroll', async () => {
  const events = [];
  const region = {hidden:false,inert:false};
  const view = {scrollX:15,scrollY:340,scrollTo:(x,y)=>events.push([x,y])};
  const root = {ownerDocument:{defaultView:view},querySelector:()=>({focus() {
    view.scrollY = 0;
    throw Error('interrupted entry');
  }})};
  await assert.rejects(mountAuthoring(root,{
    parentRegions:[region], returnFocus:{focus:options=>events.push([region.hidden,region.inert,options.preventScroll])},
    canEdit:()=>true, actions:{}, source:{workspace:'class',documentId:'C',nodeId:'L',accountId:'A'},
    locks:{request:(key,config,callback)=>callback({name:key})}
  }),/interrupted entry/);
  assert.deepEqual(events,[[false,false,true],[15,340]]);
});
