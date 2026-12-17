import test from 'node:test';
import assert from 'node:assert/strict';
import {combine} from '../../scripts/coverage/browser-report.mjs';
import {compare} from '../../scripts/coverage/report.mjs';

const source='const result = flag ? allow() : deny();\n';
const start=source.indexOf('?'), split=source.indexOf(':'), end=source.indexOf(';');
const branch=(key,from,to,hits)=>({key,hits,line:1,anchor:source.slice(from,to),loc:{start:{line:1,column:from},end:{line:1,column:to}}});
const report=branches=>({version:'fixture',identityVersion:5,inventory:['web/example.js'],files:[{file:'web/example.js',source,decisions:[],unmeasuredDecisions:[],lines:[],functions:[],branches,coverage:{},all:false}]});

test('one runtime zero cannot erase another runtime positive range obligation',()=>{
 const node=report([branch('left',start,split,0)]);
 const before=combine(node,report([branch('broad',start,end,1)]));
 const missing=combine(node,report([branch('right',split,end,1)]));
 assert.ok(compare(before,missing).failures.length,'Node zero must not mask the browser execution that was actually covered');
 const complete=combine(node,report([branch('left',start,split,1),branch('right',split,end,1)]));
 assert.deepEqual(compare(before,complete).failures,[]);
 const left=complete.files[0].branches.find(item=>item.key==='left');
 assert.equal(left.hasNode,true); assert.equal(left.hasBrowser,true);
 assert.equal(left.nodeHits,0); assert.equal(left.browserHits,1);
});
