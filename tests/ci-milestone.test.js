import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {milestone, staleTips} from '../scripts/ci-milestone.mjs';

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(),'milestone-'));
  t.after(() => rmSync(cwd,{recursive:true,force:true}));
  const git = (...args) => execFileSync('git',args,{cwd,stdio:'pipe'}).toString().trim();
  const put = (path,data) => writeFileSync(join(cwd,path),data);
  git('init','-b','main');
  git('config','user.name','Fixture');
  git('config','user.email','fixture@example.invalid');
  git('config','commit.gpgsign','false');
  for (const dir of ['scripts','web','tests','help-articles','.github/workflows']) mkdirSync(join(cwd,dir),{recursive:true});
  for (const path of ['scripts/preflight-plan.mjs','scripts/original-test-integrity.mjs','.github/workflows/pr-acceptance.yml']) {
    copyFileSync(new URL('../'+path,import.meta.url),join(cwd,path));
  }
  put('web/archive.cjs','exports.archive = () => true;');
  put('tests/archive.cjs','require("../web/archive.cjs").archive();');
  git('add','.');
  git('commit','-m','base');
  git('update-ref','refs/remotes/origin/main','HEAD');
  git('switch','-c','prototype');
  put('web/archive.cjs','exports.replacement = true;');
  put('tests/archive.cjs','// prototype has changed its tests');
  put('help-articles/sample.md','help');
  put('web/help-content.json','["help"]');
  git('add','.');
  git('commit','-m','prototype');
  git('update-ref','refs/remotes/origin/prototype','HEAD');
  return {cwd,git,put};
}

test('trusted replay sees mixed help sources and detects archive incompatibility despite a changed test', async t => {
  const {cwd,git} = fixture(t);
  const head = git('rev-parse','HEAD');
  const result = await milestone(cwd,async original => {
    assert.equal(readFileSync(join(original,'help-articles/sample.md'),'utf8'),'help');
    assert.equal(readFileSync(join(original,'web/help-content.json'),'utf8'),'["help"]');
    assert.throws(() => execFileSync(process.execPath,['tests/archive.cjs'],{cwd:original,stdio:'pipe'}),/archive is not a function/);
    git('update-ref','refs/remotes/origin/prototype','HEAD~1');
    return [{suite:'tests',status:'failed',command:'node tests/archive.cjs'}];
  });
  assert.deepEqual(result.stale,['prototype']);
  assert.deepEqual(result.auditGaps.sort(),['original-tests','red-green']);
  assert.ok(result.browser.includes('browser'));
  assert.ok(result.due.includes('coverage'));
  assert.equal(result.replay[0].status,'failed');
  assert.equal(git('rev-parse','HEAD'),head);
  assert.equal(git('status','--porcelain'),'');
});

test('conflicts prevent replay and advancing main invalidates the report', async t => {
  const {cwd,git,put} = fixture(t);
  git('switch','main');
  put('web/archive.cjs','exports.other = true;');
  git('commit','-am','main change');
  git('update-ref','refs/remotes/origin/main','HEAD');
  const result = await milestone(cwd,async () => assert.fail());
  assert.match(result.conflict,/web\/archive.cjs/);
  assert.deepEqual(staleTips(result.tips,{...result.tips,main:'other'}),['main']);
  assert.equal(git('status','--porcelain'),'');
});
