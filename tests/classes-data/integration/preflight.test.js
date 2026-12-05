import test from 'node:test';
import assert from 'node:assert/strict';
import {assertIsolatedConfig, verifyRemoteIdentity, target} from '../../../scripts/classes-data-integration-preflight.mjs';

const auth = '10000000-0000-4000-8000-000000000001';
const data = '10000000-0000-4000-8000-000000000002';
const account = 'a'.repeat(32);
const config = () => ({
  name: target.worker, main: 'cloudflare/personal-worker.js', workers_dev: true,
  assets: {directory: './dist', binding: 'ASSETS', html_handling: 'none', run_worker_first: true},
  vars: {APP_ORIGIN: target.origin, CLASSES_DATA_ENABLED: '0'},
  d1_databases: [
    {binding: 'DB', database_name: target.authDatabase, database_id: auth, migrations_dir: 'migrations-personal'},
    {binding: 'CLASSES_DATA_DB', database_name: target.experimentDatabase, database_id: data, migrations_dir: 'migrations-classes-data'}
  ],
  r2_buckets: [{binding: 'VIDEOS', bucket_name: target.bucket}]
});

test('isolated configuration resolves two distinct DBs and a separate bucket', () => {
  assert.equal(assertIsolatedConfig(config()).experimentDatabaseId, data);
});
test('legacy targets, missing bindings, enabling the flag and route overrides fail closed', () => {
  for (const mutate of [
    c => { c.name = 'clipresponse-staging'; },
    c => { c.vars.APP_ORIGIN = 'https://clipresponse-staging.michelle-boruah.workers.dev'; },
    c => { c.d1_databases.pop(); },
    c => { c.d1_databases[1].database_id = auth; },
    c => { c.d1_databases[1].database_name = 'clipresponse-personal'; },
    c => { c.d1_databases[1].migrations_dir = 'migrations-personal'; },
    c => { c.r2_buckets[0].bucket_name = 'clipresponse-videos'; },
    c => { c.vars.CLASSES_DATA_ENABLED = '1'; },
    c => { c.env = {production: {}}; },
    c => { c.routes = ['example.com/*']; },
    c => { c.triggers = {crons: ['0 * * * *']}; },
    c => { c.d1_databases[0].preview_database_id = data; },
    c => { c.services = [{binding: 'LEGACY', service: 'clipresponse'}]; }
  ]) {
    const c = config(); mutate(c);
    assert.throws(() => assertIsolatedConfig(c), /isolation preflight/);
  }
});
test('remote preflight only issues authenticated GETs and cannot claim rollout or fixture verification', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push(url);
    assert.equal(options.method, 'GET');
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    const result = url.endsWith(auth) ? {uuid: auth, name: target.authDatabase}
      : url.endsWith(data) ? {uuid: data, name: target.experimentDatabase}
      : {name: target.bucket};
    return Response.json({success: true, result});
  };
  const result = await verifyRemoteIdentity(config(), {account, token: 'test-token', fetchImpl});
  assert.equal(calls.length, 3);
  assert.equal(result.remoteResourceIdentityVerified, true);
  assert.equal(result.deploymentVerified, false);
  assert.equal(result.fixtureVerified, false);
  assert.equal(result.writesAvailableVerified, false);
  assert.equal(result.featureEnabled, false);
  assert.ok(!JSON.stringify(result).includes('test-token'));
});
test('remote identity mismatch stops further calls', async () => {
  let calls = 0;
  await assert.rejects(verifyRemoteIdentity(config(), {account, token: 'test-token', fetchImpl: async () => {
    calls++;
    return Response.json({success: true, result: {uuid: auth, name: 'clipresponse-personal'}});
  }}), /remote database identity/);
  assert.equal(calls, 1);
});
test('missing credentials and invalid local config perform no requests', async () => {
  const fetchImpl = async () => assert.fail('unexpected remote request');
  await assert.rejects(verifyRemoteIdentity(config(), {account, fetchImpl}), /authenticated Cloudflare/);
  const c = config(); c.vars.CLASSES_DATA_ENABLED = '1';
  await assert.rejects(verifyRemoteIdentity(c, {account, token: 'test-token', fetchImpl}), /disabled/);
});
