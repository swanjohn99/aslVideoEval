import test from 'node:test';
import assert from 'node:assert/strict';
import {readManifest, select, verdict, review} from '../scripts/ci-rapid.mjs';

const quiz = {
  id:'652-confirm', given:'eligible assignment', when:'confirm switch', then:'quiz questions open',
  preserve:'existing title', method:'node', evidence:'quiz type and panel state', paths:['web/quiz.js'],
  tests:['tests/ci-rapid-journeys.test.js']
};
const manifest = criteria => readManifest({version:1,ticket:652,criteria});
const changed = (path, status='M', checks=['full']) => ({path,status,checks});

test('compare against reviewed criteria and flag removed, reclassified, and weakened outcomes',()=>{
  const approved = manifest([quiz]);
  assert.deepEqual(review(approved,approved),[]);
  assert.match(review(approved,manifest([])).join(),/removed 652-confirm/);
  assert.match(review(approved,manifest([{...quiz,then:'dialog opens'}])).join(),/changed 652-confirm/);
  assert.match(review(null,approved).join(),/missing reviewed manifest/);
  assert.throws(()=>manifest([quiz,quiz]),/duplicate criterion/i);
});

test('complete mixed diff and multiple tickets preserve new, removed, and shared behavior',()=>{
  const newer = readManifest({version:1,ticket:659,criteria:[
    {...quiz,id:'659-shared',paths:['web/quiz.js','web/new.js']}
  ]});
  const result = select([manifest([quiz]),newer],[
    changed('docs/guide.md','M',['docs']),changed('web/quiz.js','D'),
    changed('web/new.js','A'),changed('web/unknown.js')
  ]);
  assert.deepEqual(result.uncovered,['web/unknown.js']);
  assert.deepEqual(result.required.map(c=>c.id),['652-confirm','659-shared']);
  assert.equal(select([], [changed('web/quiz.js')]).uncovered.length,1);
});

const record = (type,name,extra={}) => ({type,data:{name,...extra}});
const pass = record('test:pass','[652-confirm] changes the assignment type');

test('actual executions must contain both a passing criterion and its outcome assertion',()=>{
  assert.equal(verdict(quiz,[]),'missing');
  assert.equal(verdict(quiz,[{code:0,events:[record('test:pass','unrelated')]}]),'filtered');
  assert.equal(verdict(quiz,[{code:0,events:[pass]}]),'zero-assertion');
  const proof=record('test:diagnostic',undefined,{message:'rapid outcome:652-confirm:quiz type'});
  assert.equal(verdict(quiz,[{code:0,events:[pass,proof]}]),'passed');
  assert.equal(verdict(quiz,[{code:0,events:[record('test:pass',pass.data.name,{skip:'missing'})]}]),'skipped');
  assert.equal(verdict(quiz,[{code:0,events:[record('test:pass',pass.data.name,{todo:true})]}]),'pending');
  assert.equal(verdict(quiz,[{timedOut:true,events:[]}]),'timed-out');
  assert.equal(verdict(quiz,[{unavailable:true,events:[]}]),'unavailable-runtime');
  assert.equal(verdict(quiz,[{code:1,events:[pass,proof]}]),'failed');
});
