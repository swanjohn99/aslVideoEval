import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {candidateData, verifyDeploymentControls} from '../scripts/deployment-policy.mjs';

test('deployment policy allows top-level help-articles markdown files while blocking non-markdown and nested inputs', t => {
  assert.equal(candidateData('help-articles/working-offline.md'), true);
  assert.equal(candidateData('help-articles/library-links-and-copies.md'), true);
  assert.equal(candidateData('help-articles/nested/article.md'), false);
  assert.equal(candidateData('help-articles/script.js'), false);
  assert.equal(candidateData('help-articles/.hidden.md'), false);

  const cwd = mkdtempSync(join(tmpdir(), 'deployment-help-articles-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
  git('init');
  git('config', 'user.name', 'Synthetic deployment fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  const write = (path, text) => {
    mkdirSync(dirname(join(cwd, path)), {recursive: true});
    writeFileSync(join(cwd, path), text);
  };
  write('help-articles/working-offline.md', '# Working offline\n');
  git('add', '.');
  git('commit', '-m', 'Baseline');
  const baseline = git('rev-parse', 'HEAD');

  write('help-articles/working-offline.md', '# Working offline\nUpdated.\n');
  git('add', '.');
  git('commit', '-m', 'Update help article');
  assert.equal(verifyDeploymentControls(cwd, baseline, git('rev-parse', 'HEAD')).baseline, baseline);

  write('help-articles/evil.mjs', 'export default 1;\n');
  git('add', '.');
  git('commit', '-m', 'Add unapproved script');
  assert.throws(() => verifyDeploymentControls(cwd, baseline, git('rev-parse', 'HEAD')), /Unapproved deployment/);
});
