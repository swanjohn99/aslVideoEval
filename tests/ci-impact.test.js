import test from 'node:test';
import assert from 'node:assert/strict';
import {impact, shadow} from '../scripts/ci-impact.mjs';

const graph = {
  files: {
    'tests/a.test.js': "import './helper.js'",
    'tests/helper.js': "import('../shared/a.js')",
    'shared/a.js': "export * from './common.js'",
    'tests/b.test.js': "import '../shared/common.js'",
    'shared/common.js': 'export default 1',
    'tests/c.test.js': "require('./fixture.json')",
    'tests/fixture.json': '{}'
  },
  scripts:{alpha:'node --test tests/a.test.js'},
  suites:{a:['npm run alpha'], b:['node --test tests/b.test.js'], c:['node --test tests/c.test.js']}
};
const predict = (path,extra={})=>impact({...graph,paths:[{path,status:'M'}],...extra});
test('command roots follow shared, dynamic and fixture inputs',()=>{
  assert.deepEqual(predict('shared/a.js').suggested,['a']);
  assert.deepEqual(predict('tests/helper.js').suggested,['a']);
  assert.deepEqual(predict('tests/fixture.json').suggested,['c']);
  assert.deepEqual(predict('shared/common.js').suggested,['a','b']);
});
test('critical changes, moves, unresolved imports and generated files widen coverage',()=>{
  for(const path of ['web/style.css','web/help-content.json','help-articles/a.md','scripts/policy.js','unknown'])
    assert.equal(predict(path).full,true);
  for(const status of ['A','D']) assert.equal(predict('',{paths:[{path:'tests/new.test.js',status}]}).full,true);
  for(const source of ['import(file)',"import './absent.js'"])
    assert.equal(predict('shared/a.js',{files:{...graph.files,'tests/b.test.js':source}}).full,true);
  assert.equal(predict('shared/a.js',{forceFull:true}).full,true);
});
const inputs={base:'base',policy:'policy',toolchain:'node',os:'linux',browser:'none',runner:'vm',
  lockfile:'lock',environment:'env',trust:'issuer',repository:'repo',context:'candidate',candidate:'head'};
const checks={a:{passed:true,durationMs:8},b:{passed:false},c:{passed:true,durationMs:3}};
test('shadow decisions require independently verified success and complete inputs',()=>{
  const report=predict('shared/a.js');
  const run=(env=inputs,lookup)=>shadow(report,env,checks,lookup);
  const [key]=run().decisions.map(d=>d.key);
  const record={key,run:'verified-run',result:'success',trust:'issuer'};
  const hit=run(inputs,()=>record);
  assert.equal(hit.potentialMs,8);
  assert.equal(hit.savedMs,0);
  assert.deepEqual(hit.missedFailures,['b']);
  assert.equal(hit.decisions[0].run,'verified-run');
  for(const field of Object.keys(inputs).filter(f=>f!=='candidate'))
    assert.equal(run({...inputs,[field]:'changed'},()=>record).potentialMs,0);
  for(const entry of [null,{}, {...record,result:'cancelled'}, {...record,trust:'other'}])
    assert.equal(run(inputs,()=>entry).potentialMs,0);
  assert.equal(run({...inputs,base:null},()=>record).potentialMs,0);
  assert.equal(run(inputs,()=>{throw Error('offline')}).potentialMs,0);
  assert.equal(shadow(report,inputs,{},()=>record).potentialMs,0);
  assert.notEqual(predict('shared/a.js',{files:{...graph.files,'tests/helper.js':'// changed'}}).groups.a.digest,
    report.groups.a.digest);
});
