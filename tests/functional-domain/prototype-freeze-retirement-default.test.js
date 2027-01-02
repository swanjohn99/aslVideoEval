import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

function simulate({main, tip, scenario}) {
  const git = (...args) => execFileSync('git', args, {encoding: 'utf8'}).trim();
  globalThis.fetch = async (url, options) => {
    const path = url.replace('https://api.github.com/repos/owner/repo', '');
    console.log(path);
    if (!path) return Response.json({owner: {login: 'owner'}, node_id: 'repo'});
    if (path === '/git/ref/heads/main') return Response.json({object: {sha: main}});
    if (path === '/git/ref/heads/prototype') return Response.json({object: {sha: tip}});
    if (path === 'https://api.github.com/graphql') {
      const updates = JSON.parse(options.body).variables.input.refUpdates;
      const input = updates.map(r => 'update ' + r.name + ' ' + r.afterOid + ' ' + r.beforeOid + '\n').join('');
      const result = spawnSync('git', ['update-ref', '--stdin'], {input});
      return Response.json(result.status ? {errors: [{message: 'ref conflict'}]} : {data: {updateRefs: {}}});
    }
    if (path.startsWith('/git/ref/tags/')) {
      const ref = 'refs/' + path.slice(9);
      if (scenario === 'unfrozen' && ref.includes('prototype-accepted/'))
        return new Response(null, {status: 404});
      return Response.json({object: {sha: git('rev-parse', ref)}});
    }
    throw Error('Unexpected request ' + path);
  };
}

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'retire-freeze-default-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const git = (...args) => execFileSync(
    'git',
    ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
    {cwd, encoding: 'utf8'}
  ).trim();
  git('init', '-b', 'main');
  git('commit', '--allow-empty', '-m', 'main');
  const main = git('rev-parse', 'HEAD');
  git('commit', '--allow-empty', '-m', 'prototype');
  const tip = git('rev-parse', 'HEAD');
  git('branch', 'prototype', tip);
  git('tag', 'prototype-accepted/' + tip, tip);
  git('checkout', '-q', '--detach', main);
  git('update-ref', 'refs/heads/main', main);

  function run(expected, scenario) {
    const summary = join(cwd, 'summary');
    writeFileSync(summary, '');
    const inputs = {operation: 'retire-freeze'};
    if (expected !== undefined) inputs.expected_sha = expected;
    writeFileSync(join(cwd, 'event'), JSON.stringify({inputs}));
    writeFileSync(
      join(cwd, 'mock.mjs'),
      "import {execFileSync,spawnSync} from 'node:child_process';\n(" +
        simulate.toString() + ')(' + JSON.stringify({main, tip, scenario}) + ')'
    );
    const result = spawnSync(
      process.execPath,
      ['--import', join(cwd, 'mock.mjs'), resolve('scripts/prototype-cycle.mjs')],
      {
        cwd,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_REF: 'refs/heads/main',
          GITHUB_EVENT_NAME: 'workflow_dispatch',
          GITHUB_EVENT_PATH: join(cwd, 'event'),
          GITHUB_ACTOR: 'owner',
          GITHUB_REPOSITORY: 'owner/repo',
          GITHUB_STEP_SUMMARY: summary,
          GH_TOKEN: 'synthetic'
        }
      }
    );
    assert.doesNotMatch(result.stdout, /dispatches/);
    return {...result, summary: readFileSync(summary, 'utf8')};
  }

  return {git, main, tip, run};
}

for (const [mode, input] of [['omitted', undefined], ['blank', ''], ['whitespace', '   '], ['explicit', null]]) {
  test('retire-freeze dispatch retires frozen prototype with ' + mode + ' expected_sha', t => {
    const {git, main, tip, run} = fixture(t);
    const result = run(input === null ? tip : input);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(git('rev-parse', 'refs/tags/prototype-retired/' + tip), tip);
    assert.equal(git('rev-parse', 'refs/tags/prototype-accepted/' + tip), tip);
    assert.equal(git('rev-parse', 'refs/heads/prototype'), tip);
    assert.equal(git('rev-parse', 'refs/heads/main'), main);
    assert.match(result.summary, new RegExp('prototype-retired/' + tip));
  });
}

test('retire-freeze dispatch still rejects explicit malformed or stale SHA and unfrozen default', t => {
  const {git, main, tip, run} = fixture(t);
  for (const [label, input, scenario] of [
    ['malformed', 'HEAD', undefined],
    ['stale', main, undefined],
    ['unfrozen-default', '', 'unfrozen']
  ]) {
    const result = run(input, scenario);
    assert.notEqual(result.status, 0, label);
    assert.doesNotMatch(result.stdout, /graphql/, label);
  }
  assert.equal(git('tag', '-l', 'prototype-retired/*'), '');
  assert.equal(git('rev-parse', 'refs/heads/prototype'), tip);
});
