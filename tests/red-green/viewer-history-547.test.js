import test from 'node:test';
import assert from 'node:assert/strict';
import {mountAuthoring} from '../../web/studio-authoring.js';

test('Studio records the parent scroll position before hiding the workspace',async()=>{
  const parent={hidden:false,inert:false};
  const view=new EventTarget();
  let offset;
  view.history={pushState(){offset=parent.hidden?0:view.scrollY;}};
  view.scrollY=675;
  view.scrollTo=()=>{};
  const root={ownerDocument:{defaultView:view},querySelector:()=>({focus(){},addEventListener(){}})};
  const session=await mountAuthoring(root,{source:{workspace:'classes',documentId:'c',nodeId:'a',accountId:'teacher'},
    readOnly:true,parentRegions:[parent],historyWindow:view,actions:{back(){}}});
  try{assert.equal(offset,675,'RED-GREEN: Studio records the parent scroll position before hiding the workspace');}finally{session.dispose();}
});
