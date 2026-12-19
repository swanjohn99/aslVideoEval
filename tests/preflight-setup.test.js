import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ensureBrowser, dependencyKey} from '../scripts/preflight-setup.mjs';

test('preflight dependency stamp changes with manifest, lockfile or runtime', () => {
  const key = dependencyKey('manifest', 'lock', 'runtime');
  assert.equal(dependencyKey('manifest', 'lock', 'runtime'), key);
  for (const args of [['changed','lock','runtime'], ['manifest','changed','runtime'], ['manifest','lock','changed']]) {
    assert.notEqual(dependencyKey(...args), key);
  }
});

test('preflight installs a missing browser once and verifies it on every run', async () => {
  let installed = false;
  const actions = [];
  const probe = async () => {
    actions.push('launch');
    if (!installed) throw Error('Executable doesn\'t exist');
  };
  const install = () => { actions.push('install'); installed = true; };
  await ensureBrowser(probe, install);
  await ensureBrowser(probe, install);
  assert.deepEqual(actions, ['launch', 'install', 'launch', 'launch']);
});

test('preflight propagates failed launches and never replaces an existing blocked browser', async () => {
  const missing = async () => { throw Error("executable doesn't exist"); };
  const blocked = async () => { throw Error('socket denied'); };
  await assert.rejects(ensureBrowser(blocked, () => assert.fail('unexpected install')), /socket denied/);
  await assert.rejects(ensureBrowser(missing, () => {}), /Executable/i);
  await assert.rejects(ensureBrowser(missing), /Executable/i);
});
