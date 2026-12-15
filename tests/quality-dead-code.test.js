import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {scanDeadCode,unusedIdentities} from '../scripts/quality/dead-code.mjs';
import {difference} from '../scripts/quality/duplication.mjs';

test('unused export identity follows symbol not line and rejects invalid reports',()=>{
  assert.deepEqual(unusedIdentities({files:[],issues:[{file:'/tmp/a.js',exports:[{name:'foo',line:1}]}]},'/tmp'),['["export","a.js","foo"]']);
  assert.throws(()=>unusedIdentities({},'/tmp'));
});
test('real Knip retains browser, Worker, recorder and dynamic imports while finding unused export',()=>{
  const root=mkdtempSync(join(tmpdir(),'knip-fixture-'));
  try {
    for(const dir of ['web','cloudflare','shared','slide-recorder/src','extension'])mkdirSync(join(root,dir),{recursive:true});
    writeFileSync(join(root,'package.json'),'{"type":"module"}');
    writeFileSync(join(root,'web/index.html'),'<script type="module" src="./main.js"></script>');
    writeFileSync(join(root,'web/main.js'),'import {used} from "../shared/domain.js"; console.log(used()); import("./dynamic.js");');
    writeFileSync(join(root,'web/dynamic.js'),'console.log("dynamic");');
    writeFileSync(join(root,'web/media-sync-worker.js'),'console.log("worker");');
    writeFileSync(join(root,'cloudflare/personal-worker.js'),'export default {fetch() {return new Response("ok")}};');
    writeFileSync(join(root,'slide-recorder/index.html'),'<script type="module" src="./src/main.js"></script>');
    writeFileSync(join(root,'slide-recorder/src/main.js'),'console.log("recorder");');
    writeFileSync(join(root,'shared/domain.js'),'export const used=()=>1;');
    const before=scanDeadCode(root);
    assert.deepEqual(before,[]);
    writeFileSync(join(root,'shared/domain.js'),'export const used=()=>1; export const unused=()=>2;');
    assert.ok(difference(before,scanDeadCode(root)).new.some(item=>item.includes('unused')));
    assert.throws(()=>scanDeadCode(root,join(root,'missing')));
  }finally{rmSync(root,{recursive:true,force:true});}
});
