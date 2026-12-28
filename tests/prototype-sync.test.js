import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const original = 'a'.repeat(40);

function mockGitHub({main, old, scenario}) {
  let updated = false;
  globalThis.fetch = async (url, options) => {
    const path = url.replace('https://api.github.com/repos/owner/repo', '');
    const reply = value => Response.json(value);
    if (!path) return reply({owner:{login:'owner'}, node_id:'repo'});
    if (path === '/git/ref/heads/main') return reply({object:{sha:main}});
    if (path === '/git/ref/heads/prototype')
      return reply({object:{sha:updated && scenario !== 'moved' ? main : old}});
    if (path === '/compare/' + old + '...' + main)
      return reply({status:scenario === 'diverged' ? 'diverged' : 'ahead'});
    if (path === '/git/matching-refs/tags/prototype-accepted/' + old)
      return reply(scenario === 'frozen' ? [{ref:'refs/tags/prototype-accepted/' + old}] : []);
    if (path.startsWith('/pulls?state=open&head=owner:prototype')) return reply(scenario === 'pr' ? [{}] : []);
    if (path.startsWith('/pulls?state=open&base=prototype')) return reply(scenario === 'incoming' ? [{}] : []);
    if (url === 'https://api.github.com/graphql') {
      console.log(JSON.stringify(JSON.parse(options.body).variables.input.refUpdates));
      if (scenario === 'race') return reply({errors:[{message:'beforeOid mismatch'}]});
      updated = true;
      return reply({data:{updateRefs:{clientMutationId:null}}});
    }
    if (path === '/actions/workflows/deploy-prototype.yml/dispatches') {
      console.log(options.body);
      return new Response(null, {status:204});
    }
    throw Error('Unexpected request ' + path);
  };
}

function run(t, scenario, operation = 'sync') {
  const cwd = mkdtempSync(join(tmpdir(), 'prototype-sync-'));
  t.after(() => rmSync(cwd, {recursive:true, force:true}));
  const git = (...args) => execFileSync('git', args, {cwd, encoding:'utf8'}).trim();
  git('init', '-b', 'main');
  git('-c', 'user.email=test@example.invalid', '-c', 'user.name=Test', 'commit', '--allow-empty', '-m', 'base');
  const main = git('rev-parse', 'HEAD');
  if (scenario === 'malformed') {
    mkdirSync(join(cwd, 'docs'));
    writeFileSync(join(cwd, 'docs/prototype-integration.json'), '{');
  }
  writeFileSync(join(cwd, 'event'), JSON.stringify({inputs:{operation}}));
  const mock = join(cwd, 'mock.mjs');
  writeFileSync(mock, '(' + mockGitHub.toString() + ')(' + JSON.stringify({main, old:original, scenario}) + ')');
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(mock).href, resolve('scripts/prototype-cycle.mjs')], {
    cwd, encoding:'utf8', env:{...process.env, GITHUB_REF:'refs/heads/main', GITHUB_EVENT_NAME:'workflow_dispatch',
      GITHUB_EVENT_PATH:join(cwd, 'event'), GITHUB_ACTOR:'owner', GITHUB_REPOSITORY:'owner/repo',
      GITHUB_STEP_SUMMARY:join(cwd, 'summary'), GH_TOKEN:'synthetic'}
  });
  return {...result, main};
}

test('owner sync fast-forwards only the expected prototype and requests the verified deployment', t => {
  const result = run(t, 'behind');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split('\n').map(line => JSON.parse(line)), [
    [{name:'refs/heads/prototype', beforeOid:original, afterOid:result.main, force:false}],
    {ref:'main', inputs:{expected_sha:result.main}}
  ]);
  assert.match(readFileSync('.github/workflows/prototype-cycle.yml','utf8'), /options:.*\bsync\b/);
});

test('sync preserves divergent, frozen and pending work', t => {
  for (const scenario of ['diverged', 'frozen', 'pr', 'incoming']) {
    const result = run(t, scenario);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /fast-forward|frozen|open pull request/i);
    assert.equal(result.stdout, '');
  }
});

test('sync suppresses deployment on a rejected update or subsequent movement', t => {
  for (const scenario of ['race', 'moved']) {
    const result = run(t, scenario);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /beforeOid mismatch|no longer equals/);
    assert.doesNotMatch(result.stdout, /expected_sha/);
  }
});

test('refresh explains missing or malformed records without updating refs', t => {
  for (const scenario of ['missing', 'malformed']) {
    const result = run(t, scenario, 'refresh');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /owner-reviewed docs\/prototype-integration.json/);
    assert.equal(result.stdout, '');
  }
});
