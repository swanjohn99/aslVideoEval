import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {directRefresh} from '../scripts/prototype-cycle.mjs';

const prototypeHead = 'a'.repeat(40);
const mergedPrHead = 'b'.repeat(40);
const mainHead = 'c'.repeat(40);

test('directRefresh auto-resolves blank expected_sha and integrated_sha when no_unresolved_work is true', async () => {
  const writes = [];
  const checked = [];
  const api = {
    head: async () => prototypeHead,
    defaultIntegrated: async latest => {
      assert.equal(latest, mainHead);
      return mergedPrHead;
    },
    integration: async (integrated, latest) => checked.push({integrated, latest}),
    open: async () => false,
    accepted: async sha => (writes.includes(sha) ? sha : null),
    freeze: async sha => writes.push(sha)
  };
  const result = await directRefresh({expected_sha: '', integrated_sha: '', no_unresolved_work: 'true'}, mainHead, api);
  assert.deepEqual(result, {expected: prototypeHead, integrated: mergedPrHead, frozen: prototypeHead, outstanding: []});
  assert.deepEqual(checked, [{integrated: mergedPrHead, latest: mainHead}]);
  assert.deepEqual(writes, [prototypeHead]);
  await assert.rejects(() => directRefresh({expected_sha: '', integrated_sha: '', no_unresolved_work: 'false'}, mainHead, api));
});

function mockRefreshGitHub({main, old, prHead}) {
  let frozen = false;
  let archived = false;
  let updated = false;
  globalThis.fetch = async (url, options = {}) => {
    const path = url.replace('https://api.github.com/repos/owner/repo', '');
    const reply = value => Response.json(value);
    if (!path) return reply({owner: {login: 'owner'}, node_id: 'repo'});
    if (path === '/git/ref/heads/main') return reply({object: {sha: main}});
    if (path === '/git/ref/heads/prototype') return reply({object: {sha: updated ? main : old}});
    if (path === '/commits/' + main + '/pulls') {
      return reply([{merged_at: '2026-12-25T16:49:54Z', base: {ref: 'main'}, head: {sha: prHead}}]);
    }
    if (path === '/compare/' + prHead + '...' + main) return reply({status: 'ahead'});
    if (path === '/commits/' + prHead + '/check-runs?per_page=100') {
      return reply({check_runs: [{id: 1, name: 'PR acceptance', app: {slug: 'github-actions'}, conclusion: 'success'}]});
    }
    if (path.startsWith('/pulls?state=open&')) return reply([]);
    if (path === '/git/matching-refs/tags/prototype-accepted/' + old) {
      return reply(frozen ? [{ref: 'refs/tags/prototype-accepted/' + old}] : []);
    }
    if (path === '/git/ref/tags/prototype-accepted/' + old) return reply({object: {sha: old}});
    if (path === '/git/refs' && options.method === 'POST') {
      archived = true;
      return reply({ref: JSON.parse(options.body).ref, object: {sha: old}});
    }
    if (path.startsWith('/git/ref/tags/prototype-archive/')) return reply({object: {sha: archived ? old : main}});
    if (url === 'https://api.github.com/graphql') {
      const updates = JSON.parse(options.body).variables.input.refUpdates;
      if (updates.some(u => u.name === 'refs/tags/prototype-accepted/' + old && u.beforeOid === '0'.repeat(40))) {
        frozen = true;
      } else {
        updated = true;
      }
      return reply({data: {updateRefs: {clientMutationId: null}}});
    }
    if (path === '/actions/workflows/deploy-prototype.yml/dispatches') {
      console.log(options.body);
      return new Response(null, {status: 204});
    }
    throw Error('Unexpected request ' + path);
  };
}

test('owner refresh with blank SHAs and no_unresolved_work=true resolves prototype head and merged PR head', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'prototype-refresh-defaults-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd, encoding: 'utf8'}).trim();
  git('init', '-b', 'main');
  git('-c', 'user.email=test@example.invalid', '-c', 'user.name=Test', 'commit', '--allow-empty', '-m', 'merge');
  const main = git('rev-parse', 'HEAD');
  const summary = join(cwd, 'summary');
  writeFileSync(join(cwd, 'event'), JSON.stringify({inputs: {operation: 'refresh', expected_sha: '', integrated_sha: '', no_unresolved_work: 'true'}}));
  const mock = join(cwd, 'mock.mjs');
  writeFileSync(mock, '(' + mockRefreshGitHub.toString() + ')(' + JSON.stringify({main, old: prototypeHead, prHead: mergedPrHead}) + ')');
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(mock).href, resolve('scripts/prototype-cycle.mjs')], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GITHUB_REF: 'refs/heads/main',
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      GITHUB_EVENT_PATH: join(cwd, 'event'),
      GITHUB_ACTOR: 'owner',
      GITHUB_REPOSITORY: 'owner/repo',
      GITHUB_RUN_ID: '123',
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_STEP_SUMMARY: summary,
      GH_TOKEN: 'synthetic'
    }
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout.trim()), {ref: 'main', inputs: {expected_sha: main}});
  const text = readFileSync(summary, 'utf8');
  assert.match(text, new RegExp('Accepted: ' + prototypeHead));
  assert.match(text, new RegExp('Integrated: ' + mergedPrHead));
});
