import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {selectPrototype, verifyDeploymentControls} from '../scripts/deployment-policy.mjs';

const rootDocs = ['PROTOTYPE.md', 'CODEMAP.md', 'README.md', 'HOSTED.md', 'R2.md'];

function fixture(t, files = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'deployment-docs-'));
  t.after(() => rmSync(cwd, {recursive:true, force:true}));
  const git = (...args) => execFileSync('git', args, {cwd, encoding:'utf8', stdio:['ignore','pipe','pipe']}).trim();
  const put = (name, value = 'changed\n') => {
    const path = join(cwd, name);
    mkdirSync(dirname(path), {recursive:true});
    writeFileSync(path, value);
  };
  const commit = (message, stage = true) => {
    if (stage) git('add', '-A');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Deployment fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', '--local', 'core.autocrlf', 'false');
  for (const name of ['.gitignore', ...Object.keys(files)]) put(name, files[name] ?? 'node_modules/\n');
  const base = commit('reviewed base');
  return {cwd, git, put, commit, base, verify: candidate => verifyDeploymentControls(cwd, base, candidate)};
}

test('the five named root documents can change, including the rejected CODEMAP', t => {
  const f = fixture(t, {'CODEMAP.md':'old map\n', 'PROTOTYPE.md':'cycle\n'});
  for (const name of rootDocs) f.put(name);
  const head = f.commit('documentation only');
  assert.deepEqual(f.verify(head), {baseline:f.base, candidate:head});
});

test('ordinary documentation additions, edits, renames and deletions can accompany allowed app changes', t => {
  const f = fixture(t, {'README.md':'intro\n', 'R2.md':'storage\n', 'docs/old.md':'old\n', 'web/view.js':'old\n'});
  f.git('mv', 'README.md', 'HOSTED.md');
  f.git('rm', 'R2.md', 'docs/old.md');
  f.put('docs/new.md');
  f.put('web/view.js');
  const head = f.commit('mixed changes');
  assert.deepEqual(f.verify(head), {baseline:f.base, candidate:head});
});

test('documentation beside blocked files cannot conceal path-specific policy reasons', t => {
  const f = fixture(t);
  const blocked = [
    'AGENTS.md', 'docs/AGENTS.md', 'UNCLASSIFIED.md', '.hidden.md', 'scripts/release.md', '.github/workflows/deploy.yml',
    'web/package.json', 'package-lock.json', 'cloudflare/local.config.js',
    'web/lifecycle-contracts.js', 'shared/lifecycle-contracts.js', 'cloudflare/protected-release-assets.js'
  ];
  f.put('CODEMAP.md');
  for (const name of blocked) f.put(name);
  const head = f.commit('mixed protected changes');
  assert.throws(() => f.verify(head), error => {
    assert.match(error.message, /Unapproved deployment/);
    for (const name of blocked) assert.ok(error.message.includes(name), name);
    assert.match(error.message, /AGENTS\.md.*agent instructions/);
    assert.match(error.message, /UNCLASSIFIED\.md.*outside the candidate path allowlist/);
    assert.match(error.message, /web\/lifecycle-contracts\.js.*reviewed executable input/);
    assert.match(error.message, /web\/package\.json.*package or configuration file/);
    assert.doesNotMatch(error.message, /CODEMAP\.md/);
    return true;
  });
});

test('a documentation rename into or out of a protected location is rejected', t => {
  const f = fixture(t, {'README.md':'intro\n', 'scripts/runbook.md':'protected\n'});
  f.git('mv', 'README.md', 'scripts/README.md');
  f.git('mv', 'scripts/runbook.md', 'R2.md');
  const head = f.commit('cross-boundary moves');
  assert.throws(() => f.verify(head), error => {
    assert.match(error.message, /scripts\/README\.md/);
    assert.match(error.message, /scripts\/runbook\.md/);
    assert.doesNotMatch(error.message, /"R2\.md"/);
    return true;
  });
});

test('executable document modes are rejected in root, docs and Help paths', t => {
  const files = Object.fromEntries([...rootDocs, 'docs/guide.md', 'help-articles/guide.md'].map(name => [name,'ordinary\n']));
  const f = fixture(t, files);
  f.git('update-index', '--chmod=+x', '--', 'PROTOTYPE.md');
  const changedMode = f.commit('make currently allowed documentation executable', false);
  assert.throws(() => f.verify(changedMode), /PROTOTYPE.md.*non-executable/);
  for (const name of Object.keys(files)) f.git('update-index', '--chmod=+x', '--', name);
  const head = f.commit('make documentation executable', false);
  assert.throws(() => f.verify(head), error => {
    for (const name of Object.keys(files)) assert.ok(error.message.includes(name), name);
    assert.match(error.message, /documentation must be a regular non-executable file/);
    return true;
  });
  const deleteFixture = fixture(t, {'README.md':'ordinary\n'});
  deleteFixture.git('update-index', '--chmod=+x', '--', 'README.md');
  const executable = deleteFixture.commit('executable baseline', false);
  deleteFixture.git('rm', '-f', 'README.md');
  const deleted = deleteFixture.commit('remove executable documentation');
  assert.throws(() => verifyDeploymentControls(deleteFixture.cwd, executable, deleted), /README\.md.*non-executable/);
});

test('the verifier rejects symlinks and submodules even under allowlisted names', t => {
  for (const [mode, name] of [['120000', 'CODEMAP.md'], ['160000', 'docs/vendor']]) {
    const f = fixture(t);
    const object = mode === '120000' ? f.git('rev-parse', 'HEAD:.gitignore') : f.base;
    f.git('update-index', '--add', '--cacheinfo', [mode, object, name].join(','));
    const head = f.commit('unsafe documentation mode', false);
    assert.throws(() => f.verify(head), error => {
      assert.match(error.message, /symlinks or submodules/);
      assert.ok(error.message.includes(name), name);
      return true;
    });
  }
});

test('malformed or stale revisions and dirty checkouts stay guarded', t => {
  const f = fixture(t, {'PROTOTYPE.md':'cycle\n'});
  f.put('PROTOTYPE.md');
  const head = f.commit('safe docs');
  assert.throws(() => f.verify(head.slice(0, 12)), /Exact deployment SHAs required/);
  f.put('PROTOTYPE.md', 'dirty\n');
  assert.throws(() => f.verify(head), /checkout must be clean/);
  const event = {ref:'refs/heads/main', inputs:{expected_sha:f.base}};
  assert.throws(() => selectPrototype(event, 'workflow_dispatch', 'owner/repo', head), /Prototype moved/);
});
