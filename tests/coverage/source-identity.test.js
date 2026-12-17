import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {browserReport} from '../../scripts/coverage/browser-report.mjs';
import {inventory} from '../../scripts/coverage/scope.mjs';

test('reused renderer script IDs cannot transfer hits between different source URLs', async t => {
 const root=mkdtempSync(join(tmpdir(),'coverage-script-identity-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 mkdirSync(join(root,'web'));mkdirSync(join(root,'raw'));
 const first='export const alpha = 1;\n', second='export const bravo = 2;\n';
 writeFileSync(join(root,'web/first.js'),first);writeFileSync(join(root,'web/second.js'),second);
 const url=name=>'http://localhost/web/'+name+'.js';
 const script=(name,source)=>({id:'1',sessionId:'page',url:url(name),source});
 const snapshot=(name,source,count)=>({sessionId:'page',result:[{scriptId:'1',url:url(name),functions:[{functionName:'',isBlockCoverage:true,ranges:[{startOffset:0,endOffset:source.length,count}]}]}]});
 const raw={schema:1,runtime:'Chromium CDP',browserVersion:{product:'fixture',jsVersion:'fixture'},errors:[],targets:[{sessionId:'page',isolate:'renderer'}],scripts:[script('first',first),script('second',second)],snapshots:[snapshot('first',first,1),snapshot('second',second,0)]};
 writeFileSync(join(root,'raw/chromium-fixture.json'),JSON.stringify(raw));
 const report=await browserReport(root,inventory(root),join(root,'raw'));
 assert.ok(report.files.find(file=>file.file==='web/first.js').lines.every(line=>line.hits>0),'executed first source must retain its hits');
 assert.ok(report.files.find(file=>file.file==='web/second.js').lines.every(line=>line.hits===0),'unexecuted second source must not borrow the first source hits');
});
