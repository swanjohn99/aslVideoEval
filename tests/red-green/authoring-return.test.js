import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mountAuthoring} from '../../web/studio-authoring.js';

test('Authoring preserves the exact visibility of each parent region', async () => {
  const regions = [{hidden:false,inert:false},{hidden:true,inert:false},{hidden:false,inert:true}];
  const before = structuredClone(regions);
  const child = await mountAuthoring({querySelector:()=>({focus() {}})}, {
    source:{workspace:'lesson',documentId:'x',nodeId:'x',accountId:'teacher'},
    locks:{request:(name,options,grant)=>grant({name})},
    parentRegions:regions, actions:{}, canEdit:()=>true
  });
  assert.ok(regions.every(region=>region.hidden && region.inert),
    'RED-GREEN: mounted Authoring suspends parent regions');
  child.dispose();
  assert.deepEqual(regions,before);
});
